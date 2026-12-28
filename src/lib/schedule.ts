/** Próxima vez que el reloj marca `time` ("HH:MM"), siempre después de `after`. */
export function nextRun(time: string, after: Date): Date {
    const [hours, minutes] = time.split(":").map(Number);
    const next = new Date(after);
    next.setHours(hours, minutes, 0, 0);
    if (next <= after) next.setDate(next.getDate() + 1);
    return next;
}
