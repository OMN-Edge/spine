/**
 * Covers the screen while something that takes a while is being done and nothing else should be touched (an erase, an export, signing out): a spinner, what is
 * happening, and, in `note`, how long it can take or what to keep doing. Under a dialog (z-50), so a question the work asks, such as the password, is always seen.
 * Whoever shows it takes it away when the work ends, and says there what went wrong if it did.
 */
export default function Working({ text, note }: { text: string; note?: string }) {
  return (
    <div role="status" aria-live="polite" className="fixed inset-0 z-40 flex flex-col items-center justify-center gap-3 bg-white/85 px-4 text-center">
      <span aria-hidden="true" className="inline-block h-8 w-8 animate-spin rounded-full border-4 border-brand-500 border-t-transparent motion-reduce:animate-none" />
      <p className="text-sm text-gray-700">{text}</p>
      {note && <p className="max-w-sm text-xs text-gray-500">{note}</p>}
    </div>
  );
}
