use chrysalide::{engine, store};
use image::{Rgb, RgbImage, Rgba, RgbaImage, codecs::jpeg::JpegEncoder};
use rusqlite::params;
use serde_json::{Value, json};
use std::f32::consts::{FRAC_PI_2, TAU};

const TEST_OVAL: [usize; 36] = [
    10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152,
    148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109,
];
const RADIUS_X: f32 = 0.25;
const RADIUS_Y: f32 = 0.32;

fn synthetic_points(center_x: f32) -> Vec<engine::Point> {
    let mut points = vec![[center_x, 0.5]; 478];
    for (i, index) in TEST_OVAL.into_iter().enumerate() {
        let angle = TAU * i as f32 / TEST_OVAL.len() as f32 - FRAC_PI_2;
        points[index] = [
            center_x + RADIUS_X * angle.cos(),
            0.5 + RADIUS_Y * angle.sin(),
        ];
    }
    points
}

fn parse(reply: store::Reply) -> Value {
    serde_json::from_slice(&reply.body).unwrap()
}

#[test]
fn importing_single_then_collection_deduplicates_remapped_recipes() {
    let tmp = tempfile::tempdir().unwrap();
    let source = tmp.path().join("source.sqlite3");
    store::init(&source).unwrap();
    let db = store::open(&source).unwrap();
    let red = engine::png(RgbaImage::from_pixel(2, 2, Rgba([255, 0, 0, 255]))).unwrap();
    let blue = engine::png(RgbaImage::from_pixel(2, 2, Rgba([0, 0, 255, 255]))).unwrap();
    let points = synthetic_points(0.5);
    let a = store::import_photo(&db, "a.png", &red, &points).unwrap();
    let b = store::import_photo(&db, "b.png", &red, &points).unwrap();
    let c = store::import_photo(&db, "c.png", &blue, &points).unwrap();
    let make_source = |p: &store::Portrait| {
        let value = serde_json::to_value(p).unwrap();
        json!({"id":p.id,"name":p.name,"sha":value["sha"],"point_sha":value["point_sha"],"weight":0.5,"raw_weight":0.5})
    };
    let first = "a".repeat(32);
    let second = "b".repeat(32);
    for (id, p, png) in [(&first, &b, &red), (&second, &a, &blue)] {
        let recipe = json!({"engine":engine::VERSION,"sources":[make_source(p),make_source(&c)]});
        db.execute(
            "INSERT INTO result VALUES (?1,'2026-11-30T12:00:00Z',?2,?3)",
            params![id, recipe.to_string(), png],
        )
        .unwrap();
    }
    let single = tmp.path().join("single.chrysalide");
    let collection = tmp.path().join("collection.chrysalide");
    store::export_butterflies(&db, &single, Some(&first)).unwrap();
    store::export_butterflies(&db, &collection, None).unwrap();
    let target = tmp.path().join("target.sqlite3");
    store::init(&target).unwrap();
    let mut target = store::open(&target).unwrap();
    let local = store::import_photo(&target, "a.png", &red, &points).unwrap();
    target
        .execute("UPDATE portrait SET id=? WHERE id=?", params![a.id, local.id])
        .unwrap();
    assert_eq!(
        store::import_db(&mut target, &single, true)
            .unwrap()
            .butterflies_added,
        1
    );
    let report = store::import_db(&mut target, &collection, false).unwrap();
    assert_eq!((report.butterflies_added, report.butterflies_skipped), (1, 1));
}

