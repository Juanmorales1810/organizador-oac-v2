# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

Desktop app (Tauri v2 + Rust backend, React 19 + TypeScript frontend) for indexing, searching, viewing, and organizing PDF files within a folder tree. UI strings and comments in the codebase are in Spanish.

## Commands

```bash
pnpm install       # install deps
pnpm tauri dev      # run the app (Rust backend + Vite frontend, hot reload)
pnpm build          # tsc typecheck + vite build (frontend only, no bundling into app)
pnpm tauri build    # production build (installer/binary)
pnpm preview        # preview built frontend
```

There is no lint script. The only tests are the Rust index/search ones: `cd src-tauri && cargo test --lib`.

Rust backend alone can be typechecked/built from `src-tauri/`:
```bash
cd src-tauri && cargo check
```

**Runtime requirement:** `pdfium.dll` must sit next to `src-tauri/` (dev) or next to the built executable (prod). It's already vendored at `src-tauri/pdfium.dll` / `src-tauri/bin/pdfium.dll`. If PDF rendering commands fail with a "no se pudo cargar pdfium.dll" error, this is the first thing to check.

## Architecture

Frontend and backend communicate exclusively through Tauri's `invoke()` — there is no HTTP server; Rust commands run in-process.

```
React (src/)                    Rust (src-tauri/src/lib.rs)
App.tsx
 ├─ search input   ──invoke──▶  suggest_files / search_file
 ├─ move buttons   ──invoke──▶  move_file
 └─ PDFViewer.tsx
      ├─ page count ──invoke──▶ get_pdf_page_count
      └─ render     ──invoke──▶ render_pdf_page  (pdf_renderer mod → PDFium → PNG → base64)
```

### Backend (`src-tauri/src/lib.rs`, single file, ~300 lines)

All commands and state live in this one file:

- `FileIndex` (`HashMap<lowercase filename, Vec<absolute path>>`) is held in a Tauri-managed `Mutex`. It covers every file type, merges several root folders, is rebuilt by `index_directories` (at startup, manually, on the interval and at the optional daily time chosen in the UI; an unreadable root keeps its previous entries; batches are merged into the live index while scanning, so search works before it finishes, and a new request cancels the running one) and updated in place by `move_file`. Folders and interval are edited in `SettingsDialog.tsx` and persisted by the frontend in `localStorage`.
- Tauri commands exposed to the frontend: `index_directories`, `search_file`, `suggest_files`, `list_siblings`, `move_file`, `rename_file`, `get_pdf_page_count`, `render_pdf_page`.
- `move_file` moves a PDF into a `MT/` or `NC/` subfolder of its current directory and rejects the move if the file is already there.
- `mod pdf_renderer` encapsulates all PDFium interop: locating `pdfium.dll` relative to the executable, converting PDF points to pixels at 96 DPI × `scale`, and returning base64 PNG.

### Frontend (`src/`)

- `App.tsx` holds essentially all application state (single large component, not split into hooks/contexts). Notable patterns:
  - The search combobox (`role="combobox"` + `role="listbox"`) derives its visible input value from `highlightedIndex` + `deferredSuggestions` rather than storing it separately, and keeps focus in the input for all keyboard nav (↑↓, Tab/Shift+Tab, Enter, Escape).
  - `suppressNextSuggestionsRef` prevents the debounced suggestion fetch from reopening the dropdown right after a selection/search.
- `components/PDFViewer.tsx` is a self-contained viewer taking `filePath` as a prop:
  - `pageCacheRef` (`Map<"page:zoom", base64 png>`) avoids re-invoking Rust for already-rendered pages.
  - It is mounted once per opened file; `App` keeps the same `key` when that file is moved or renamed so page, zoom and scroll survive.
  - `useDeferredValue(zoom)` defers PDFium re-render until zoom settles.
  - `renderVersionRef` discards stale render responses when the user navigates quickly.
- `components/ui/` is shadcn/ui (`radix-luma` style, `hugeicons` icon library, mist base color — see `components.json`). Path alias `@/*` → `src/*`.

### Tauri config

- `capabilities/default.json` grants `core`, `opener`, `dialog`, `updater` permissions only.
- Releases: pushing a `vX.Y.Z` tag runs `.github/workflows/release.yml`, which signs and publishes the NSIS and MSI installers plus `latest.json`. The tag must match the version in `tauri.conf.json` (also bump `package.json` and `Cargo.toml`). `tauri.release.json` enables the signed updater artifacts only there, so local builds need no key. The `@tauri-apps/plugin-updater` and `tauri-plugin-updater` minor versions must match.
- Dev server is fixed to port 1420 (Tauri expects this exact port).
