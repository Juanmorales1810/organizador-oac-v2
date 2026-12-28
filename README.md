# Organizador OAC v2

Aplicación de escritorio para **buscar, visualizar y organizar archivos PDF** dentro de una carpeta indexada. Construida con Tauri v2 (Rust) + React 19 + TypeScript.

---

## ¿Qué hace?

1. **Indexa** recursivamente una carpeta del sistema de archivos y construye un mapa en memoria de todos los archivos encontrados (clave: nombre de archivo en minúsculas → lista de rutas absolutas).
2. **Busca** archivos por nombre con autocompletado estilo Google: el input muestra sugerencias mientras el usuario escribe, navegables con ↑↓ o Tab/Shift+Tab sin perder el foco del campo.
3. **Renderiza** el PDF seleccionado página por página usando **PDFium** (la misma biblioteca que usa Chrome), con soporte de zoom, paginación y pan con arrastrar.
4. **Mueve** el archivo a una subcarpeta `MT` o `NC` dentro de su directorio actual y actualiza el índice en memoria sin necesidad de re-indexar.
5. **Abre en el explorador** la ubicación del archivo seleccionado.

---

## Descargar, instalar y desinstalar

Para Windows de 64 bits, desde la [última release](https://github.com/Juanmorales1810/organizador-oac-v2/releases/latest): `-setup.exe` o `.msi`. Usar siempre el mismo formato en cada PC.

Para desinstalar: Configuración de Windows → Aplicaciones → Aplicaciones instaladas → `organizador-oac-v2` → Desinstalar. Los PDF y las carpetas indexadas no se tocan.

## Code signing policy

Las versiones publicadas todavía **no tienen firma de código de Windows**. Está previsto pedirla a SignPath Foundation; si aceptan el proyecto, se aplicará lo siguiente:

> Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org).

