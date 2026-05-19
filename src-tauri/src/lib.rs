use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;
use tauri::State;
use walkdir::WalkDir;

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

#[derive(Default)]
struct FileIndex {
    entries: HashMap<String, Vec<String>>,
    root_dir: Option<String>,
}

// ---------------------------------------------------------------------------
// Data types
// ---------------------------------------------------------------------------

#[derive(Serialize)]
struct IndexStats {
    total_files: usize,
    root_dir: String,
}

#[derive(Serialize)]
struct PageInfo {
    page_count: u32,
}

// ---------------------------------------------------------------------------
// PDF rendering via PDFium (handles all types: JPEG2000, JBIG2, etc.)
// ---------------------------------------------------------------------------

mod pdf_renderer {
    use super::STANDARD;
    use base64::Engine;
    use pdfium_render::prelude::*;
    use std::path::Path;

    fn load_pdfium() -> Result<Pdfium, String> {
        // Look for pdfium.dll next to or near the executable
        if let Ok(exe) = std::env::current_exe() {
            let dir = exe.parent().unwrap_or(Path::new("."));
            for candidate in &[
                dir.join("pdfium.dll"),
                dir.join("../pdfium.dll"),
                dir.join("../../pdfium.dll"),
            ] {
                if candidate.exists() {
                    if let Ok(b) = Pdfium::bind_to_library(candidate) {
                        return Ok(Pdfium::new(b));
                    }
                }
            }
        }
        Pdfium::bind_to_system_library()
            .map(Pdfium::new)
            .map_err(|e| format!(
                "No se pudo cargar pdfium.dll. Descárgalo de \
                 https://github.com/bblanchon/pdfium-binaries/releases \
                 y colócalo junto al ejecutable. Error: {}",
                e
            ))
    }

    fn validate(path: &str) -> Result<(), String> {
        if !path.to_lowercase().ends_with(".pdf") {
            return Err("Solo se permiten archivos PDF".to_string());
        }
        Ok(())
    }

    pub fn page_count(path: String) -> Result<super::PageInfo, String> {
        validate(&path)?;
        let pdfium = load_pdfium()?;
        let doc = pdfium
            .load_pdf_from_file(Path::new(&path), None)
            .map_err(|e| e.to_string())?;
        Ok(super::PageInfo {
            page_count: doc.pages().len() as u32,
        })
    }

    pub fn render_page(path: String, page_index: u32, scale: f64) -> Result<String, String> {
        validate(&path)?;
        let pdfium = load_pdfium()?;
        let doc = pdfium
            .load_pdf_from_file(Path::new(&path), None)
            .map_err(|e| e.to_string())?;

        let total = doc.pages().len() as u32;
        if page_index >= total {
            return Err(format!(
                "Página {} fuera de rango (total: {})",
                page_index, total
            ));
        }

        let page = doc
            .pages()
            .get(page_index as u16)
            .map_err(|e| e.to_string())?;

        // Convert PDF points → pixels at 96 DPI, then apply scale
        let width_pts = page.width().value as f64;
        let width_px = ((width_pts * 96.0 / 72.0) * scale).round() as i32;
        let width_px = width_px.clamp(100, 4096);

        let config = PdfRenderConfig::new().set_target_width(width_px);
        let bitmap = page.render_with_config(&config).map_err(|e| e.to_string())?;
        let image = bitmap.as_image();

        let mut png_bytes: Vec<u8> = Vec::new();
        image
            .write_to(
                &mut std::io::Cursor::new(&mut png_bytes),
                image::ImageFormat::Png,
            )
            .map_err(|e| e.to_string())?;

        Ok(STANDARD.encode(&png_bytes))
    }
}

#[tauri::command]
fn get_pdf_page_count(path: String) -> Result<PageInfo, String> {
    pdf_renderer::page_count(path)
}

#[tauri::command]
fn render_pdf_page(path: String, page_index: u32, scale: f64) -> Result<String, String> {
    pdf_renderer::render_page(path, page_index, scale)
}

// ---------------------------------------------------------------------------
// File index commands
// ---------------------------------------------------------------------------

