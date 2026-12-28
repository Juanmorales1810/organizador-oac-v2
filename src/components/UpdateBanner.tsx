import { useEffect, useRef, useState } from "react";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { HugeiconsIcon } from "@hugeicons/react";
import { Download04Icon } from "@hugeicons/core-free-icons";

const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;

/** Avisa si hay una versión nueva en GitHub Releases y la instala. */
export default function UpdateBanner() {
    const [update, setUpdate] = useState<Update | null>(null);
    const [dismissed, setDismissed] = useState("");
    // null = sin descargar; si se desconoce el tamaño queda en 0
    const [percent, setPercent] = useState<number | null>(null);
    const installingRef = useRef(false);

    useEffect(() => {
        const run = () => {
            // No reemplazar la actualización que se está descargando
            if (installingRef.current) return;
            check({ timeout: 30_000 })
                .then((found) => !installingRef.current && setUpdate(found))
                // Sin internet o sin releases: no molestar, se reintenta después
                .catch((err) => console.warn("Actualización:", err));
        };
        run();
        const id = setInterval(run, CHECK_EVERY_MS);
        return () => clearInterval(id);
    }, []);

    if (!update || dismissed === update.version) return null;

    const install = async () => {
        installingRef.current = true;
        setPercent(0);
        let total = 0;
        let received = 0;
        try {
            // En Windows cierra la app, instala y la vuelve a abrir
            await update.downloadAndInstall((event) => {
                if (event.event === "Started")
                    total = event.data.contentLength ?? 0;
                else if (event.event === "Progress") {
                    received += event.data.chunkLength;
                    if (total) setPercent(Math.round((received / total) * 100));
                }
            });
        } catch (err) {
            toast.error(`No se pudo actualizar: ${String(err)}`);
        } finally {
            installingRef.current = false;
            setPercent(null);
        }
    };

    return (
        <div
            role="status"
            className="flex shrink-0 items-center gap-3 bg-primary px-4 py-2 text-sm text-primary-foreground"
        >
            <HugeiconsIcon
                icon={Download04Icon}
                size={18}
                className="shrink-0"
            />
            <span className="min-w-0 flex-1">
                <strong className="font-medium">
                    Versión {update.version} disponible.
                </strong>{" "}
                {percent === null
                    ? `Tenés la ${update.currentVersion}. La app se reinicia al terminar.`
                    : `Descargando… ${percent}%`}
            </span>
            {percent === null && (
                <>
                    <Button
                        size="sm"
                        className="bg-white text-primary hover:bg-white/85"
                        onClick={install}
                    >
                        Actualizar
                    </Button>
                    <Button
                        size="sm"
                        variant="ghost"
                        className="hover:bg-white/15 hover:text-white"
                        onClick={() => setDismissed(update.version)}
                    >
                        Después
                    </Button>
                </>
            )}
        </div>
    );
}