#[test]
fn deleting_portrait_requires_current_count_and_removes_only_linked_results() {
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().join("test/atelier.sqlite3");
    store::init(&base).unwrap();
    let db = store::open(&base).unwrap();
    let ids = ["a".repeat(32), "b".repeat(32)];
    for id in &ids {
        db.execute("INSERT INTO portrait VALUES (?1,?1,'date','sha','point_sha','[]',1,1,'image/png',X'00',X'00')", [id]).unwrap();
    }
    for (id, sources) in [
        (
            "c".repeat(32),
            json!([{"id":ids[0],"raw_weight":0},{"id":ids[1]}]),
        ),
        ("d".repeat(32), json!([{"id":ids[1]}])),
    ] {
        db.execute(
            "INSERT INTO result VALUES (?1,'date',?2,X'00')",
            params![id, json!({"sources":sources}).to_string()],
        )
        .unwrap();
    }
    let path = format!("/api/portraits/{}", ids[0]);
    assert_eq!(
        parse(store::request(&db, "GET", &path, None).unwrap())["butterflies"],
        1
    );
    assert!(store::request(&db, "DELETE", &path, Some(json!({"butterflies":0}))).is_err());
    assert_eq!(
        parse(store::request(&db, "GET", "/api/history", None).unwrap())
            .as_array()
            .unwrap()
            .len(),
        2
    );
    store::request(&db, "DELETE", &path, Some(json!({"butterflies":1}))).unwrap();
    assert!(store::request(&db, "GET", &format!("{path}/points"), None).is_err());
    assert!(store::media(&db, &format!("{path}/original")).is_err());
    assert_eq!(
        parse(store::request(&db, "GET", "/api/history", None).unwrap())[0]["id"],
        "d".repeat(32)
    );
    let independent = format!("/api/portraits/{}", ids[1]);
    assert_eq!(
        parse(store::request(&db, "GET", &independent, None).unwrap())["butterflies"],
        1
    );
}

