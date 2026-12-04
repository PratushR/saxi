"use client";

import { useEffect, useRef, type ComponentType, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/** A bottom sheet on the phone, a small dialog on the laptop. Back, Esc or a tap outside closes it. */
export function Sheet({ label, onClose, children }: { label: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!ref.current?.open) ref.current?.showModal();
    ref.current?.focus();             // the sheet itself, not its first button (which may be Undo or Delete)
  }, []);
  return (
    <dialog ref={ref} tabIndex={-1} aria-label={label} onClose={onClose} onClick={(e) => e.target === ref.current && ref.current?.close()}
      className="m-0 mt-auto max-h-[85dvh] w-full max-w-none overflow-y-auto rounded-t-3xl border-t outline-none bg-background p-2 pb-[max(1rem,env(safe-area-inset-bottom))] text-foreground backdrop:bg-black/50 sm:m-auto sm:max-w-md sm:rounded-3xl sm:border">
      <div aria-hidden className="mx-auto mt-1 mb-3 h-1 w-10 rounded-full bg-border sm:hidden" />
      {children}
    </dialog>
  );
}

export function SheetTitle({ children, hint }: { children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="px-3 pb-2">
      <h2 className="text-base font-semibold tracking-tight">{children}</h2>
      {hint && <p className="mt-0.5 text-sm text-muted-foreground">{hint}</p>}
    </div>
  );
}

export function MenuRow({ icon: Icon, label, hint, onClick, disabled, current }: {
  icon: ComponentType<{ className?: string }>; label: string; hint?: string; onClick: () => void; disabled?: boolean; current?: boolean;
}) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} aria-current={current || undefined}
      className={cn("flex min-h-12 w-full items-center gap-4 rounded-xl px-3 text-left text-[15px] hover:bg-muted disabled:opacity-50", current && "bg-muted font-medium")}>
      <Icon className="size-5 text-muted-foreground" />
      <span className="flex-1">{label}</span>
      {hint && <span className="text-sm text-muted-foreground">{hint}</span>}
    </button>
  );
}
