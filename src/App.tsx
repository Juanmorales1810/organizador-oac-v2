import { useCallback, useEffect, useDeferredValue, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { Toaster } from "@/components/ui/sonner";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { ScrollArea } from "@/components/ui/scroll-area";
import PDFViewer from "@/components/PDFViewer";
import EmptyState, { Kbd } from "@/components/EmptyState";
import RenameField from "@/components/RenameField";
import SettingsDialog, { type Settings } from "@/components/SettingsDialog";
import { nextRun } from "@/lib/schedule";
import UpdateBanner from "@/components/UpdateBanner";
import WindowControls from "@/components/WindowControls";
import { HugeiconsIcon } from "@hugeicons/react";
import {
    ArrowReloadHorizontalIcon,
    CogIcon,
    File01Icon,
    FileSearchIcon,
    Folder02Icon,
    FolderAddIcon,
    FolderOpenIcon,
    FolderSearchIcon,
    PencilEdit02Icon,
    Loading03Icon,
    Search01Icon,
} from "@hugeicons/core-free-icons";

interface IndexStats {
    total_files: number;
    failed: string[];
}

const FOLDERS_KEY = "carpetas-indexadas";
const INTERVAL_KEY = "intervalo-minutos";
const DAILY_KEY = "horario-diario";

function loadSettings(): Settings {
    const saved = localStorage.getItem(FOLDERS_KEY);
    // Hasta la 0.2.0 se guardaba una sola carpeta
    const single = localStorage.getItem("carpeta-indexada");
    return {
        folders: saved ? JSON.parse(saved) : single ? [single] : [],
        intervalMinutes: Number(localStorage.getItem(INTERVAL_KEY) ?? 5),
        dailyTime: localStorage.getItem(DAILY_KEY) ?? "",
    };
}

export default function App() {
    const [settings, setSettings] = useState(loadSettings);
    const { folders, intervalMinutes, dailyTime } = settings;
    const [settingsOpen, setSettingsOpen] = useState(false);
    const [failedFolders, setFailedFolders] = useState<string[]>([]);
    const [indexStatus, setIndexStatus] = useState("");
    // Archivos recorridos por el indexado en curso
    const [indexProgress, setIndexProgress] = useState(0);
    const indexingRef = useRef(false);
    const indexRunRef = useRef(0);
    const [indexStats, setIndexStats] = useState<IndexStats | null>(null);
    const [indexing, setIndexing] = useState(false);
    const [query, setQuery] = useState("");
    const [results, setResults] = useState<string[]>([]);
    const [selectedFile, setSelectedPath] = useState<string | null>(null);
    // Identifica cada apertura del visor. Mover o renombrar solo cambia la ruta
    // (setSelectedPath), así el visor no se recarga
    const [viewId, setViewId] = useState(0);
    const setSelectedFile = (path: string | null) => {
        setSelectedPath(path);
        setViewId((id) => id + 1);
    };
    // Archivo elegido sin lista de resultados: ← → recorren su carpeta
    const [navAnchor, setNavAnchor] = useState<string | null>(null);
    const [siblings, setSiblings] = useState<string[]>([]);
    const searchInputRef = useRef<HTMLInputElement>(null);
    const [searching, setSearching] = useState(false);
    const [moving, setMoving] = useState(false);
    // Archivo cuyo nombre se está editando; al cambiar de archivo se descarta
    const [renamingFile, setRenamingFile] = useState<string | null>(null);
    const [suggestions, setSuggestions] = useState<string[]>([]);
    const [showSuggestions, setShowSuggestions] = useState(false);
    const [highlightedIndex, setHighlightedIndex] = useState(-1);
    // rerender-use-ref-transient-values: timer id is transient, not render state
    const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    // rerender-use-ref-transient-values: flag to suppress suggestions after a selection or search
    const suppressNextSuggestionsRef = useRef(false);
    const searchWrapperRef = useRef<HTMLDivElement>(null);
    // ref para scroll-into-view del item resaltado en el dropdown
    const suggestionsListRef = useRef<HTMLDivElement>(null);
    // rerender-use-deferred-value: defer rendering the suggestion list to keep input responsive
    const deferredSuggestions = useDeferredValue(suggestions);

    // Se puede buscar mientras indexa: el backend publica resultados parciales.
    // Solo depende de que haya carpetas: una actualización automática no debe reabrir las sugerencias
    const canSearch = folders.length > 0;

    // Debounce: search as the user types and populate the suggestion dropdown
    useEffect(() => {
        const q = query.trim();
        if (debounceRef.current) clearTimeout(debounceRef.current);
        if (!q || !canSearch) {
            setSuggestions([]);
            setShowSuggestions(false);
            return;
        }
        debounceRef.current = setTimeout(() => {
            invoke<string[]>("suggest_files", { prefix: q })
                .then((found) => {
                    if (suppressNextSuggestionsRef.current) {
                        suppressNextSuggestionsRef.current = false;
                        setSuggestions([]);
                        setShowSuggestions(false);
                        return;
                    }
                    setSuggestions(found);
                    setShowSuggestions(found.length > 0);
                    setHighlightedIndex(-1);
                })
                .catch(() => {
                    setSuggestions([]);
                    setShowSuggestions(false);
                });
        }, 350);
        return () => {
            if (debounceRef.current) clearTimeout(debounceRef.current);
        };
    }, [query, canSearch]);

    // Hide suggestions when clicking outside the search wrapper
    useEffect(() => {
        const handler = (e: MouseEvent) => {
            if (
                searchWrapperRef.current &&
                !searchWrapperRef.current.contains(e.target as Node)
            ) {
                setShowSuggestions(false);
            }
        };
        // Captura: la zona de arrastre de Tauri corta la propagación del mousedown
        document.addEventListener("mousedown", handler, true);
        return () =>
            document.removeEventListener("mousedown", handler, true);
    }, []);

    // Scroll the highlighted suggestion into view
    useEffect(() => {
        if (highlightedIndex >= 0 && suggestionsListRef.current) {
            const el = suggestionsListRef.current.querySelector<HTMLElement>(
                `#suggestion-${highlightedIndex}`,
            );
            el?.scrollIntoView({ block: "nearest" });
        }
    }, [highlightedIndex]);

    // silent: actualización automática, sin avisos ni bloquear la interfaz
    const indexFolders = useCallback(
        async (paths: string[], silent = false) => {
            if (silent && indexingRef.current) return null;
            const run = ++indexRunRef.current;
            indexingRef.current = true;
            if (!silent) {
                setIndexing(true);
                setIndexProgress(0);
            }
            try {
                const stats = await invoke<IndexStats>("index_directories", {
                    paths,
                });
                if (run !== indexRunRef.current) return null;
                const { failed, total_files } = stats;
                // Sin carpetas, o ninguna se pudo leer: no hay dónde buscar
                const usable = total_files > 0 || failed.length < paths.length;
                setIndexStats(usable ? stats : null);
                setFailedFolders(failed);
                setIndexStatus(
                    failed.length
                        ? `Sin acceso a ${failed.length} de ${paths.length}`
                        : `Actualizado ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`,
                );
                if (failed.length && !silent)
                    toast.warning(`No se pudo leer: ${failed.join(", ")}`);
                return usable ? stats : null;
            } catch (err) {
                if (run !== indexRunRef.current) return null;
                setIndexStatus("No se pudo actualizar");
                if (!silent) toast.error(`Error al indexar: ${String(err)}`);
                return null;
            } finally {
                if (run === indexRunRef.current) {
                    indexingRef.current = false;
                    setIndexing(false);
                }
            }
        },
        [],
    );

    useEffect(() => {
        const unlisten = listen<number>("index-progress", (e) =>
            setIndexProgress(e.payload),
        );
        return () => void unlisten.then((stop) => stop());
    }, []);

    // Al iniciar, volver a indexar las carpetas guardadas
    useEffect(() => {
        const saved = loadSettings().folders;
        if (saved.length) void indexFolders(saved);
    }, [indexFolders]);

    // Actualización automática del índice
    useEffect(() => {
        if (!folders.length || !intervalMinutes) return;
        const id = setInterval(
            () => void indexFolders(folders, true),
            intervalMinutes * 60_000,
        );
        return () => clearInterval(id);
    }, [folders, intervalMinutes, indexFolders]);

    // Horario diario. Se compara contra el reloj en vez de usar un solo
    // setTimeout: si la PC estaba suspendida a esa hora, indexa al despertar
    useEffect(() => {
        if (!folders.length || !dailyTime) return;
        let next = nextRun(dailyTime, new Date());
        const id = setInterval(() => {
            const now = new Date();
            if (now < next) return;
            next = nextRun(dailyTime, now);
            void indexFolders(folders, true);
        }, 30_000);
        return () => clearInterval(id);
    }, [folders, dailyTime, indexFolders]);

    const handleReindex = async (paths = folders) => {
        const stats = await indexFolders(paths);
        if (stats)
            toast.success(
                `Índice actualizado: ${stats.total_files.toLocaleString()} archivos`,
            );
    };

    const handleSaveSettings = (next: Settings) => {
        localStorage.setItem(FOLDERS_KEY, JSON.stringify(next.folders));
        localStorage.setItem(INTERVAL_KEY, String(next.intervalMinutes));
        localStorage.setItem(DAILY_KEY, next.dailyTime);
        setSettings(next);
        setSettingsOpen(false);
        if (next.folders.join("|") === folders.join("|")) return;
        // Agregar carpetas no interrumpe lo que se está viendo; quitarlas sí
        if (folders.some((f) => !next.folders.includes(f))) {
            setResults([]);
            setSelectedFile(null);
            setNavAnchor(null);
        }
        void handleReindex(next.folders);
    };

    useEffect(() => {
        setSiblings([]);
        if (!navAnchor) return;
        let cancelled = false;
        invoke<string[]>("list_siblings", { path: navAnchor })
            .then((found) => !cancelled && setSiblings(found))
            .catch(() => {});
        return () => {
            cancelled = true;
        };
    }, [navAnchor]);

    const selectSingle = (path: string) => {
        setResults([]);
        setSelectedFile(path);
        setNavAnchor(path);
        // Soltar el buscador para que M, N y las flechas actúen sobre el PDF
        searchInputRef.current?.blur();
    };

    const handleSuggestionClick = (path: string) => {
        suppressNextSuggestionsRef.current = true;
        const filename = (path.split(/[\\/]/).pop() ?? path).replace(
            /\.pdf$/i,
            "",
        );
        setQuery(filename);
        selectSingle(path);
        setSuggestions([]);
        setShowSuggestions(false);
    };

    const handleSearch = async (e?: React.FormEvent) => {
        e?.preventDefault();
        suppressNextSuggestionsRef.current = true;
        setShowSuggestions(false);
        const q = query.trim();
        if (!q) {
            toast.warning("Ingresa un nombre o número de archivo");
            return;
        }
        if (!canSearch) {
            toast.warning("Configura una carpeta primero");
            return;
        }
        setSearching(true);
        setResults([]);
        setSelectedFile(null);
        setNavAnchor(null);
        searchInputRef.current?.blur();
        try {
            const found = await invoke<string[]>("search_file", {
                filename: q,
            });
            if (found.length === 0) {
                toast.info(
                    indexing
                        ? `"${q}" todavía no aparece: la indexación sigue en curso`
                        : `No se encontró "${q}"`,
                );
            } else if (found.length === 1) {
                selectSingle(found[0]);
            } else {
                setResults(found);
                toast.info(
                    `${found.length} resultados encontrados. Selecciona uno.`,
                );
            }
        } catch (err) {
            toast.error(String(err));
        } finally {
            setSearching(false);
        }
    };

    // Mantener el lugar en la lista (→ sigue con el próximo PDF) y la vista abierta
    const relocateFile = (source: string, dest: string) => {
        const relocate = (list: string[]) =>
            list.map((p) => (p === source ? dest : p));
        setResults(relocate);
        setSiblings(relocate);
        setSelectedPath((current) => (current === source ? dest : current));
    };

    const handleRename = async (newName: string) => {
        if (!selectedFile || moving) return;
        const source = selectedFile;
        setMoving(true);
        try {
            const dest = await invoke<string>("rename_file", {
                source,
                newName,
            });
            setRenamingFile(null);
            if (dest === source) return;
            toast.success(`Renombrado a ${dest.split(/[\\/]/).pop()}`);
            relocateFile(source, dest);
        } catch (err) {
            toast.error(String(err));
        } finally {
            setMoving(false);
        }
    };

    const handleMove = async (folderType: "MT" | "NC") => {
        if (!selectedFile || !isPdf || moving) return;
        const source = selectedFile;
        setMoving(true);
        try {
            const dest = await invoke<string>("move_file", {
                source,
                folderType,
            });
            toast.success(`Archivo movido a ${folderType}`);
            relocateFile(source, dest);
        } catch (err) {
            toast.error(String(err));
        } finally {
            setMoving(false);
        }
    };

    // || : la raíz de una unidad ("D:\\") termina en separador
    const folderName =
        folders.length > 1
            ? `${folders.length} carpetas`
            : folders[0]?.split(/[\\/]/).pop() || folders[0];
    const isPdf = !!selectedFile && /\.pdf$/i.test(selectedFile);

    // ← → recorren los resultados o, si hay uno solo, los PDFs de su carpeta
    const navFiles = (results.length > 1 ? results : siblings).filter((p) =>
        /\.pdf$/i.test(p),
    );
    const navIndex = selectedFile ? navFiles.indexOf(selectedFile) : -1;
    const prevFile = navFiles[navIndex - 1];
    const nextFile = navFiles[navIndex + 1];

    // Atajos. Sin dependencias: siempre usa el estado del último render
    useEffect(() => {
        const handler = (e: KeyboardEvent) => {
            if (document.querySelector("dialog[open]")) return;
            const key = e.key.toLowerCase();
            if (e.ctrlKey && !e.altKey && !e.shiftKey && key === "f") {
                e.preventDefault();
                searchInputRef.current?.focus();
                searchInputRef.current?.select();
                return;
            }
            if (e.repeat || e.ctrlKey || e.altKey || e.metaKey) return;
            // No interferir al escribir en el buscador o elegir el intervalo
            if ((e.target as HTMLElement).closest("input, select, textarea, dialog"))
                return;
            if (key === "m") void handleMove("MT");
            else if (key === "n") void handleMove("NC");
            else if (key === "f2" && selectedFile)
                setRenamingFile(selectedFile);
            else if (key === "arrowleft" && prevFile) setSelectedFile(prevFile);
            else if (key === "arrowright" && nextFile)
                setSelectedFile(nextFile);
            else return;
            e.preventDefault();
        };
        document.addEventListener("keydown", handler);
        return () => document.removeEventListener("keydown", handler);
    });

    // Valor visible del input: muestra el label de la sugerencia activa sin
    // modificar `query` (la búsqueda real), igual que el autocompletado de Google
    const visibleInputValue =
        highlightedIndex >= 0 && deferredSuggestions[highlightedIndex]
            ? (
                  deferredSuggestions[highlightedIndex].split(/[\\/]/).pop() ??
                  ""
              ).replace(/\.pdf$/i, "")
            : query;

    const renderEmpty = () => {
        if (!folders.length)
            return (
                <EmptyState
                    icon={FolderSearchIcon}
                    title="Elegí tus carpetas para empezar"
                    description="Se indexan completas, con sus subcarpetas, y quedan guardadas para la próxima vez."
                >
                    <Button onClick={() => setSettingsOpen(true)}>
                        <HugeiconsIcon icon={FolderOpenIcon} />
                        Elegir carpetas
                    </Button>
                </EmptyState>
            );
        if (!indexStats && !indexing)
            return (
                <EmptyState
                    icon={FolderSearchIcon}
                    title="No se pudieron leer las carpetas"
                    description={
                        <span className="break-all">
                            Revisá que estén disponibles: {folders.join(", ")}
                        </span>
                    }
                >
                    <Button onClick={() => handleReindex()}>
                        <HugeiconsIcon icon={ArrowReloadHorizontalIcon} />
                        Reintentar
                    </Button>
                </EmptyState>
            );
        return (
            <EmptyState
                icon={FileSearchIcon}
                title={
                    results.length > 1
                        ? "Elegí un resultado de la lista"
                        : "Buscá un archivo para visualizarlo"
                }
                description={
                    results.length > 1
                        ? "O presioná → para abrir el primer PDF."
                        : indexStats
                          ? `${indexStats.total_files.toLocaleString()} archivos listos en «${folderName}». Escribí parte del nombre o el número.`
                          : "Ya podés buscar: los archivos van apareciendo mientras se indexan."
                }
            >
                <ul className="flex flex-wrap justify-center gap-x-5 gap-y-2 text-xs text-foreground/65">
                    <li className="flex items-center gap-1.5">
                        <Kbd>Ctrl</Kbd>
                        <Kbd>F</Kbd> Buscar
                    </li>
                    <li className="flex items-center gap-1.5">
                        <Kbd>←</Kbd>
                        <Kbd>→</Kbd> Cambiar de PDF
                    </li>
                    <li className="flex items-center gap-1.5">
                        <Kbd>M</Kbd> Mover a MT
                    </li>
                    <li className="flex items-center gap-1.5">
                        <Kbd>N</Kbd> Mover a NC
                    </li>
                    <li className="flex items-center gap-1.5">
                        <Kbd>F2</Kbd> Renombrar
                    </li>
                </ul>
            </EmptyState>
        );
    };

    return (
        <div className="flex flex-col h-screen bg-background text-foreground">
            {/* offset: que los avisos no tapen los botones de ventana */}
            <Toaster richColors position="top-right" offset={{ top: 68 }} />

            {/* ── Top bar (también es la barra de título de la ventana) ── */}
            <header
                data-tauri-drag-region="deep"
                className="flex items-center gap-3 h-14 pl-4 border-b border-border shrink-0 select-none"
            >
                <img
                    src="/icon.svg"
                    alt="Organizador OAC"
                    draggable={false}
                    className="size-8 shrink-0"
                />
                <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setSettingsOpen(true)}
                    className="shrink-0"
                >
                    <HugeiconsIcon icon={CogIcon} />
                    Configurar
                </Button>

                <form
                    className="flex items-center gap-2 flex-1 min-w-0 max-w-2xl"
                    onSubmit={handleSearch}
                >
                    <div
                        ref={searchWrapperRef}
                        data-tauri-drag-region="false"
                        className="relative flex-1 min-w-0"
                    >
                        <Input
                            id="search-input"
                            ref={searchInputRef}
                            className="w-full h-9"
                            placeholder="Nombre o número (ej: 1248871)"
                            value={visibleInputValue}
                            onChange={(e) => {
                                setQuery(e.target.value);
                                setHighlightedIndex(-1);
                            }}
                            onFocus={() =>
                                suggestions.length > 0 &&
                                setShowSuggestions(true)
                            }
                            onKeyDown={(e) => {
                                const maxIdx =
                                    Math.min(deferredSuggestions.length, 12) -
                                    1;
                                if (e.key === "Escape") {
                                    setShowSuggestions(false);
                                    setHighlightedIndex(-1);
                                } else if (
                                    e.key === "Tab" &&
                                    showSuggestions &&
                                    deferredSuggestions.length > 0
                                ) {
                                    // Tab/Shift+Tab cicla sugerencias sin perder el foco
                                    e.preventDefault();
                                    if (e.shiftKey) {
                                        setHighlightedIndex((i) =>
                                            i <= 0 ? maxIdx : i - 1,
                                        );
                                    } else {
                                        setHighlightedIndex((i) =>
                                            i >= maxIdx ? 0 : i + 1,
                                        );
                                    }
                                } else if (e.key === "ArrowDown") {
                                    e.preventDefault();
                                    setHighlightedIndex((i) =>
                                        Math.min(i + 1, maxIdx),
                                    );
                                    setShowSuggestions(true);
                                } else if (e.key === "ArrowUp") {
                                    e.preventDefault();
                                    setHighlightedIndex((i) =>
                                        Math.max(i - 1, -1),
                                    );
                                } else if (
                                    e.key === "Enter" &&
                                    highlightedIndex >= 0 &&
                                    showSuggestions
                                ) {
                                    e.preventDefault();
                                    handleSuggestionClick(
                                        deferredSuggestions[highlightedIndex],
                                    );
                                    setHighlightedIndex(-1);
                                }
                            }}
                            disabled={!canSearch || searching}
                            role="combobox"
                            aria-label="Nombre o número de archivo"
                            aria-expanded={
                                showSuggestions &&
                                deferredSuggestions.length > 0
                            }
                            aria-controls="search-suggestions"
                            aria-autocomplete="list"
                            aria-haspopup="listbox"
                            aria-activedescendant={
                                highlightedIndex >= 0
                                    ? `suggestion-${highlightedIndex}`
                                    : undefined
                            }
                        />
                        {showSuggestions && deferredSuggestions.length > 0 && (
                            <div
                                ref={suggestionsListRef}
                                id="search-suggestions"
                                role="listbox"
                                aria-label="Sugerencias de archivos"
                                className="absolute top-full left-0 right-0 z-50 mt-1 max-h-64 overflow-auto rounded-md border border-border bg-popover shadow-md"
                            >
                                {deferredSuggestions
                                    .slice(0, 12)
                                    .map((path, i) => {
                                        const filename =
                                            path.split(/[\\/]/).pop() ?? path;
                                        const parent =
                                            path
                                                .split(/[\\/]/)
                                                .slice(-2, -1)[0] ?? "";
                                        return (
                                            <button
                                                key={path}
                                                id={`suggestion-${i}`}
                                                role="option"
                                                aria-selected={
                                                    highlightedIndex === i
                                                }
                                                tabIndex={-1}
                                                type="button"
                                                className={`w-full text-left px-3 py-2 text-sm transition-colors flex items-baseline gap-2 ${
                                                    highlightedIndex === i
                                                        ? "bg-accent text-accent-foreground"
                                                        : "hover:bg-accent"
                                                }`}
                                                onMouseDown={(e) => {
                                                    e.preventDefault();
                                                    handleSuggestionClick(path);
                                                }}
                                            >
                                                <span className="font-medium truncate">
                                                    {filename}
                                                </span>
                                                {parent && (
                                                    <span className="text-muted-foreground text-xs shrink-0">
                                                        — {parent}
                                                    </span>
                                                )}
                                            </button>
                                        );
                                    })}
                                {deferredSuggestions.length > 12 && (
                                    <div className="px-3 py-2 text-xs text-muted-foreground border-t border-border">
                                        +{deferredSuggestions.length - 12} más —
                                        refina la búsqueda
                                    </div>
                                )}
                            </div>
                        )}
                    </div>
                    <Button
                        type="submit"
                        size="sm"
                        className="h-9 shrink-0"
                        disabled={!canSearch || searching}
                    >
                        {searching ? (
                            <>
                                <HugeiconsIcon
                                    icon={Loading03Icon}
                                    className="animate-spin"
                                />
                                Buscando…
                            </>
                        ) : (
                            <>
                                <HugeiconsIcon icon={Search01Icon} />
                                Buscar
                            </>
                        )}
                    </Button>
                </form>

                <div className="flex items-center gap-2 shrink-0 min-w-0 ml-auto">
                    {folderName && (
                        <>
                            <Badge
                                variant="secondary"
                                className="text-xs max-w-32 lg:max-w-50 truncate"
                                title={folders.join("\n")}
                            >
                                <HugeiconsIcon icon={Folder02Icon} />
                                {folderName}
                            </Badge>
                            {indexStats && indexStats.total_files > 0 && (
                                <Badge
                                    variant="outline"
                                    className="text-xs hidden lg:inline-flex"
                                >
                                    {indexStats.total_files.toLocaleString()}{" "}
                                    archivos
                                </Badge>
                            )}
                            <Button
                                variant="ghost"
                                size="sm"
                                className="h-7 px-2 text-xs"
                                title="Actualizar índice ahora"
                                aria-label="Actualizar índice ahora"
                                onClick={() => handleReindex()}
                                disabled={indexing}
                            >
                                <HugeiconsIcon
                                    icon={ArrowReloadHorizontalIcon}
                                    className={indexing ? "animate-spin" : undefined}
                                />
                            </Button>
                        </>
                    )}
                    {!folderName && (
                        <span className="text-xs text-muted-foreground">
                            Sin carpetas configuradas
                        </span>
                    )}
                </div>

                <WindowControls />
            </header>

            <UpdateBanner />

            {/* ── Action bar ── */}
            <div className="flex items-center gap-3 px-4 py-2 border-b border-border shrink-0">
                <span className="text-sm font-medium text-muted-foreground shrink-0">
                    Mover a:
                </span>
                <Button
                    size="sm"
                    className="h-8"
                    disabled={!isPdf || moving}
                    title="Mover a MT (M)"
                    aria-keyshortcuts="M"
                    onClick={() => handleMove("MT")}
                >
                    <HugeiconsIcon icon={FolderAddIcon} />
                    MT <Kbd>M</Kbd>
                </Button>
                <Button
                    size="sm"
                    className="h-8"
                    disabled={!isPdf || moving}
                    title="Mover a NC (N)"
                    aria-keyshortcuts="N"
                    onClick={() => handleMove("NC")}
                >
                    <HugeiconsIcon icon={FolderAddIcon} />
                    NC <Kbd>N</Kbd>
                </Button>
                {selectedFile && renamingFile === selectedFile && (
                    <RenameField
                        fileName={selectedFile.split(/[\\/]/).pop() ?? ""}
                        busy={moving}
                        onSubmit={handleRename}
                        onCancel={() => setRenamingFile(null)}
                    />
                )}
                {selectedFile && renamingFile !== selectedFile && (
                    <>
                        <Separator orientation="vertical" className="h-5" />
                        <span
                            className="text-xs text-muted-foreground truncate max-w-125 flex items-center gap-1"
                            title={selectedFile}
                        >
                            <HugeiconsIcon icon={File01Icon} size={16} />
                            {selectedFile.split(/[\\/]/).pop()}
                        </span>
                        <span
                            className="text-xs text-muted-foreground hidden lg:block truncate max-w-75"
                            title={selectedFile}
                        >
                            — {selectedFile}
                        </span>
                        <Button
                            variant="ghost"
                            size="sm"
                            className="h-8 px-2 shrink-0"
                            title="Renombrar (F2)"
                            aria-keyshortcuts="F2"
                            onClick={() => setRenamingFile(selectedFile)}
                        >
                            <HugeiconsIcon icon={PencilEdit02Icon} />
                            Renombrar
                        </Button>
                        <Button
                            variant="ghost"
                            size="sm"
                            className="h-8 px-2 shrink-0"
                            title="Mostrar en carpeta"
                            aria-label="Mostrar archivo en el explorador de archivos"
                            onClick={() => revealItemInDir(selectedFile)}
                        >
                            <HugeiconsIcon icon={FolderOpenIcon} />
                            Mostrar
                        </Button>
                    </>
                )}
                {folders.length > 0 && (indexing || indexStatus) && (
                    <span className={`ml-auto shrink-0 text-xs text-muted-foreground ${selectedFile ? "hidden lg:inline" : ""}`}>
                        {indexing
                            ? `Indexando… ${indexProgress.toLocaleString()} archivos`
                            : indexStatus}
                    </span>
                )}
            </div>

            {settingsOpen && (
                <SettingsDialog
                    settings={settings}
                    failed={failedFolders}
                    onSave={handleSaveSettings}
                    onClose={() => setSettingsOpen(false)}
                />
            )}

            {/* ── Main content ── */}
            <div className="flex flex-1 min-h-0 gap-0">
                {/* Results sidebar (only shown when multiple results) */}
                {results.length > 1 && (
                    <div className="w-72 shrink-0 border-r border-border flex flex-col">
                        <div className="px-3 py-2 text-xs font-medium text-muted-foreground border-b border-border">
                            {results.length} resultados
                        </div>
                        <ScrollArea className="flex-1">
                            <div className="p-1">
                                {results.map((r) => (
                                    <button
                                        key={r}
                                        onClick={() => {
                                            setSelectedFile(r);
                                        }}
                                        className={`w-full text-left rounded px-2 py-2 text-xs hover:bg-accent transition-colors break-all ${
                                            selectedFile === r
                                                ? "bg-accent text-accent-foreground"
                                                : "text-muted-foreground"
                                        }`}
                                    >
                                        {r}
                                    </button>
                                ))}
                            </div>
                        </ScrollArea>
                    </div>
                )}

                {/* PDF viewer */}
                <div className="flex-1 min-w-0 p-4">
                    {!selectedFile ? (
                        renderEmpty()
                    ) : !isPdf ? (
                        <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
                            Vista previa solo para PDF. Usá «Mostrar» para
                            ubicar el archivo.
                        </div>
                    ) : (
                        <PDFViewer
                            key={viewId}
                            filePath={selectedFile}
                            onPrev={
                                prevFile
                                    ? () => setSelectedFile(prevFile)
                                    : undefined
                            }
                            onNext={
                                nextFile
                                    ? () => setSelectedFile(nextFile)
                                    : undefined
                            }
                            position={
                                navIndex >= 0
                                    ? `PDF ${navIndex + 1} de ${navFiles.length}`
                                    : undefined
                            }
                            onError={(msg) =>
                                toast.error(`Error al cargar PDF: ${msg}`)
                            }
                        />
                    )}
                </div>
            </div>
        </div>
    );
}
