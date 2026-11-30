use super::*;
use rusqlite::{OpenFlags, params_from_iter, types::ToSqlOutput};
use std::collections::HashMap;

#[derive(Debug, Default, PartialEq, Eq, Serialize)]
pub struct ImportReport {
    pub portraits_added: usize,
    pub portraits_reused: usize,
    pub butterflies_added: usize,
    pub butterflies_skipped: usize,
}

pub fn export_butterflies(
    db: &Connection,
    destination: &Path,
    id: Option<&str>,
) -> Result<(), String> {
    if id.is_some_and(|id| !valid_id(id)) {
        return Err("Papillon introuvable.".into());
    }
    let temp =
        tempfile::NamedTempFile::new_in(destination.parent().ok_or("Destination invalide.")?)
            .map_err(msg)?;
    let snapshot = db.unchecked_transaction().map_err(msg)?;
    {
        let mut copy = open(temp.path())?;
        copy.execute_batch(SCHEMA).map_err(msg)?;
        let tx = copy.transaction().map_err(msg)?;
        let mut portraits = HashSet::new();
        let mut stmt = snapshot
            .prepare(&format!(
                "SELECT {RESULT_COLUMNS} FROM result WHERE ?1 IS NULL OR id=?1"
            ))
            .map_err(msg)?;
        let mut rows = stmt.query([id]).map_err(msg)?;
        let mut found = false;
        while let Some(row) = rows.next().map_err(msg)? {
            found = true;
            let recipe: Value =
                serde_json::from_str(row.get_ref(2).map_err(msg)?.as_str().map_err(msg)?)
                    .map_err(msg)?;
            if let Some(sources) = recipe.get("sources").and_then(Value::as_array) {
                for source in sources {
                    portraits.insert(source_id(source)?.to_owned());
                }
            } else if id.is_some() {
                return Err("Ce papillon ancien n’a pas de recette avec ses sources. Tu peux télécharger son PNG.".into());
            }
            copy_row(&tx, row, "INSERT INTO result VALUES (?,?,?,?)", 4)?;
        }
        if !found {
            return Err(if id.is_some() {
                "Papillon introuvable."
            } else {
                "La collection ne contient aucun papillon."
            }
            .into());
        }
        let mut source = snapshot
            .prepare(&format!(
                "SELECT {PORTRAIT_COLUMNS} FROM portrait WHERE id=?"
            ))
            .map_err(msg)?;
        for id in portraits {
            let mut rows = source.query([id]).map_err(msg)?;
            let row = rows
                .next()
                .map_err(msg)?
                .ok_or("Une chenille de la recette est introuvable.")?;
            copy_row(
                &tx,
                row,
                "INSERT INTO portrait VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                11,
            )?;
        }
        tx.execute_batch(NUMBERING_SCHEMA).map_err(msg)?;
        tx.commit().map_err(msg)?;
    }
    snapshot.commit().map_err(msg)?;
    persist_export(temp, destination)
}

fn copy_row(db: &Connection, row: &rusqlite::Row, sql: &str, columns: usize) -> Result<(), String> {
    let values = (0..columns)
        .map(|i| row.get_ref(i).map(ToSqlOutput::Borrowed))
        .collect::<Result<Vec<_>, _>>()
        .map_err(msg)?;
    db.execute(sql, params_from_iter(values)).map_err(msg)?;
    Ok(())
}

fn source_id(source: &Value) -> Result<&str, String> {
    source
        .get("id")
        .and_then(Value::as_str)
        .filter(|id| valid_id(id))
        .ok_or_else(|| "Identifiant de chenille invalide dans une recette.".into())
}

#[derive(Clone)]
struct PortraitLink {
    id: String,
    name: String,
    sha: String,
    point_sha: String,
}