#[test]
fn render_and_transfer_library() {
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().join("original/atelier.sqlite3");
    store::init(&base).unwrap();
    let db = store::open(&base).unwrap();
    let mut one = Vec::new();
    JpegEncoder::new(&mut one)
        .encode_image(&RgbImage::from_pixel(64, 64, Rgb([200, 60, 40])))
        .unwrap();
    let two = engine::png(RgbaImage::from_pixel(64, 64, Rgba([40, 100, 200, 255]))).unwrap();
    let a = store::import_photo(&db, "carré rouge.jpg", &one, &synthetic_points(0.46)).unwrap();
    let b = store::import_photo(&db, "carré bleu.png", &two, &synthetic_points(0.54)).unwrap();
    let request = json!({"frame":"face", "alpha":"max", "name":"Écaille de lune", "sources":[{"id":a.id,"raw_weight":0.5},{"id":b.id,"raw_weight":0.5}]});
    let preview = store::request(&db, "POST", "/api/preview", Some(request.clone())).unwrap();
    assert_eq!(preview.size.as_deref(), Some("640x640"));
    let image = image::load_from_memory(&preview.body).unwrap().into_rgba8();
    assert_eq!(image.dimensions(), (640, 640));
    // Equal weights put the expected mask halfway between the two synthetic outlines.
    let (mut overlap, mut union) = (0, 0);
    for (x, y, actual) in image.enumerate_pixels() {
        let dx = ((x as f32 + 0.5) / 640.0 - 0.5) / RADIUS_X;
        let dy = ((y as f32 + 0.5) / 640.0 - 0.5) / RADIUS_Y;
        let (a, b) = (actual[3] >= 128, dx * dx + dy * dy <= 1.0);
        overlap += usize::from(a && b);
        union += usize::from(a || b);
    }
    assert!(overlap as f64 / union as f64 > 0.93);
    assert_eq!(image.get_pixel(0, 0)[3], 0);
    let center = image.get_pixel(320, 320);
    assert_eq!(center[3], 255);
    for (actual, expected) in center.0.into_iter().zip([120, 80, 120]) {
        assert!(
            actual.abs_diff(expected) <= 3,
            "unexpected blend: {center:?}"
        );
    }
    let saved = parse(store::request(&db, "POST", "/api/history", Some(request)).unwrap());
    let id = saved["id"].as_str().unwrap();
    let png = format!("/api/history/{id}.png");
    assert_eq!(store::media(&db, &png).unwrap().0.body, preview.body);

    let old_id = "123456789012345678901234567890ab";
    db.execute(
        "INSERT INTO result VALUES (?,?,?,?)",
        params![
            old_id,
            "2025-01-01T00:00:00.000000+00:00",
            json!({"engine":"atelier-1:legacy"}).to_string(),
            &preview.body
        ],
    )
    .unwrap();
    let backup = tmp.path().join("sauvegarde.sqlite3");
    store::export_db(&db, &backup).unwrap();
    assert!(store::export_db(&db, &backup).is_err());
    let dest = tmp.path().join("import/atelier.sqlite3");
    store::init(&dest).unwrap();
    let mut dest = store::open(&dest).unwrap();
    assert_eq!(
        store::import_db(&mut dest, &backup, false)
            .unwrap()
            .butterflies_added,
        2
    );
    let again = store::import_db(&mut dest, &backup, false).unwrap();
    assert_eq!(again.butterflies_skipped, 2);
    assert_eq!(again.portraits_reused, 2);
    let get = |db: &rusqlite::Connection, path: &str| {
        parse(store::request(db, "GET", path, None).unwrap())
    };
    assert_eq!(get(&db, "/api/portraits"), get(&dest, "/api/portraits"));
    let without_numbers = |mut history: Value| {
        for item in history.as_array_mut().unwrap() {
            item.as_object_mut().unwrap().remove("number");
        }
        history
    };
    assert_eq!(
        without_numbers(get(&db, "/api/history")),
        without_numbers(get(&dest, "/api/history"))
    );
    assert_eq!(get(&dest, "/api/history")[0]["number"], 2);
    let original = format!("/api/portraits/{}/original", a.id);
    assert_eq!(store::media(&dest, &original).unwrap().0.body, one);
    let points = format!("/api/portraits/{}/points", a.id);
    assert_eq!(get(&db, &points), get(&dest, &points));
    assert_eq!(
        store::media(&dest, &format!("/api/history/{old_id}.png"))
            .unwrap()
            .0
            .body,
        preview.body
    );
    store::request(&dest, "DELETE", &format!("/api/history/{id}"), None).unwrap();
    assert!(store::media(&dest, &png).is_err());
    assert!(store::media(&db, &png).is_ok());

    // A share file must exclude unrelated portraits and other butterflies.
    let extra =
        store::import_photo(&db, "Autre portrait.jpg", &one, &synthetic_points(0.50)).unwrap();
    let single = tmp.path().join("papillon.chrysalide");
    let collection = tmp.path().join("collection.chrysalide");
    store::export_butterflies(&db, &single, Some(id)).unwrap();
    store::export_butterflies(&db, &collection, None).unwrap();
    assert!(store::export_butterflies(&db, &single, Some(id)).is_err());
    let source = store::open(&single).unwrap();
    assert_eq!(get(&source, "/api/history"), json!([saved]));
    assert_eq!(get(&source, "/api/portraits").as_array().unwrap().len(), 2);
    assert!(store::media(&source, &format!("/api/portraits/{}/original", extra.id)).is_err());
    assert_eq!(
        get(&store::open(&collection).unwrap(), "/api/portraits")
            .as_array()
            .unwrap()
            .len(),
        2
    );

    let other = tmp.path().join("other/atelier.sqlite3");
    store::init(&other).unwrap();
    let mut other = store::open(&other).unwrap();
    let renamed =
        store::import_photo(&other, "Renommé.jpg", &one, &synthetic_points(0.46)).unwrap();
    let different_points =
        store::import_photo(&other, &b.name, &two, &synthetic_points(0.50)).unwrap();
    other
        .execute(
            "UPDATE portrait SET id=? WHERE id=?",
            params![b.id, different_points.id],
        )
        .unwrap();
    other
        .execute(
            "INSERT INTO result VALUES (?,?,?,?)",
            params![
                id,
                "2025-01-01T00:00:00Z",
                json!({"engine":"atelier-1:legacy","name":"Ne pas écraser"}).to_string(),
                &preview.body
            ],
        )
        .unwrap();
    assert!(store::import_db(&mut other, &collection, true).is_err());
    let before = get(&other, "/api/history");
    let report = store::import_db(&mut other, &single, true).unwrap();
    assert_eq!(
        report,
        store::ImportReport {
            portraits_added: 1,
            portraits_reused: 1,
            butterflies_added: 1,
            butterflies_skipped: 0
        }
    );
    let items = get(&other, "/api/history");
    assert_eq!(items[1], before[0]);
    let imported = &items[0];
    assert_ne!(imported["id"], id);
    assert_eq!(imported["number"], 2);
    assert_eq!(imported["recipe"]["sources"][0]["id"], renamed.id);
    assert_eq!(imported["recipe"]["sources"][0]["name"], renamed.name);
    assert_ne!(imported["recipe"]["sources"][1]["id"], b.id);
    let rerender = store::request(
        &other,
        "POST",
        "/api/preview",
        Some(imported["recipe"].clone()),
    )
    .unwrap();
    assert_eq!(rerender.body, preview.body);
    assert_eq!(
        store::import_db(&mut other, &single, true)
            .unwrap()
            .butterflies_skipped,
        1
    );
    let merged = store::import_db(&mut other, &collection, false).unwrap();
    assert_eq!(
        (
            merged.butterflies_added,
            merged.butterflies_skipped,
            merged.portraits_added
        ),
        (1, 1, 0)
    );

    // Invalid source references roll back portraits that were staged earlier in the import.
    source
        .execute("DELETE FROM portrait WHERE id=?", [&a.id])
        .unwrap();
    let invalid = tmp.path().join("invalid/atelier.sqlite3");
    store::init(&invalid).unwrap();
    let mut invalid = store::open(&invalid).unwrap();
    assert!(store::import_db(&mut invalid, &single, true).is_err());
    assert_eq!(get(&invalid, "/api/portraits"), json!([]));
    assert_eq!(get(&invalid, "/api/history"), json!([]));
}

