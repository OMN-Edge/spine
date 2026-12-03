/** Covers the screen while something that cannot be undone is being done and nothing else should be touched: a spinner and what is happening. Under a dialog (z-50), so a question the work asks, such as the password, is always seen. */
export default function Working({ text }: { text: string }) {
  return (
    <div role="status" aria-live="polite" className="fixed inset-0 z-40 flex flex-col items-center justify-center gap-3 bg-white/85">
      <span aria-hidden="true" className="inline-block h-8 w-8 animate-spin rounded-full border-4 border-brand-500 border-t-transparent motion-reduce:animate-none" />
      <p className="text-sm text-gray-700">{text}</p>
    </div>
  );
}
