use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::Mutex;
use tauri::{Emitter, State};
use walkdir::WalkDir;

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

/// Nombre en minúsculas → rutas absolutas
type Entries = HashMap<String, BTreeSet<String>>;

#[derive(Default)]
struct FileIndex {
    entries: Entries,
    /// Archivos movidos (origen, destino) desde que empezó el último escaneo
    moves: Vec<(String, String)>,
}

// ---------------------------------------------------------------------------
// Data types
// ---------------------------------------------------------------------------

#[derive(Serialize)]
struct IndexStats {
    total_files: usize,
    /// Carpetas que no se pudieron leer
    failed: Vec<String>,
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

/// Suma `found` al índice; las rutas repetidas no se duplican.
fn merge(entries: &mut Entries, found: Entries) {
    for (name, paths) in found {
        entries.entry(name).or_default().extend(paths);
    }
}

fn apply_move(entries: &mut Entries, source: &str, destination: &str) {
    let key = |path: &str| {
        Path::new(path)
            .file_name()
            .map(|name| name.to_string_lossy().to_lowercase())
            .unwrap_or_default()
    };
    if let Some(paths) = entries.get_mut(&key(source)) {
        paths.remove(source);
    }
    entries
        .entry(key(destination))
        .or_default()
        .insert(destination.to_string());
}

/// Recibe cada tanda de archivos encontrados; `false` cancela el escaneo.
type Publish<'a> = &'a (dyn Fn(&Entries) -> bool + Sync);

const BATCH_SIZE: usize = 500;

/// Recorre la carpeta completa e indexa todos los archivos por nombre en minúsculas.
fn scan(root: &Path, publish: Publish) -> Result<Entries, String> {
    // WalkDir ignora errores más abajo: verificar acá que la raíz se pueda leer
    std::fs::read_dir(root).map_err(|e| format!("No se puede leer '{}': {}", root.display(), e))?;
    let mut entries = Entries::new();
    let mut batch = Entries::new();
    let mut batch_len = 0;
    for entry in WalkDir::new(root)
        .follow_links(true)
        .into_iter()
        .filter_map(|e| e.ok())
        .filter(|e| e.file_type().is_file())
    {
        batch
            .entry(entry.file_name().to_string_lossy().to_lowercase())
            .or_default()
            .insert(entry.path().to_string_lossy().to_string());
        batch_len += 1;
        if batch_len == BATCH_SIZE {
            if !publish(&batch) {
                return Err("Cancelado".to_string());
            }
            merge(&mut entries, std::mem::take(&mut batch));
            batch_len = 0;
        }
    }
    publish(&batch);
    merge(&mut entries, batch);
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
        .map(|paths| paths.iter().cloned().collect())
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

/// Windows no distingue mayúsculas en las rutas.
fn is_inside(path: &str, root: &str) -> bool {
    Path::new(&path.to_lowercase()).starts_with(root.to_lowercase())
}

/// Descarta carpetas repetidas o contenidas en otra, para no duplicar archivos.
fn outer_roots(roots: &[String]) -> Vec<&String> {
    roots
        .iter()
        .enumerate()
        .filter(|(i, root)| {
            !roots.iter().enumerate().any(|(j, other)| {
                *i != j && is_inside(root, other) && (j < *i || !is_inside(other, root))
            })
        })
        .map(|(_, root)| root)
        .collect()
}

/// Escanea todas las carpetas en paralelo. Devuelve el índice y las que fallaron.
fn scan_all(roots: &[String], publish: Publish) -> (Entries, Vec<String>) {
    let mut entries = Entries::new();
    let mut failed = vec![];
    std::thread::scope(|s| {
        let scans: Vec<_> = outer_roots(roots)
            .into_iter()
            .map(|root| (root, s.spawn(move || scan(Path::new(root), publish))))
            .collect();
        for (root, handle) in scans {
            match handle.join() {
                Ok(Ok(found)) => merge(&mut entries, found),
                _ => failed.push(root.clone()),
            }
        }
    });
    (entries, failed)
}

/// Conserva lo ya indexado de las carpetas que fallaron (ej: red caída).
fn keep_failed(entries: &mut Entries, old: &Entries, failed: &[String]) {
    if failed.is_empty() {
        return;
    }
    for (name, paths) in old {
        for path in paths {
            if failed.iter().any(|root| is_inside(path, root)) {
                entries.entry(name.clone()).or_default().insert(path.clone());
            }
        }
    }
}

/// Indexa en segundo plano: lo encontrado se puede buscar antes de terminar.
/// Un pedido nuevo cancela el que esté en curso.
// `async`: corre fuera del hilo principal para no congelar la ventana
#[tauri::command(async)]
fn index_directories(
    paths: Vec<String>,
    app: tauri::AppHandle,
    state: State<'_, Mutex<FileIndex>>,
) -> Result<IndexStats, String> {
    // Un escaneo por vez: uno viejo no puede pisar el resultado de uno nuevo
    static SCAN_LOCK: Mutex<()> = Mutex::new(());
    static LATEST: AtomicU64 = AtomicU64::new(0);
    let run = LATEST.fetch_add(1, Ordering::SeqCst) + 1;
    let is_current = || LATEST.load(Ordering::SeqCst) == run;
    let _guard = SCAN_LOCK.lock().map_err(|e| e.to_string())?;

    state.lock().map_err(|e| e.to_string())?.moves.clear();
    let scanned = AtomicUsize::new(0);
    let publish = |batch: &Entries| {
        if !is_current() {
            return false;
        }
        if let Ok(mut idx) = state.lock() {
            merge(&mut idx.entries, batch.clone());
        }
        let len: usize = batch.values().map(BTreeSet::len).sum();
        let total = scanned.fetch_add(len, Ordering::Relaxed) + len;
        let _ = app.emit("index-progress", total);
        true
    };
    let (mut entries, failed) = scan_all(&paths, &publish);
    if !is_current() {
        return Err("Cancelado".to_string());
    }

    let mut idx = state.lock().map_err(|e| e.to_string())?;
    keep_failed(&mut entries, &idx.entries, &failed);
    // El escaneo pudo ver los archivos antes de que se movieran
    for (source, destination) in &idx.moves {
        apply_move(&mut entries, source, destination);
    }
    let total_files = entries.values().map(BTreeSet::len).sum();
    idx.entries = entries;
    Ok(IndexStats {
        total_files,
        failed,
    })
}

#[tauri::command(async)]
fn search_file(
    filename: String,
    state: State<'_, Mutex<FileIndex>>,
) -> Result<Vec<String>, String> {
    let idx = state.lock().map_err(|e| e.to_string())?;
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
    // Cambiar solo mayúsculas: en Windows el destino "existe" porque es el mismo archivo
    let same_file = source.to_string_lossy().to_lowercase()
        == destination.to_string_lossy().to_lowercase();
    if !same_file && destination.try_exists().map_err(|e| e.to_string())? {
        return Err(format!(
            "Ya existe un archivo con ese nombre en el destino: '{}'. No se hicieron cambios.",
            destination.display()
        ));
    }
    std::fs::rename(source, destination).map_err(|e| e.to_string())
}

/// Ruta con el nuevo nombre, en la misma carpeta y con la misma extensión.
fn renamed_path(source: &Path, new_stem: &str) -> Result<PathBuf, String> {
    let stem = new_stem.trim();
    if stem.is_empty() {
        return Err("El nombre no puede estar vacío".to_string());
    }
    if stem.contains(|c: char| c.is_control() || r#"<>:"/\|?*"#.contains(c)) {
        return Err(r#"El nombre no puede contener < > : " / \ | ? *"#.to_string());
    }
    let name = match source.extension() {
        Some(ext) => format!("{}.{}", stem, ext.to_string_lossy()),
        // Windows descarta los puntos finales
        None => stem.trim_end_matches('.').to_string(),
    };
    if name.is_empty() {
        return Err("El nombre no puede estar vacío".to_string());
    }
    Ok(source.with_file_name(name))
}

#[tauri::command]
fn rename_file(
    source: String,
    new_name: String,
    state: State<'_, Mutex<FileIndex>>,
) -> Result<String, String> {
    let source_path = Path::new(&source);
    let destination = renamed_path(source_path, &new_name)?;
    rename_no_replace(source_path, &destination)?;
    let dest_str = destination.to_string_lossy().to_string();
    if let Ok(mut idx) = state.lock() {
        apply_move(&mut idx.entries, &source, &dest_str);
        idx.moves.push((source, dest_str.clone()));
    }
    Ok(dest_str)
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
    if let Ok(mut idx) = state.lock() {
        apply_move(&mut idx.entries, &source, &dest_str);
        idx.moves.push((source.clone(), dest_str.clone()));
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
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(Mutex::new(FileIndex::default()))
        .invoke_handler(tauri::generate_handler![
            index_directories,
            search_file,
            suggest_files,
            list_siblings,
            move_file,
            rename_file,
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
        let entries = scan(&root, &|_| true).unwrap();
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
        // Varias carpetas: la repetida y la anidada no duplican archivos
        let raiz = root.to_string_lossy().to_string();
        let roots = [raiz.clone(), raiz.to_uppercase(), root.join("sub").to_string_lossy().to_string()];
        assert_eq!(outer_roots(&roots), [&raiz]);
        // Una carpeta caída conserva lo que ya tenía indexado; una quitada, no
        let (mut nuevo, failed) = scan_all(std::slice::from_ref(&raiz), &|_| true);
        assert_eq!((nuevo.len(), &failed), (0, &vec![raiz]));
        keep_failed(&mut nuevo, &entries, &failed);
        assert_eq!(nuevo.len(), 3);
        let mut quitada = Entries::new();
        keep_failed(&mut quitada, &entries, &[]);
        assert!(quitada.is_empty());
        // Carpeta inaccesible: error, no un índice vacío
        assert!(scan(&root, &|_| true).is_err());
    }

    #[test]
    fn publica_por_tandas_y_cancela() {
        let root = std::env::temp_dir().join(format!("oac-test-tandas-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        for i in 0..BATCH_SIZE + 1 {
            std::fs::write(root.join(format!("{i}.pdf")), "").unwrap();
        }
        let parcial = Mutex::new(Entries::new());
        let tandas = AtomicUsize::new(0);
        let completo = scan(&root, &|batch| {
            tandas.fetch_add(1, Ordering::Relaxed);
            merge(&mut parcial.lock().unwrap(), batch.clone());
            true
        });
        let cancelado = scan(&root, &|_| false);
        std::fs::remove_dir_all(&root).unwrap();

        let mut completo = completo.unwrap();
        assert_eq!(completo.len(), BATCH_SIZE + 1);
        assert_eq!(tandas.into_inner(), 2);
        assert_eq!(*parcial.lock().unwrap(), completo);
        assert!(cancelado.is_err());

        // Repetir no duplica; un archivo movido durante el escaneo queda en su destino
        merge(&mut completo, parcial.into_inner().unwrap());
        let origen = root.join("7.pdf").to_string_lossy().to_string();
        apply_move(&mut completo, &origen, "MT/7.pdf");
        assert_eq!(search(&completo, "7"), ["MT/7.pdf"]);
    }

    #[test]
    fn renombra() {
        let src = Path::new("carpeta").join("Viejo.v1.PDF");
        // Conserva carpeta y extensión
        assert_eq!(renamed_path(&src, " 1248871 ").unwrap(), Path::new("carpeta").join("1248871.PDF"));
        for malo in ["", "  ", "..\\otro", "a/b", "c:x", "que?", "a\nb"] {
            assert!(renamed_path(&src, malo).is_err(), "{malo:?}");
        }

        // El índice encuentra el nombre nuevo y olvida el viejo
        let mut entries = Entries::new();
        apply_move(&mut entries, "", "x/viejo.pdf");
        apply_move(&mut entries, "x/viejo.pdf", "x/nuevo.pdf");
        assert!(search(&entries, "viejo").is_empty());
        assert_eq!(search(&entries, "nuevo"), ["x/nuevo.pdf"]);

        // Cambiar solo mayúsculas está permitido
        let root = std::env::temp_dir().join(format!("oac-test-nombre-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("acta.pdf"), "").unwrap();
        let cambio = rename_no_replace(&root.join("acta.pdf"), &root.join("ACTA.pdf"));
        let nombre = std::fs::read_dir(&root).unwrap().next().unwrap().unwrap().file_name();
        std::fs::remove_dir_all(&root).unwrap();
        assert!(cambio.is_ok());
        assert_eq!(nombre, "ACTA.pdf");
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
