import { useEffect, useRef, type ReactNode } from 'react';

/**
 * A dialog over the page, on the browser's own `<dialog>` opened with `showModal()`, as the page preview is: the browser keeps the focus inside it and makes
 * the page behind inert, Escape closes it (unless `closable` is false, while something it started is running), as does a click on the dimmed page around it,
 * and the focus goes back to what had it when it opened. It is named by its heading (`labelledBy`) or, with none, by `label`.
 */
export default function Modal({ onClose, labelledBy, label, closable = true, className = 'w-[calc(100%-2rem)] max-w-md rounded-lg border border-gray-200 bg-white p-5 shadow-lg', children }: {
  onClose: () => void;
  labelledBy?: string;
  label?: string;
  closable?: boolean;
  /** The dialog's own box: its width, ground and padding (centred and no higher than the screen unless it says otherwise). */
  className?: string;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current;
    const before = document.activeElement as HTMLElement | null;
    if (el && !el.open) el.showModal();
    return () => { el?.close(); before?.focus?.(); };
  }, []);
  return (
    <dialog
      // Its role is the element's own; said as well, so what finds a dialog by its role (the app check) finds this one.
      ref={dialog} role="dialog" aria-labelledby={labelledBy} aria-label={label}
      // Escape asks the page to close it, which takes it away; the browser does not close it by itself under the page's feet.
      onCancel={e => { e.preventDefault(); if (closable) onClose(); }}
      // A click on the dimmed page around it, not on its own padding, which is the dialog too.
      onClick={e => {
        const box = dialog.current?.getBoundingClientRect();
        const outside = !!box && (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom);
        if (e.target === dialog.current && outside && closable) onClose();
      }}
      className={`overflow-y-auto backdrop:bg-black/40 ${/\bm-0\b/.test(className) ? '' : 'm-auto max-h-[calc(100vh-2rem)]'} ${className}`}
    >
      {children}
    </dialog>
  );
}
