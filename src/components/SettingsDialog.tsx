import { useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { HugeiconsIcon } from "@hugeicons/react";
import {
    Cancel01Icon,
    Delete02Icon,
    Folder02Icon,
    FolderAddIcon,
} from "@hugeicons/core-free-icons";

const INTERVALS = [1, 5, 15, 30, 60];

export interface Settings {
    folders: string[];
    /** 0 = solo manual */
    intervalMinutes: number;
    /** "HH:MM"; vacío = sin horario programado */
    dailyTime: string;
}

interface SettingsDialogProps {
    settings: Settings;
    /** Carpetas que no se pudieron leer en el último indexado */
    failed: string[];
    onSave: (settings: Settings) => void;
    onClose: () => void;
}

// Se monta al abrir: los cambios son un borrador hasta "Guardar"
export default function SettingsDialog({
    settings,
    failed,
    onSave,
    onClose,
}: SettingsDialogProps) {
    const dialogRef = useRef<HTMLDialogElement>(null);
    const [folders, setFolders] = useState(settings.folders);
    const [intervalMinutes, setIntervalMinutes] = useState(
        settings.intervalMinutes,
    );
    const [scheduled, setScheduled] = useState(!!settings.dailyTime);
    const [time, setTime] = useState(settings.dailyTime || "08:00");

    useEffect(() => {
        const dialog = dialogRef.current;
        dialog?.showModal();
        return () => dialog?.close();
    }, []);

    const addFolders = async () => {
        try {
            const picked = await open({
                directory: true,
                multiple: true,
                title: "Agregar carpetas al índice",
            });
            if (!picked) return;
            setFolders((current) => {
                const known = new Set(current.map((f) => f.toLowerCase()));
                return [
                    ...current,
                    ...picked.filter((f) => !known.has(f.toLowerCase())),
                ];
            });
        } catch (err) {
            toast.error(`No se pudo abrir el selector: ${String(err)}`);
        }
    };

    return (
        <dialog
            ref={dialogRef}
            aria-labelledby="settings-title"
            className="m-auto w-[min(36rem,calc(100vw-2rem))] rounded-xl border border-border bg-card p-0 text-card-foreground shadow-xl backdrop:bg-black/50"
            onCancel={(e) => {
                e.preventDefault();
                onClose();
            }}
        >
            <form
                onSubmit={(e) => {
                    e.preventDefault();
                    onSave({
                        folders,
                        intervalMinutes,
                        dailyTime: scheduled ? time : "",
                    });
                }}
            >
                <header className="flex items-center justify-between border-b border-border py-3 pr-3 pl-5">
                    <h2
                        id="settings-title"
                        className="font-heading text-lg font-semibold"
                    >
                        Configuración
                    </h2>
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label="Cerrar configuración"
                        onClick={onClose}
                    >
                        <HugeiconsIcon icon={Cancel01Icon} />
                    </Button>
                </header>

                <div className="space-y-6 p-5">
                    <section className="space-y-3">
                        <div className="flex items-center justify-between gap-3">
                            <div>
                                <h3 className="text-sm font-medium">
                                    Carpetas indexadas
                                </h3>
                                <p className="text-xs text-foreground/65">
                                    Se incluyen todas sus subcarpetas.
                                </p>
                            </div>
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={addFolders}
                            >
                                <HugeiconsIcon icon={FolderAddIcon} />
                                Agregar carpetas
                            </Button>
                        </div>
                        {folders.length === 0 ? (
                            <p className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-foreground/65">
                                Todavía no hay carpetas.
                            </p>
                        ) : (
                            <ul className="max-h-56 divide-y divide-border overflow-auto rounded-lg border border-border">
                                {folders.map((folder) => (
                                    <li
                                        key={folder}
                                        className="flex items-center gap-3 py-1.5 pr-1.5 pl-3 text-sm"
                                    >
                                        <HugeiconsIcon
                                            icon={Folder02Icon}
                                            size={18}
                                            className="shrink-0 text-primary"
                                        />
                                        <span className="min-w-0 flex-1 break-all">
                                            {folder}
                                            {failed.includes(folder) && (
                                                <span className="block text-xs text-destructive">
                                                    No se pudo leer
                                                </span>
                                            )}
                                        </span>
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="icon-sm"
                                            title="Quitar del índice"
                                            aria-label={`Quitar ${folder} del índice`}
                                            onClick={() =>
                                                setFolders((current) =>
                                                    current.filter(
                                                        (f) => f !== folder,
                                                    ),
                                                )
                                            }
                                        >
                                            <HugeiconsIcon
                                                icon={Delete02Icon}
                                            />
                                        </Button>
                                    </li>
                                ))}
                            </ul>
                        )}
                        <p className="text-xs text-foreground/65">
                            Quitar una carpeta solo la saca del índice; no borra
                            archivos.
                        </p>
                    </section>

                    <label className="flex items-center justify-between gap-3 text-sm font-medium">
                        Actualizar el índice cada
                        <select
                            className="h-9 rounded-md border border-border bg-background px-2 font-normal"
                            value={intervalMinutes}
                            onChange={(e) =>
                                setIntervalMinutes(Number(e.target.value))
                            }
                        >
                            {INTERVALS.map((m) => (
                                <option key={m} value={m}>
                                    {m === 60 ? "1 hora" : `${m} min`}
                                </option>
                            ))}
                            <option value={0}>Solo manual</option>
                        </select>
                    </label>

                    <div className="space-y-1">
                        <div className="flex items-center justify-between gap-3">
                            <label className="flex h-9 items-center gap-2 text-sm font-medium">
                                <input
                                    type="checkbox"
                                    className="size-4 accent-primary"
                                    checked={scheduled}
                                    onChange={(e) =>
                                        setScheduled(e.target.checked)
                                    }
                                />
                                Indexar todos los días a una hora fija
                            </label>
                            {scheduled && (
                                <input
                                    type="time"
                                    required
                                    aria-label="Hora de indexado diario"
                                    className="h-9 rounded-md border border-border bg-background px-2 text-sm"
                                    value={time}
                                    onChange={(e) => setTime(e.target.value)}
                                />
                            )}
                        </div>
                        <p className="text-xs text-foreground/65">
                            Funciona con la app abierta. Se suma al intervalo;
                            para usar solo el horario, elegí «Solo manual».
                        </p>
                    </div>
                </div>

                <footer className="flex justify-end gap-2 border-t border-border px-5 py-3">
                    <Button type="button" variant="outline" onClick={onClose}>
                        Cancelar
                    </Button>
                    <Button type="submit">Guardar</Button>
                </footer>
            </form>
        </dialog>
    );
}
