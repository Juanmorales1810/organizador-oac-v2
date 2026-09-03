import {
    useCallback,
    useDeferredValue,
    useEffect,
    useRef,
    useState,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { Button } from "@/components/ui/button";
import { HugeiconsIcon } from "@hugeicons/react";
import {
    ArrowLeft01Icon,
    ArrowLeftDoubleIcon,
    ArrowRight01Icon,
    ArrowRightDoubleIcon,
    Loading03Icon,
    MinusSignIcon,
    PlusSignIcon,
} from "@hugeicons/core-free-icons";

interface PdfInfo {
    page_count: number;
}

interface PDFViewerProps {
    filePath: string | null;
    onLoad?: (pageCount: number) => void;
    onError?: (msg: string) => void;
}

export default function PDFViewer({
    filePath,
    onLoad,
    onError,
}: PDFViewerProps) {
    const containerRef = useRef<HTMLDivElement>(null);
    // Version counter to discard stale render responses
    const renderVersionRef = useRef(0);
    // Cache: clave "filePath:pageIndex:zoom" → imagen base64 ya renderizada
    const pageCacheRef = useRef<Map<string, string>>(new Map());

    const [pdfInfo, setPdfInfo] = useState<PdfInfo | null>(null);
    const [currentPage, setCurrentPage] = useState(1);
    const [totalPages, setTotalPages] = useState(0);
    const [zoom, setZoom] = useState(1);
    // deferredZoom no cambia hasta que el usuario deja de hacer zoom,
    // evitando un re-render del PDF en cada paso intermedio
    const deferredZoom = useDeferredValue(zoom);
    const [pageImage, setPageImage] = useState<string | null>(null);
    const [loading, setLoading] = useState(false);

    // Load PDF info (page count) whenever the selected file changes
    useEffect(() => {
        if (!filePath) {
            setPdfInfo(null);
            setTotalPages(0);
            setCurrentPage(1);
            setPageImage(null);
            return;
        }

        renderVersionRef.current += 1;
        setPageImage(null);
        setLoading(true);
        pageCacheRef.current.clear();

        invoke<PdfInfo>("get_pdf_page_count", { path: filePath })
            .then((info) => {
                setPdfInfo(info);
                setTotalPages(info.page_count);
                setCurrentPage(1);
                setZoom(1);
                onLoad?.(info.page_count);
            })
            .catch((err) => onError?.(String(err)))
            .finally(() => setLoading(false));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [filePath]);

    // Re-render whenever the file, page or zoom changes
    const renderPage = useCallback(() => {
        if (!filePath || !pdfInfo) return;

        const cacheKey = `${filePath}:${currentPage - 1}:${deferredZoom}`;
        const cached = pageCacheRef.current.get(cacheKey);
        if (cached) {
            setPageImage(cached);
            return;
        }

        const version = ++renderVersionRef.current;
        setLoading(true);

        invoke<string>("render_pdf_page", {
            path: filePath,
            pageIndex: currentPage - 1,
            scale: deferredZoom,
        })
            .then((b64) => {
                if (version !== renderVersionRef.current) return; // stale
                pageCacheRef.current.set(cacheKey, b64);
                setPageImage(b64);
            })
            .catch((err) => {
                if (version !== renderVersionRef.current) return;
                onError?.(String(err));
            })
            .finally(() => {
                if (version === renderVersionRef.current) setLoading(false);
            });
    }, [filePath, pdfInfo, currentPage, deferredZoom, onError]);

    useEffect(() => {
        renderPage();
    }, [renderPage]);

    const goTo = (page: number) =>
        setCurrentPage(Math.max(1, Math.min(page, totalPages)));

    const zoomIn = () => setZoom((z) => Math.min(+(z + 0.25).toFixed(2), 5));
    const zoomOut = () =>
        setZoom((z) => Math.max(+(z - 0.25).toFixed(2), 0.25));
    const zoomReset = () => setZoom(1.5);

    // Ctrl+scroll = zoom, plain scroll = pan
    const handleWheel = (e: React.WheelEvent) => {
        if (e.ctrlKey) {
            e.preventDefault();
            e.deltaY < 0 ? zoomIn() : zoomOut();
        }
    };

    // Drag to pan
    const dragStart = useRef<{ x: number; y: number } | null>(null);
    const handleMouseDown = (e: React.MouseEvent) => {
        dragStart.current = { x: e.clientX, y: e.clientY };
    };
    const handleMouseMove = (e: React.MouseEvent) => {
        if (!dragStart.current || !containerRef.current) return;
        containerRef.current.scrollLeft -= e.clientX - dragStart.current.x;
        containerRef.current.scrollTop -= e.clientY - dragStart.current.y;
        dragStart.current = { x: e.clientX, y: e.clientY };
    };
    const stopDrag = () => {
        dragStart.current = null;
    };

    return (
        <div className="flex flex-col h-full gap-2">
            {/* ── Controls ── */}
            <div className="flex items-center gap-2 flex-wrap shrink-0">
                {/* Page navigation */}
                <div className="flex items-center gap-1">
                    <Button
                        variant="outline"
                        size="icon"
                        className="h-8 w-8"
                        onClick={() => goTo(1)}
                        disabled={!pdfInfo || currentPage === 1}
                    >
                        <HugeiconsIcon icon={ArrowLeftDoubleIcon} />
                    </Button>
                    <Button
                        variant="outline"
                        size="icon"
                        onClick={() => goTo(currentPage - 1)}
                        disabled={!pdfInfo || currentPage <= 1}
                    >
                        <HugeiconsIcon icon={ArrowLeft01Icon} stroke="2" />
                    </Button>
                    <span className="text-sm text-muted-foreground w-28 text-center">
                        {totalPages > 0
                            ? `Página ${currentPage} de ${totalPages}`
                            : "—"}
                    </span>
                    <Button
                        variant="outline"
                        size="icon"
                        className="h-8 w-8"
                        onClick={() => goTo(currentPage + 1)}
                        disabled={!pdfInfo || currentPage >= totalPages}
                    >
                        <HugeiconsIcon icon={ArrowRight01Icon} />
                    </Button>
                    <Button
                        variant="outline"
                        size="icon"
                        className="h-8 w-8"
                        onClick={() => goTo(totalPages)}
                        disabled={!pdfInfo || currentPage === totalPages}
                    >
                        <HugeiconsIcon icon={ArrowRightDoubleIcon} />
                    </Button>
                </div>

                {/* Zoom controls */}
                <div className="flex items-center gap-1 ml-4">
                    <Button
                        variant="outline"
                        size="sm"
                        className="h-8 px-2"
                        onClick={zoomOut}
                        disabled={!pdfInfo}
                    >
                        <HugeiconsIcon icon={MinusSignIcon} />
                    </Button>
                    <Button
                        className="text-sm text-muted-foreground w-14 text-center hover:text-foreground transition-colors"
                        onClick={zoomReset}
                        disabled={!pdfInfo}
                        title="Restablecer zoom"
                    >
                        {Math.round(zoom * 100)}%
                    </Button>
                    <Button
                        variant="outline"
                        size="sm"
                        className="h-8 px-2"
                        onClick={zoomIn}
                        disabled={!pdfInfo}
                    >
                        <HugeiconsIcon icon={PlusSignIcon} />
                    </Button>
                </div>

                {/* Loading indicator */}
                {loading && (
                    <span className="text-xs text-muted-foreground animate-pulse ml-2 flex items-center gap-1">
                        <HugeiconsIcon
                            icon={Loading03Icon}
                            className="animate-spin"
                        />
                        Renderizando…
                    </span>
                )}
            </div>

            {/* ── Image area ── */}
            <div
                ref={containerRef}
                className="flex-1 overflow-auto rounded-md bg-neutral-900 cursor-grab active:cursor-grabbing select-none"
                onWheel={handleWheel}
                onMouseDown={handleMouseDown}
                onMouseMove={handleMouseMove}
                onMouseUp={stopDrag}
                onMouseLeave={stopDrag}
            >
                {!loading && !pdfInfo && (
                    <div className="flex items-center justify-center h-full text-muted-foreground text-sm">
                        Busca un archivo para visualizarlo
                    </div>
                )}

                {loading && !pageImage && (
                    <div className="flex items-center justify-center h-full text-muted-foreground text-sm">
                        Cargando PDF…
                    </div>
                )}

                {pageImage && (
                    <div className="flex justify-center p-4">
                        <img
                            src={`data:image/png;base64,${pageImage}`}
                            alt={`Página ${currentPage}`}
                            className="shadow-lg max-w-none"
                            draggable={false}
                            style={{
                                opacity: loading ? 0.6 : 1,
                                transition: "opacity 0.15s",
                            }}
                        />
                    </div>
                )}
            </div>
        </div>
    );
}
