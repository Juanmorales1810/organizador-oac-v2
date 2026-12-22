import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { HugeiconsIcon } from "@hugeicons/react";
import {
    Cancel01Icon,
    Copy01Icon,
    MinusSignIcon,
    SquareIcon,
} from "@hugeicons/core-free-icons";

const buttonClass =
    "flex w-12 items-center justify-center outline-none transition-colors hover:bg-foreground/10 focus-visible:bg-foreground/10";

/** Botones de ventana propios: la ventana usa `decorations: false`. */
export default function WindowControls() {
    const [maximized, setMaximized] = useState(false);

    useEffect(() => {
        const win = getCurrentWindow();
        const sync = () => void win.isMaximized().then(setMaximized);
        sync();
        const unlisten = win.onResized(sync);
        return () => void unlisten.then((stop) => stop());
    }, []);

    const maximizeLabel = maximized ? "Restaurar" : "Maximizar";

    return (
        <div className="flex self-stretch shrink-0">
            <button
                type="button"
                className={buttonClass}
                title="Minimizar"
                aria-label="Minimizar"
                onClick={() => getCurrentWindow().minimize()}
            >
                <HugeiconsIcon icon={MinusSignIcon} size={16} />
            </button>
            <button
                type="button"
                className={buttonClass}
                title={maximizeLabel}
                aria-label={maximizeLabel}
                onClick={() => getCurrentWindow().toggleMaximize()}
            >
                <HugeiconsIcon
                    icon={maximized ? Copy01Icon : SquareIcon}
                    size={14}
                />
            </button>
            <button
                type="button"
                className={`${buttonClass} hover:bg-destructive hover:text-white focus-visible:bg-destructive focus-visible:text-white`}
                title="Cerrar"
                aria-label="Cerrar"
                onClick={() => getCurrentWindow().close()}
            >
                <HugeiconsIcon icon={Cancel01Icon} size={16} />
            </button>
        </div>
    );
}
