import { useEffect, useDeferredValue, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { Toaster } from "@/components/ui/sonner";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { ScrollArea } from "@/components/ui/scroll-area";
import PDFViewer from "@/components/PDFViewer";
import { HugeiconsIcon } from "@hugeicons/react";
import {
    ArrowReloadHorizontalIcon,
    CogIcon,
    File01Icon,
    Folder02Icon,
    FolderAddIcon,
    FolderOpenIcon,
    Loading03Icon,
    Search01Icon,
} from "@hugeicons/core-free-icons";

interface IndexStats {
    total_files: number;
    root_dir: string;
}

export default function App() {
    const [indexStats, setIndexStats] = useState<IndexStats | null>(null);
    const [indexing, setIndexing] = useState(false);
    const [query, setQuery] = useState("");
    const [results, setResults] = useState<string[]>([]);
    const [selectedFile, setSelectedFile] = useState<string | null>(null);
    const [searching, setSearching] = useState(false);
    const [moving, setMoving] = useState(false);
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

    // Debounce: search as the user types and populate the suggestion dropdown
    useEffect(() => {
        const q = query.trim();
        if (debounceRef.current) clearTimeout(debounceRef.current);
        if (!q || !indexStats) {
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
    }, [query, indexStats]);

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
        document.addEventListener("mousedown", handler);
        return () => document.removeEventListener("mousedown", handler);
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

    // Restore last indexed dir on startup
    useEffect(() => {
        invoke<string | null>("get_indexed_dir").then((dir) => {
            if (dir) setIndexStats({ total_files: 0, root_dir: dir });
        });
    }, []);

    const handleConfigure = async () => {
        const folder = await open({
            directory: true,
            multiple: false,
            title: "Seleccionar carpeta de búsqueda",
        });
        if (!folder) return;
        setIndexing(true);
        setIndexStats(null);
        setResults([]);
        setSelectedFile(null);
        try {
            const stats = await invoke<IndexStats>("index_directory", {
                path: folder,
            });
            setIndexStats(stats);
            toast.success(
                `Indexación completa: ${stats.total_files.toLocaleString()} PDFs encontrados`,
            );
        } catch (err) {
            toast.error(`Error al indexar: ${String(err)}`);
        } finally {
            setIndexing(false);
        }
    };

    const handleReindex = async () => {
        if (!indexStats?.root_dir) return;
        setIndexing(true);
        try {
            const stats = await invoke<IndexStats>("index_directory", {
                path: indexStats.root_dir,
            });
            setIndexStats(stats);
            toast.success(
                `Re-indexado: ${stats.total_files.toLocaleString()} PDFs`,
            );
        } catch (err) {
            toast.error(`Error al re-indexar: ${String(err)}`);
        } finally {
            setIndexing(false);
        }
    };

    const handleSuggestionClick = (path: string) => {
        suppressNextSuggestionsRef.current = true;
        const filename = (path.split(/[\\/]/).pop() ?? path).replace(
            /\.pdf$/i,
            "",
        );
        setQuery(filename);
        setSelectedFile(path);
        setResults([path]);
        setSuggestions([]);
        setShowSuggestions(false);
    };

    const handleSearch = async (e?: React.FormEvent) => {
        e?.preventDefault();
        suppressNextSuggestionsRef.current = true;
        setShowSuggestions(false);
        const q = query.trim();
        if (!q) {
            toast.warning("Ingresa un número de archivo");
            return;
        }
        if (!indexStats) {
            toast.warning("Configura una carpeta primero");
            return;
        }
        setSearching(true);
        setResults([]);
        setSelectedFile(null);
        try {
            const found = await invoke<string[]>("search_file", {
                filename: q,
            });
            if (found.length === 0) {
                toast.info(`No se encontró "${q}.pdf"`);
            } else if (found.length === 1) {
                setSelectedFile(found[0]);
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

    const handleMove = async (folderType: "MT" | "NC") => {
        if (!selectedFile) return;
        setMoving(true);
        try {
            const dest = await invoke<string>("move_file", {
                source: selectedFile,
                folderType,
            });
            toast.success(`Archivo movido a ${folderType}`);
            setSelectedFile(null);
            setResults([]);
            // Auto-search again so the user sees the updated location
            if (query.trim()) {
                const found = await invoke<string[]>("search_file", {
                    filename: query.trim(),
                });
                setResults(found.length > 1 ? found : []);
                if (found.length === 1) setSelectedFile(found[0]);
            }
            void dest;
        } catch (err) {
            toast.error(String(err));
        } finally {
            setMoving(false);
        }
    };

    const folderName = indexStats
        ? (indexStats.root_dir.split(/[\\/]/).pop() ?? indexStats.root_dir)
        : null;

    // Valor visible del input: muestra el label de la sugerencia activa sin
    // modificar `query` (la búsqueda real), igual que el autocompletado de Google
    const visibleInputValue =
        highlightedIndex >= 0 && deferredSuggestions[highlightedIndex]
            ? (
                  deferredSuggestions[highlightedIndex].split(/[\\/]/).pop() ??
                  ""
              ).replace(/\.pdf$/i, "")
            : query;

    return (
        <div className="dark flex flex-col h-screen bg-background text-foreground">
            <Toaster richColors position="top-right" />

            {/* ── Top bar ── */}
            <div className="flex items-center gap-3 px-4 py-3 border-b border-border shrink-0">
                <Button
                    variant="outline"
                    size="sm"
                    onClick={handleConfigure}
                    disabled={indexing}
                    className="shrink-0"
                >
                    <HugeiconsIcon icon={CogIcon} />
                    Configurar
                </Button>

                <form
                    className="flex items-center gap-2 flex-1 min-w-0"
                    onSubmit={handleSearch}
                >
                    <div
                        ref={searchWrapperRef}
                        className="relative flex-1 min-w-0"
                    >
                        <Input
                            id="search-input"
                            className="w-full h-9"
                            placeholder="Número de archivo (ej: 1248871)"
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
                            disabled={!indexStats || searching}
                            role="combobox"
                            aria-label="Número de archivo"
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
                        disabled={!indexStats || searching}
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

                <div className="flex items-center gap-2 shrink-0 min-w-0">
                    {indexing && (
                        <span className="text-xs text-muted-foreground animate-pulse">
                            Indexando…
                        </span>
                    )}
                    {!indexing && folderName && (
                        <>
                            <Badge
                                variant="secondary"
                                className="text-xs max-w-50 truncate"
                                title={indexStats?.root_dir}
                            >
                                <HugeiconsIcon icon={Folder02Icon} />
                                {folderName}
                            </Badge>
                            {indexStats && indexStats.total_files > 0 && (
                                <Badge variant="outline" className="text-xs">
                                    {indexStats.total_files.toLocaleString()}{" "}
                                    PDFs
                                </Badge>
                            )}
                            <Button
                                variant="ghost"
                                size="sm"
                                className="h-7 px-2 text-xs"
                                onClick={handleReindex}
                                disabled={indexing}
                            >
                                <HugeiconsIcon
                                    icon={ArrowReloadHorizontalIcon}
                                />
                            </Button>
                        </>
                    )}
                    {!indexing && !folderName && (
                        <span className="text-xs text-muted-foreground">
                            Sin carpeta configurada
                        </span>
                    )}
                </div>
            </div>

            {/* ── Action bar ── */}
            <div className="flex items-center gap-3 px-4 py-2 border-b border-border shrink-0">
                <span className="text-sm font-medium text-muted-foreground">
                    Mover a:
                </span>
                <Button
                    size="sm"
                    className="h-8"
                    disabled={!selectedFile || moving}
                    onClick={() => handleMove("MT")}
                >
                    <HugeiconsIcon icon={FolderAddIcon} />
                    MT
                </Button>
                <Button
                    size="sm"
                    className="h-8"
                    disabled={!selectedFile || moving}
                    onClick={() => handleMove("NC")}
                >
                    <HugeiconsIcon icon={FolderAddIcon} />
                    NC
                </Button>
                {selectedFile && (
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
                            className="text-xs text-muted-foreground hidden md:block truncate max-w-75"
                            title={selectedFile}
                        >
                            — {selectedFile}
                        </span>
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
            </div>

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
                    <PDFViewer
                        filePath={selectedFile}
                        onError={(msg) =>
                            toast.error(`Error al cargar PDF: ${msg}`)
                        }
                    />
                </div>
            </div>
        </div>
    );
}
