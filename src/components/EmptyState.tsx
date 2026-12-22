import type { ReactNode } from "react";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";

export function Kbd({ children }: { children: ReactNode }) {
    return (
        <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded border border-current/25 bg-current/5 px-1 font-sans text-xs font-medium">
            {children}
        </kbd>
    );
}

interface EmptyStateProps {
    icon: IconSvgElement;
    spin?: boolean;
    title: string;
    description: ReactNode;
    children?: ReactNode;
}

export default function EmptyState({
    icon,
    spin,
    title,
    description,
    children,
}: EmptyStateProps) {
    return (
        <div className="flex h-full flex-col items-center justify-center gap-5 rounded-xl border-2 border-dashed border-border bg-card p-8 text-center">
            <div className="flex size-20 items-center justify-center rounded-2xl bg-primary/10 text-primary">
                <HugeiconsIcon
                    icon={icon}
                    size={40}
                    className={spin ? "animate-spin" : undefined}
                />
            </div>
            <div className="max-w-md space-y-1">
                <h2 className="font-heading text-lg font-semibold">{title}</h2>
                <p className="text-sm text-foreground/65">{description}</p>
            </div>
            {children}
        </div>
    );
}