- Autor, revisor y aprobador: [Juanmorales1810](https://github.com/Juanmorales1810).
- Solo se firman instaladores compilados por GitHub Actions desde este repositorio, con aprobación manual de cada versión.

### Privacidad

La app no envía los archivos, sus nombres, las búsquedas ni la configuración a ningún sistema: todo se procesa en la PC.

La única conexión propia de la app es a GitHub, al abrirla y cada 6 horas, para saber si hay una versión nueva; la descarga empieza solo si el usuario toca "Actualizar". GitHub recibe los datos normales de una conexión, como la dirección IP ([su política de privacidad](https://docs.github.com/site-policy/privacy-policies/github-general-privacy-statement)). Esta consulta no se puede desactivar desde la app.

La interfaz usa Microsoft Edge WebView2. Si falta en la PC, el instalador lo descarga de Microsoft, y se rige por [la política de Microsoft](https://privacy.microsoft.com/privacystatement).

---

## Arquitectura

```
┌─────────────────────────────────────────────────────────┐
│  React (frontend)             Tauri (bridge)   Rust (backend) │
│                                                          │
│  App.tsx                                                 │
│  ├── Buscador (combobox)  ──invoke──▶  suggest_files     │
│  ├── Botón Buscar         ──invoke──▶  search_file       │
│  ├── Botón Mover (MT/NC)  ──invoke──▶  move_file         │
│  └── PDFViewer.tsx                                       │
│       ├── Carga info      ──invoke──▶  get_pdf_page_count│
│       └── Renderiza       ──invoke──▶  render_pdf_page   │
│                                          │               │
│                                     pdf_renderer mod     │
│                                     (PDFium → PNG → b64) │
└─────────────────────────────────────────────────────────┘
```

Toda la comunicación entre frontend y backend usa `invoke()` de Tauri. El backend **no expone HTTP**; los comandos corren en el mismo proceso como funciones Rust normales.

---

## Estructura del proyecto

```
organizador-oac-v2/
├── src/                        # Frontend React/TypeScript
│   ├── App.tsx                 # Componente raíz: buscador + barra de acciones + layout
│   └── components/
│       ├── PDFViewer.tsx       # Visor de PDF (paginación, zoom, caché de páginas)
│       └── ui/                 # Componentes shadcn/ui (Button, Input, Badge, etc.)
│
└── src-tauri/                  # Backend Rust
    ├── src/
    │   ├── lib.rs              # Toda la lógica: índice, búsqueda, render, mover
    │   └── main.rs             # Entry point (solo llama a lib::run())
    ├── capabilities/
    │   └── default.json        # Permisos Tauri: core, opener, dialog
    └── tauri.conf.json         # Configuración de la app (nombre, ventana, bundler)
```

---

## Backend: comandos Tauri (`lib.rs`)

### Estado compartido

```rust
struct FileIndex {
    entries: HashMap<String, Vec<String>>,  // "1248871.pdf" → ["/ruta/a/archivo.pdf", ...]
}
```

Vive en un `Mutex<FileIndex>` gestionado por Tauri. Persiste durante toda la sesión (se re-indexa al iniciar, a pedido y cada tantos minutos según el intervalo elegido y, opcionalmente, a una hora fija por día; carpetas, intervalo y horario se guardan en `localStorage`).

### Comandos disponibles

| Comando                                    | Descripción                                                                                               |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| `index_directories(paths)`                 | Recorre las carpetas en paralelo e indexa todos los archivos. Si una falla, conserva lo que ya tenía.                                  |
| `search_file(filename)`                    | Exacta por nombre (agrega `.pdf` si falta); si no hay, parcial: todos los términos, en cualquier orden (máx. 500).                              |
| `suggest_files(prefix)`                    | Retorna hasta 20 rutas que contienen todos los términos; primero las que empiezan con el texto.                               |
| `list_siblings(path)`                      | PDFs de la misma carpeta, ordenados por nombre (para recorrerlos con ← →).                                |
| `move_file(source, folder_type)`           | Mueve el archivo a `<padre>/MT/` o `<padre>/NC/`, actualiza el índice. Rechaza si ya está en esa carpeta o si el destino ya existe. |
| `rename_file(source, new_name)`            | Renombra en la misma carpeta, conservando la extensión. Rechaza nombres inválidos o ya usados.            |
| `get_pdf_page_count(path)`                 | Abre el PDF con PDFium y devuelve el número de páginas.                                                   |
| `render_pdf_page(path, page_index, scale)` | Renderiza una página a PNG y la devuelve como string Base64.                                              |

### Módulo `pdf_renderer`

Encapsula toda la integración con PDFium:

- Carga `pdfium.dll` buscándola junto al ejecutable (o 1–2 niveles arriba). Si no la encuentra, intenta cargarla desde el sistema.
- Convierte puntos PDF → píxeles a 96 DPI y aplica el factor `scale`.
- Devuelve PNG en Base64 para que el frontend lo muestre como `<img src="data:image/png;base64,...">`.

> **Requisito de tiempo de ejecución:** `pdfium.dll` (Windows) debe estar junto al ejecutable. Descárgala de [github.com/bblanchon/pdfium-binaries](https://github.com/bblanchon/pdfium-binaries/releases).

---

## Frontend: componentes React

### `App.tsx`

Contiene todo el estado de la aplicación y la UI principal:

- **Atajos**: `M` / `N` mueven a MT / NC, `F2` renombra, `←` / `→` cambian de PDF (resultados o carpeta actual), `Ctrl+F` enfoca el buscador. No actúan mientras se escribe.
- **Buscador con autocompletado**: campo `role="combobox"` con debounce de 350 ms. Las sugerencias son un `role="listbox"` absolutamente posicionado. La navegación por teclado (↑↓, Tab, Enter, Escape) se gestiona en el `onKeyDown` del input — el foco **nunca sale del campo**. El valor visible del input se deriva de `highlightedIndex` + `deferredSuggestions` sin estado adicional.
- **`suppressNextSuggestionsRef`**: ref booleano que evita que el debounce re-muestre el dropdown después de seleccionar una sugerencia o ejecutar una búsqueda.
- **Barra de acciones**: botones MT/NC para mover el archivo, nombre del archivo actual y botón "Mostrar en carpeta" (`revealItemInDir` del plugin `opener`).
- **Panel de resultados**: aparece solo cuando hay múltiples coincidencias; permite seleccionar cuál visualizar.

### `PDFViewer.tsx`

Visor autocontenido que recibe `filePath` como prop:

- **Caché de páginas renderizadas**: `pageCacheRef` es un `Map<string, string>` con clave `"ruta:página:zoom"`. Si la combinación ya fue renderizada, devuelve la imagen del caché sin llamar a Rust.
- **`useDeferredValue(zoom)`**: el renderizado de PDFium solo se dispara cuando el zoom deja de cambiar, no en cada paso intermedio.
- **`renderVersionRef`**: contador que descarta respuestas de renders anteriores si el usuario navegó rápido.
- Soporta zoom con Ctrl+scroll o botones, y pan arrastrando.

---

## Patrones de performance aplicados

| Patrón                            | Dónde                                                          | Por qué                                                                         |
| --------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `useDeferredValue`                | `PDFViewer` (zoom), `App` (sugerencias)                        | Diferir renders costosos mientras el usuario interactúa.                        |
| `useRef` para valores transientes | `debounceRef`, `suppressNextSuggestionsRef`, `dragStart`, etc. | Evitar re-renders por valores que no afectan la UI directamente.                |
| Caché con `Map`                   | `pageCacheRef` en `PDFViewer`                                  | No volver a invocar Rust si la página ya fue renderizada.                       |
| Derivar estado en render          | `visibleInputValue` en `App`                                   | Evitar estado duplicado: el valor visible del input se calcula, no se almacena. |

---

## Requisitos de desarrollo

- [Node.js](https://nodejs.org) ≥ 18 + [pnpm](https://pnpm.io)
- [Rust](https://rustup.rs) (stable)
- [Tauri CLI v2](https://tauri.app/start/prerequisites/)
- `pdfium.dll` en `src-tauri/` (para desarrollo) o junto al ejecutable (para producción)

## Comandos

```bash
# Instalar dependencias
pnpm install

# Desarrollo (abre la ventana de la app con hot-reload del frontend)
pnpm tauri dev

# Build de producción
pnpm tauri build
```

## IDE recomendado

[VS Code](https://code.visualstudio.com/) con las extensiones:

- [Tauri](https://marketplace.visualstudio.com/items?itemName=tauri-apps.tauri-vscode)
- [rust-analyzer](https://marketplace.visualstudio.com/items?itemName=rust-lang.rust-analyzer)

## Publicar una versión

1. Subir el número de versión en `package.json`, `src-tauri/Cargo.toml` y `src-tauri/tauri.conf.json`.
2. Hacer commit, crear el tag `vX.Y.Z` con ese mismo número y subirlo.

GitHub Actions compila, firma y publica la release. Las apps instaladas (desde la 0.3.0) avisan y se actualizan solas.

Requiere los secretos `TAURI_SIGNING_PRIVATE_KEY` y `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. **Sin la clave privada original, las apps instaladas no aceptan más actualizaciones**: guardar una copia fuera del repo.

## Licencia

[MIT](LICENSE). PDFium y sus dependencias conservan las suyas: ver [`src-tauri/licenses`](src-tauri/licenses) y [`src-tauri/LICENSE`](src-tauri/LICENSE) (pdfium-binaries).
