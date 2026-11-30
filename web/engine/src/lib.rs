#[path = "../../../src/engine.rs"]
mod engine;

use image::GenericImageView;
use serde::Deserialize;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub fn prepare(bytes: &[u8]) -> Result<Vec<u8>, String> {
    let (image, _) = engine::decode(bytes)?;
    let (width, height) = image.dimensions();
    let mut result = Vec::new();
    result.extend(width.to_le_bytes());
    result.extend(height.to_le_bytes());
    result.extend(engine::png(engine::thumbnail(image, 1400))?);
    Ok(result)
}

#[derive(Deserialize)]
struct Source {
    points: Vec<engine::Point>,
    width: u32,
    height: u32,
    weight: f64,
}

#[wasm_bindgen]
pub fn render(sources: &str, images: js_sys::Array, face: bool, max_alpha: bool) -> Result<Vec<u8>, String> {
    let sources: Vec<Source> = serde_json::from_str(sources).map_err(|e| e.to_string())?;
    let total: f64 = sources.iter().map(|p| p.weight).sum();
    if sources.len() < 2 || sources.len() != images.length() as usize || total <= 0.0 {
        return Err("Choisis au moins deux portraits avec des poids valides.".into());
    }
    let inputs = sources.into_iter().map(|p| {
        engine::validate_points(&p.points)?;
        if p.width == 0 || p.height == 0 || !(0.0..=1.0).contains(&p.weight) {
            return Err("Source invalide.".to_owned());
        }
        Ok(engine::Input {points: p.points, width: p.width, height: p.height, weight: p.weight / total})
    }).collect::<Result<Vec<_>, _>>()?;
    let size = engine::canvas_size(&inputs);
    let mut result = Vec::new();
    result.extend(size.0.to_le_bytes());
    result.extend(size.1.to_le_bytes());
    result.extend(engine::render(&inputs, size, face, max_alpha, |i| {
        Ok(js_sys::Uint8Array::new(&images.get(i as u32)).to_vec())
    })?);
    Ok(result)
}
