import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

interface RenameFieldProps {
    /** Nombre completo, con extensión */
    fileName: string;
    busy: boolean;
    /** Recibe el nombre sin extensión */
    onSubmit: (stem: string) => void;
    onCancel: () => void;
}

export default function RenameField({
    fileName,
    busy,
    onSubmit,
    onCancel,
}: RenameFieldProps) {
    const dot = fileName.lastIndexOf(".");
    const extension = dot > 0 ? fileName.slice(dot) : "";
    const [stem, setStem] = useState(dot > 0 ? fileName.slice(0, dot) : fileName);

    return (
        <form
            className="flex min-w-0 max-w-xl flex-1 items-center gap-2"
            onSubmit={(e) => {
                e.preventDefault();
                onSubmit(stem);
            }}
            onKeyDown={(e) => e.key === "Escape" && onCancel()}
        >
            <Input
                className="h-8 min-w-0 flex-1"
                aria-label="Nuevo nombre del archivo"
                value={stem}
                onChange={(e) => setStem(e.target.value)}
                onFocus={(e) => e.target.select()}
                autoFocus
                required
            />
            {extension && (
                <span className="shrink-0 text-sm text-muted-foreground">
                    {extension}
                </span>
            )}
            <Button type="submit" size="sm" disabled={busy || !stem.trim()}>
                Guardar
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
                Cancelar
            </Button>
        </form>
    );
}
