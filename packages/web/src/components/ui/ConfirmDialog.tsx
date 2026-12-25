"use client";

import { useEffect, useId, useRef, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { Button } from "./Button";

/**
 * Asks before an action, with room for what it will change. Closes on Escape, Cancel or a backdrop click,
 * except while `pending`. `error` is the reason the last attempt failed.
 */
export function ConfirmDialog({
  title,
  confirmLabel,
  pendingLabel,
  pending,
  error,
  onConfirm,
  onCancel,
  children,
}: {
  title: string;
  confirmLabel: string;
  pendingLabel: string;
  pending: boolean;
  error: string | null;
  onConfirm: () => void;
  onCancel: () => void;
  children: ReactNode;
}) {
  const id = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef(() => {});
  cancelRef.current = () => {
    if (!pending) onCancel();
  };

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    panelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") cancelRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
      previous?.focus();
    };
  }, []);

  function keepTabInside(e: ReactKeyboardEvent) {
    if (e.key !== "Tab") return;
    const buttons = [...panelRef.current!.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
    const [first, last] = [buttons[0], buttons[buttons.length - 1]];
    const at = document.activeElement;
    const next = e.shiftKey ? (at === first || at === panelRef.current ? last : null) : at === last ? first : null;
    if (!next && buttons.length > 0) return;
    e.preventDefault();
    next?.focus();
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-bg/70" onClick={() => cancelRef.current()} />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-body`}
        tabIndex={-1}
        onKeyDown={keepTabInside}
        className="relative z-10 flex max-h-[min(80vh,720px)] w-full max-w-[480px] flex-col overflow-hidden rounded-card border border-border bg-panel shadow-lg outline-none"
      >
        <h2 id={`${id}-title`} className="break-words border-b border-border px-5 py-4 text-[15px] font-medium text-fg">
          {title}
        </h2>
        <div id={`${id}-body`} className="flex flex-col gap-3 overflow-y-auto px-5 py-4 text-[13px] leading-5 text-fg/90">
          {children}
        </div>
        <div className="flex flex-col gap-3 border-t border-border px-5 py-4">
          {error ? (
            <p role="alert" className="text-[12px] text-red">
              {error}
            </p>
          ) : null}
          <div className="flex justify-end gap-1.5">
            <Button variant="ghost" disabled={pending} onClick={onCancel}>
              Cancel
            </Button>
            <Button disabled={pending} onClick={onConfirm}>
              {pending ? pendingLabel : confirmLabel}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