fn merge_portraits(
    snapshot: &Connection,
    target: &Connection,
    report: &mut ImportReport,
) -> Result<HashMap<String, PortraitLink>, String> {
    let mut links = HashMap::new();
    // Keep distinct source entries distinct, even if a recipe used two copies of one photo.
    let mut used = HashSet::new();
    let incoming = snapshot
        .prepare("SELECT id FROM portrait")
        .map_err(msg)?
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(msg)?
        .collect::<Result<HashSet<_>, _>>()
        .map_err(msg)?;
    let mut candidates = target
        .prepare(
            "SELECT id,name FROM portrait WHERE sha=?1 AND point_sha=?2
         ORDER BY (id=?3) DESC, (name=?4) DESC, id",
        )
        .map_err(msg)?;
    let mut query = snapshot
        .prepare(
            "SELECT id,name,created,sha,point_sha,points,width,height,mime,original
         FROM portrait ORDER BY name,id",
        )
        .map_err(msg)?;
    let mut rows = query.query([]).map_err(msg)?;
    while let Some(row) = rows.next().map_err(msg)? {
        let from: String = row.get(0).map_err(msg)?;
        let name: String = row.get(1).map_err(msg)?;
        let created: String = row.get(2).map_err(msg)?;
        let sha: String = row.get(3).map_err(msg)?;
        let point_sha: String = row.get(4).map_err(msg)?;
        let points: String = row.get(5).map_err(msg)?;
        let dimensions: (u32, u32) = (row.get(6).map_err(msg)?, row.get(7).map_err(msg)?);
        let mime: String = row.get(8).map_err(msg)?;
        let raw = row.get_ref(9).map_err(msg)?.as_blob().map_err(msg)?;
        if !valid_id(&from)
            || links.contains_key(&from)
            || name.is_empty()
            || name.chars().count() > 255
            || chrono::DateTime::parse_from_rfc3339(&created).is_err()
            || raw.len() > engine::UPLOAD_LIMIT
            || points.len() > 65536
            || !matches!(mime.as_str(), "image/png" | "image/jpeg")
            || sha != digest(raw)
            || point_sha != digest(points.as_bytes())
        {
            return Err("Chenille invalide dans le fichier Chrysalide.".into());
        }
        engine::validate_points(&serde_json::from_str::<Vec<Point>>(&points).map_err(msg)?)?;
        let mut best = None;
        let mut matches = candidates
            .query(params![sha, point_sha, from, name])
            .map_err(msg)?;
        while let Some(candidate) = matches.next().map_err(msg)? {
            let id: String = candidate.get(0).map_err(msg)?;
            let local_name: String = candidate.get(1).map_err(msg)?;
            if used.contains(&id) || (id != from && incoming.contains(&id)) {
                continue;
            }
            best = Some((id, local_name));
            break;
        }
        let (id, name) = if let Some(existing) = best {
            report.portraits_reused += 1;
            existing
        } else {
            let (original, detected_mime) = engine::decode(raw)?;
            if original.dimensions() != dimensions || detected_mime != mime {
                return Err(
                    "Les métadonnées d’une chenille ne correspondent pas à son image.".into(),
                );
            }
            let display = engine::png(engine::thumbnail(original, 1400))?;
            let id = available_id(target, "portrait", &from)?;
            let mut local_name = name.clone();
            let mut suffix = 2;
            while target
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM portrait WHERE name=? AND sha=?)",
                    params![local_name, sha],
                    |r| r.get::<_, bool>(0),
                )
                .map_err(msg)?
            {
                let ending = format!(" ({suffix})");
                local_name = name.chars().take(255 - ending.len()).collect::<String>() + &ending;
                suffix += 1;
            }
            target
                .execute(
                    "INSERT INTO portrait VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                    params![
                        id,
                        local_name,
                        created,
                        sha,
                        point_sha,
                        points,
                        dimensions.0,
                        dimensions.1,
                        mime,
                        raw,
                        display
                    ],
                )
                .map_err(msg)?;
            report.portraits_added += 1;
            (id, local_name)
        };
        used.insert(id.clone());
        links.insert(
            from,
            PortraitLink {
                id,
                name,
                sha,
                point_sha,
            },
        );
    }
    Ok(links)
}

fn available_id(db: &Connection, table: &str, preferred: &str) -> Result<String, String> {
    let mut id = preferred.to_owned();
    let mut exists = db
        .prepare(&format!("SELECT EXISTS(SELECT 1 FROM {table} WHERE id=?)"))
        .map_err(msg)?;
    while exists
        .query_row([&id], |r| r.get::<_, bool>(0))
        .map_err(msg)?
    {
        id = new_id();
    }
    Ok(id)
}

fn relink_recipe(
    recipe: &mut Value,
    links: &HashMap<String, PortraitLink>,
    single: bool,
) -> Result<(), String> {
    let current = recipe.get("engine").and_then(Value::as_str) == Some(engine::VERSION);
    let object = recipe
        .as_object_mut()
        .ok_or("Recette de papillon invalide.")?;
    let Some(sources) = object.get_mut("sources") else {
        // Old backups can contain a rendered PNG without an editable recipe.
        return if !single && !current {
            Ok(())
        } else {
            Err("La recette du papillon n’a pas de sources.".into())
        };
    };
    let sources = sources
        .as_array_mut()
        .filter(|s| s.len() >= 2)
        .ok_or("Recette de papillon invalide.")?;
    let mut seen = HashSet::new();
    for source in sources.iter_mut() {
        let from = source_id(source)?;
        let link = links
            .get(from)
            .ok_or("Une chenille de la recette manque dans le fichier.")?;
        if !seen.insert(link.id.as_str())
            || source["sha"].as_str() != Some(&link.sha)
            || source["point_sha"].as_str() != Some(&link.point_sha)
            || ["weight", "raw_weight"].iter().any(|key| {
                !source[*key]
                    .as_f64()
                    .is_some_and(|w| (0. ..=1.).contains(&w))
            })
        {
            return Err("Les chenilles ne correspondent pas à la recette du papillon.".into());
        }
        source["id"] = json!(link.id);
        source["name"] = json!(link.name);
    }
    if single && seen.len() != links.len() {
        return Err("Ce fichier contient des chenilles qui ne font pas partie du papillon.".into());
    }
    Ok(())
}

