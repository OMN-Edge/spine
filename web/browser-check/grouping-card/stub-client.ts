// Stands in for the device's core in the harness: a page's picture is drawn here (an invented page of text), not read from a vault.
export async function deviceObjectUrl(src: string): Promise<string> {
  const n = Number(/p(\d+)/.exec(src)?.[1] ?? 1);
  const lines = Array.from({ length: 9 }, (_, i) => `<rect x="14" y="${40 + i * 16}" width="${60 + ((n * 31 + i * 17) % 60)}" height="5" fill="#cbd5e1"/>`).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="170"><rect width="120" height="170" fill="white"/><rect x="14" y="14" width="70" height="9" fill="#64748b"/>${lines}</svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}