#[test]
fn butterfly_numbers_survive_new_results_deletions_and_restarts() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("library/atelier.sqlite3");
    std::fs::create_dir(path.parent().unwrap()).unwrap();
    let old_db = store::open(&path).unwrap();
    old_db.execute_batch("CREATE TABLE result (id TEXT PRIMARY KEY, created TEXT NOT NULL, recipe TEXT NOT NULL, png BLOB NOT NULL);").unwrap();
    let ids = [
        "a".repeat(32),
        "b".repeat(32),
        "c".repeat(32),
        "d".repeat(32),
    ];
    let insert = |db: &rusqlite::Connection, index: usize, day: u8| {
        db.execute(
            "INSERT INTO result VALUES (?,?, '{}', X'00')",
            params![ids[index], format!("2025-01-0{day}T00:00:00Z")],
        )
        .unwrap();
    };
    insert(&old_db, 1, 2);
    insert(&old_db, 0, 1);
    drop(old_db);
    let numbers = |db: &rusqlite::Connection| {
        parse(store::request(db, "GET", "/api/history", None).unwrap())
            .as_array()
            .unwrap()
            .iter()
            .map(|item| {
                (
                    item["id"].as_str().unwrap().to_owned(),
                    item["number"].as_u64().unwrap(),
                )
            })
            .collect::<Vec<_>>()
    };
    store::init(&path).unwrap();
    let db = store::open(&path).unwrap();
    assert_eq!(numbers(&db), [(ids[1].clone(), 2), (ids[0].clone(), 1)]);
    insert(&db, 2, 3);
    assert_eq!(
        numbers(&db),
        [
            (ids[2].clone(), 3),
            (ids[1].clone(), 2),
            (ids[0].clone(), 1)
        ]
    );
    for id in [&ids[2], &ids[0]] {
        store::request(&db, "DELETE", &format!("/api/history/{id}"), None).unwrap();
    }
    drop(db);
    store::init(&path).unwrap();
    let db = store::open(&path).unwrap();
    insert(&db, 3, 4);
    assert_eq!(numbers(&db), [(ids[3].clone(), 4), (ids[1].clone(), 2)]);
}