fn recipe_identity(mut recipe: Value) -> Value {
    if let Some(sources) = recipe.get_mut("sources").and_then(Value::as_array_mut) {
        for source in sources.iter_mut().filter_map(Value::as_object_mut) {
            if ["sha", "point_sha"]
                .iter()
                .all(|key| source.get(*key).is_some_and(Value::is_string))
            {
                source.remove("id");
                source.remove("name");
                for key in ["weight", "raw_weight"] {
                    if let Some(weight) = source.get(key).and_then(Value::as_f64) {
                        source.insert(key.into(), json!(if weight == 0. { 0. } else { weight }));
                    }
                }
            }
        }
    }
    recipe
}

fn has_result(db: &Connection, recipe: &Value, png: &[u8]) -> Result<bool, String> {
    let identity = recipe_identity(recipe.clone());
    let mut matches = db
        .prepare("SELECT recipe FROM result WHERE png=?")
        .map_err(msg)?;
    let mut rows = matches.query([png]).map_err(msg)?;
    while let Some(row) = rows.next().map_err(msg)? {
        let candidate = serde_json::from_str(row.get_ref(0).map_err(msg)?.as_str().map_err(msg)?);
        if candidate.is_ok_and(|value| recipe_identity(value) == identity) {
            return Ok(true);
        }
    }
    Ok(false)
}

pub fn import_db(db: &mut Connection, source: &Path, single: bool) -> Result<ImportReport, String> {
    let mut source =
        Connection::open_with_flags(source, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(msg)?;
    source
        .execute_batch("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;")
        .map_err(msg)?;
    let snapshot = source.transaction().map_err(msg)?;
    for table in ["portrait", "result"] {
        let ordinary = snapshot.query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_list WHERE schema='main' AND name=? AND type='table')",
            [table], |r| r.get::<_, bool>(0),
        ).map_err(msg)?;
        if !ordinary {
            return Err("Ce fichier n’est pas une bibliothèque Chrysalide.".into());
        }
    }
    if single
        && snapshot
            .query_row("SELECT count(*) FROM result", [], |r| r.get::<_, u64>(0))
            .map_err(msg)?
            != 1
    {
        return Err(
            "Ce fichier ne contient pas exactement un papillon. Utilise l’import de collection."
                .into(),
        );
    }
    let target = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(msg)?;
    let mut report = ImportReport::default();
    let links = merge_portraits(&snapshot, &target, &mut report)?;
    let mut results = snapshot
        .prepare(&format!(
            "SELECT {RESULT_COLUMNS} FROM result ORDER BY julianday(created), created, id"
        ))
        .map_err(msg)?;
    let mut rows = results.query([]).map_err(msg)?;
    while let Some(row) = rows.next().map_err(msg)? {
        let id: String = row.get(0).map_err(msg)?;
        let created: String = row.get(1).map_err(msg)?;
        let recipe: String = row.get(2).map_err(msg)?;
        let png = row.get_ref(3).map_err(msg)?.as_blob().map_err(msg)?;
        if !valid_id(&id) || chrono::DateTime::parse_from_rfc3339(&created).is_err() {
            return Err("Identifiant ou date de papillon invalide.".into());
        }
        let mut recipe: Value = serde_json::from_str(&recipe).map_err(msg)?;
        relink_recipe(&mut recipe, &links, single)?;
        if has_result(&target, &recipe, png)? {
            report.butterflies_skipped += 1;
        } else {
            let (_, mime) = engine::decode(png)?;
            if mime != "image/png" {
                return Err("Le rendu du papillon doit être un PNG.".into());
            }
            let id = available_id(&target, "result", &id)?;
            target
                .execute(
                    "INSERT INTO result VALUES (?,?,?,?)",
                    params![id, created, recipe.to_string(), png],
                )
                .map_err(msg)?;
            report.butterflies_added += 1;
        }
    }
    drop(rows);
    drop(results);
    snapshot.commit().map_err(msg)?;
    target.commit().map_err(msg)?;
    Ok(report)
}
