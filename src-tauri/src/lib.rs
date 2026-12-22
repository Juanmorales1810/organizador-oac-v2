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

/// Nombre en minúsculas → rutas absolutas
type Entries = HashMap<String, Vec<String>>;

#[derive(Default)]
struct FileIndex {
    entries: Entries,
    root_dir: Option<String>,
    /// Cantidad de archivos movidos; detecta escaneos que quedaron viejos
    moves: u64,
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

/// Recorre la carpeta completa e indexa todos los archivos por nombre en minúsculas.
fn scan(root: &Path) -> Result<Entries, String> {
    // WalkDir ignora errores más abajo: verificar acá que la raíz se pueda leer
    std::fs::read_dir(root).map_err(|e| format!("No se puede leer '{}': {}", root.display(), e))?;
    let mut entries = Entries::new();
    for entry in WalkDir::new(root)
        .follow_links(true)
        .into_iter()
        .filter_map(|e| e.ok())
        .filter(|e| e.file_type().is_file())
    {
        entries
            .entry(entry.file_name().to_string_lossy().to_lowercase())
            .or_default()
            .push(entry.path().to_string_lossy().to_string());
    }
    Ok(entries)
}

/// Busca archivos que contengan todos los términos (separados por espacios) en
/// el nombre. Un término con `\` o `/` se compara contra la ruta completa.
/// Los nombres que empiezan con el primer término van primero.
// ponytail: recorrido lineal, pasar a un índice de trigramas si con millones de archivos se nota lento
fn find(entries: &Entries, query: &str, limit: usize) -> Vec<String> {
    let query = query.trim().to_lowercase().replace('/', "\\");
    let terms: Vec<&str> = query.split_whitespace().collect();
    let Some(first) = terms.first() else {
        return vec![];
    };
    let (path_terms, name_terms): (Vec<&str>, Vec<&str>) =
        terms.iter().partition(|t| t.contains('\\'));
    let mut hits: Vec<(bool, &String)> = entries
        .iter()
        .filter(|(name, _)| name_terms.iter().all(|t| name.contains(t)))
        .flat_map(|(name, paths)| paths.iter().map(move |p| (!name.starts_with(first), p)))
        .filter(|(_, path)| {
            path_terms.is_empty() || {
                let path = path.to_lowercase().replace('/', "\\");
                path_terms.iter().all(|t| path.contains(t))
            }
        })
        .collect();
    hits.sort();
    hits.into_iter().take(limit).map(|(_, p)| p.clone()).collect()
}

/// Coincidencia exacta (con o sin `.pdf`); si no hay, búsqueda parcial.
fn search(entries: &Entries, query: &str) -> Vec<String> {
    let name = query.trim().to_lowercase();
    entries
        .get(&name)
        .or_else(|| entries.get(&format!("{}.pdf", name)))
        .filter(|paths| !paths.is_empty())
        .cloned()
        .unwrap_or_else(|| find(entries, query, 500))
}

/// PDFs de la misma carpeta (sin subcarpetas), ordenados por nombre.
fn siblings(entries: &Entries, path: &str) -> Vec<String> {
    let parent = Path::new(path).parent();
    let mut hits: Vec<(&String, &String)> = entries
        .iter()
        .filter(|(name, _)| name.ends_with(".pdf"))
        .flat_map(|(name, paths)| paths.iter().map(move |p| (name, p)))
        .filter(|(_, p)| Path::new(p).parent() == parent)
        .collect();
    hits.sort();
    hits.into_iter().map(|(_, p)| p.clone()).collect()
}

#[tauri::command(async)]
fn list_siblings(path: String, state: State<'_, Mutex<FileIndex>>) -> Vec<String> {
    state
        .lock()
        .map(|idx| siblings(&idx.entries, &path))
        .unwrap_or_default()
}

// `async`: corre fuera del hilo principal para no congelar la ventana
#[tauri::command(async)]
fn index_directory(
    path: String,
    state: State<'_, Mutex<FileIndex>>,
) -> Result<IndexStats, String> {
    // Un escaneo por vez: uno viejo no puede pisar el resultado de uno nuevo
    static SCAN_LOCK: Mutex<()> = Mutex::new(());
    let _guard = SCAN_LOCK.lock().map_err(|e| e.to_string())?;
    loop {
        let moves = state.lock().map_err(|e| e.to_string())?.moves;
        let entries = scan(Path::new(&path))?;
        let mut idx = state.lock().map_err(|e| e.to_string())?;
        // Si se movió un archivo durante el escaneo, el resultado quedó viejo
        if idx.moves != moves {
            continue;
        }
        let total_files = entries.values().map(Vec::len).sum();
        idx.entries = entries;
        idx.root_dir = Some(path.clone());
        return Ok(IndexStats {
            total_files,
            root_dir: path,
        });
    }
}

#[tauri::command(async)]
fn search_file(
    filename: String,
    state: State<'_, Mutex<FileIndex>>,
) -> Result<Vec<String>, String> {
    let idx = state.lock().map_err(|e| e.to_string())?;
    if idx.root_dir.is_none() {
        return Err("No hay directorio indexado. Configure una carpeta primero.".to_string());
    }
    Ok(search(&idx.entries, &filename))
}

#[tauri::command(async)]
fn suggest_files(prefix: String, state: State<'_, Mutex<FileIndex>>) -> Vec<String> {
    state
        .lock()
        .map(|idx| find(&idx.entries, &prefix, 20))
        .unwrap_or_default()
}

/// `fs::rename` reemplaza el destino sin avisar: rechazar si ya existe.
fn rename_no_replace(source: &Path, destination: &Path) -> Result<(), String> {
    if destination.try_exists().map_err(|e| e.to_string())? {
        return Err(format!(
            "Ya existe un archivo con ese nombre en el destino: '{}'. No se movió.",
            destination.display()
        ));
    }
    std::fs::rename(source, destination).map_err(|e| e.to_string())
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
    rename_no_replace(source_path, &destination)?;
    let dest_str = destination.to_string_lossy().to_string();
    let name_key = filename.to_string_lossy().to_lowercase();
    if let Ok(mut idx) = state.lock() {
        idx.moves += 1;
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
            list_siblings,
            move_file,
            get_pdf_page_count,
            render_pdf_page,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn indexa_y_busca() {
        let root = std::env::temp_dir().join(format!("oac-test-{}", std::process::id()));
        std::fs::create_dir_all(root.join("sub/MT")).unwrap();
        for f in ["1248871.pdf", "sub/Acta 1248871 Norte.PDF", "sub/MT/planilla.xlsx"] {
            std::fs::write(root.join(f), "").unwrap();
        }
        let entries = scan(&root).unwrap();
        std::fs::remove_dir_all(&root).unwrap();
        let names = |v: Vec<String>| -> Vec<String> {
            v.iter()
                .map(|p| Path::new(p).file_name().unwrap().to_string_lossy().to_string())
                .collect()
        };

        assert_eq!(entries.len(), 3);
        // Exacta gana sobre parcial
        assert_eq!(names(search(&entries, "1248871")), ["1248871.pdf"]);
        // Parcial: los que empiezan con el término van primero
        assert_eq!(
            names(find(&entries, "48871", 10)).len(),
            2
        );
        assert_eq!(names(find(&entries, "124", 10))[0], "1248871.pdf");
        // Varios términos en cualquier orden, sin distinguir mayúsculas
        assert_eq!(names(search(&entries, "NORTE acta")), ["Acta 1248871 Norte.PDF"]);
        // Por carpeta y otros tipos de archivo
        assert_eq!(names(search(&entries, "mt/ plani")), ["planilla.xlsx"]);
        assert!(find(&entries, "  ", 10).is_empty());
        assert_eq!(find(&entries, "a", 1).len(), 1);
        // Vecinos: solo PDFs de la misma carpeta
        let acta = search(&entries, "norte").remove(0);
        assert_eq!(siblings(&entries, &acta), [acta.clone()]);
        // Carpeta inaccesible: error, no un índice vacío
        assert!(scan(&root).is_err());
    }

    #[test]
    fn mover_no_reemplaza() {
        let root = std::env::temp_dir().join(format!("oac-test-mover-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let (a, b, c) = (root.join("a.pdf"), root.join("b.pdf"), root.join("c.pdf"));
        std::fs::write(&a, "nuevo").unwrap();
        std::fs::write(&b, "viejo").unwrap();

        let repetido = rename_no_replace(&a, &b);
        let intactos = (std::fs::read_to_string(&a).unwrap(), std::fs::read_to_string(&b).unwrap());
        let libre = rename_no_replace(&a, &c);
        let movido = !a.exists() && c.exists();
        std::fs::remove_dir_all(&root).unwrap();

        assert!(repetido.is_err());
        assert_eq!(intactos, ("nuevo".to_string(), "viejo".to_string()));
        assert!(libre.is_ok() && movido);
    }
}