#[tauri::command]
fn index_directory(
    path: String,
    state: State<'_, Mutex<FileIndex>>,
) -> Result<IndexStats, String> {
    let root = Path::new(&path);
    if !root.is_dir() {
        return Err(format!("'{}' no es un directorio valido", path));
    }
    let mut entries: HashMap<String, Vec<String>> = HashMap::new();
    let mut total = 0usize;
    for entry in WalkDir::new(root)
        .follow_links(true)
        .into_iter()
        .filter_map(|e| e.ok())
        .filter(|e| e.file_type().is_file())
    {
        let file_path = entry.path();
        if file_path
            .extension()
            .map(|ext| ext.to_string_lossy().to_lowercase() == "pdf")
            .unwrap_or(false)
        {
            let name = file_path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .to_lowercase();
            let full_path = file_path.to_string_lossy().to_string();
            entries.entry(name).or_default().push(full_path);
            total += 1;
        }
    }
    let mut idx = state.lock().map_err(|e| e.to_string())?;
    idx.entries = entries;
    idx.root_dir = Some(path.clone());
    Ok(IndexStats {
        total_files: total,
        root_dir: path,
    })
}

#[tauri::command]
fn search_file(
    filename: String,
    state: State<'_, Mutex<FileIndex>>,
) -> Result<Vec<String>, String> {
    let query = filename.trim().to_lowercase();
    let query = if query.ends_with(".pdf") {
        query
    } else {
        format!("{}.pdf", query)
    };
    let idx = state.lock().map_err(|e| e.to_string())?;
    if idx.root_dir.is_none() {
        return Err("No hay directorio indexado. Configure una carpeta primero.".to_string());
    }
    Ok(idx.entries.get(&query).cloned().unwrap_or_default())
}

#[tauri::command]
fn suggest_files(
    prefix: String,
    state: State<'_, Mutex<FileIndex>>,
) -> Vec<String> {
    let q = prefix.trim().to_lowercase();
    if q.is_empty() {
        return vec![];
    }
    let Ok(idx) = state.lock() else { return vec![]; };
    if idx.root_dir.is_none() {
        return vec![];
    }
    let mut results: Vec<String> = idx
        .entries
        .iter()
        .filter(|(k, _)| k.starts_with(&q))
        .flat_map(|(_, paths)| paths.iter().cloned())
        .collect();
    results.sort();
    results.truncate(20);
    results
}

#[tauri::command]
fn get_indexed_dir(state: State<'_, Mutex<FileIndex>>) -> Option<String> {
    state.lock().ok()?.root_dir.clone()
}

#[tauri::command]
fn move_file(
    source: String,
    folder_type: String,
    state: State<'_, Mutex<FileIndex>>,
) -> Result<String, String> {
    if folder_type != "MT" && folder_type != "NC" {
        return Err(format!("Tipo de carpeta invalido: '{}'", folder_type));
    }
    let source_path = Path::new(&source);
    if !source_path.exists() {
        return Err(format!("El archivo no existe: '{}'", source));
    }
    if let Some(parent_name) = source_path.parent().and_then(|p| p.file_name()) {
        let p = parent_name.to_string_lossy();
        if p == "MT" || p == "NC" {
            return Err(format!(
                "El archivo ya esta en la carpeta '{}'. {}",
                p,
                if p == folder_type {
                    "No es necesario moverlo.".to_string()
                } else {
                    format!("No se puede mover a '{}'.", folder_type)
                }
            ));
        }
    }
    let parent_dir = source_path
        .parent()
        .ok_or("No se puede determinar el directorio padre")?;
    let new_folder = parent_dir.join(&folder_type);
    std::fs::create_dir_all(&new_folder).map_err(|e| e.to_string())?;
    let filename = source_path
        .file_name()
        .ok_or("No se puede determinar el nombre del archivo")?;
    let destination = new_folder.join(filename);
    std::fs::rename(&source_path, &destination).map_err(|e| e.to_string())?;
    let dest_str = destination.to_string_lossy().to_string();
    let name_key = filename.to_string_lossy().to_lowercase();
    if let Ok(mut idx) = state.lock() {
        if let Some(paths) = idx.entries.get_mut(&name_key) {
            paths.retain(|p| p != &source);
            paths.push(dest_str.clone());
        }
    }
    Ok(dest_str)
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(Mutex::new(FileIndex::default()))
        .invoke_handler(tauri::generate_handler![
            index_directory,
            search_file,
            suggest_files,
            get_indexed_dir,
            move_file,
            get_pdf_page_count,
            render_pdf_page,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}