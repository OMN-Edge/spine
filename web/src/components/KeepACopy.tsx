import { isReaderLanguage } from 'spine-core/languages';
import { deviceFetch } from '../core/client';
import { useI18n } from '../i18n';
import { pagesPdf, pdfName } from '../page-pdf';
import { paperFonts } from '../pdf-style';
import { saveBlob, useBusyAction } from '../save-blob';

/**
 * Keeping a copy of a shared document (T-68): where the owner let the reader keep the pages, "Download the PDF", made in this browser from the
 * page images the copy holds; otherwise a line saying whom to ask for the files. A copy outlives the link, so it is the owner's choice.
 */
export default function KeepACopy({ shareId, pages, title, allowed, by }: { shareId: string; pages: string[]; title: string; allowed: boolean; by: string | null }) {
  const { t, lang } = useI18n();
  const save = useBusyAction(async () => {
    const images = await Promise.all(pages.map(async id => new Uint8Array(await (await deviceFetch(`/api/share/${shareId}/pages/${id}/image`)).arrayBuffer())));
    const pdf = await pagesPdf(images, title, { language: isReaderLanguage(lang) ? lang : 'en', fonts: await paperFonts() });
    saveBlob(pdf, pdfName(title), 'application/pdf');
  });
  if (!allowed || pages.length === 0) return <p className="text-xs text-gray-500">{by ? t('To keep a copy, ask {name} for the files.', { name: by }) : t('To keep a copy, ask the person who shared this for the files.')}</p>;
  return (
    <div>
      <button type="button" disabled={save.busy} onClick={save.run} className="rounded border border-gray-300 px-4 py-1.5 text-sm text-gray-800 hover:bg-gray-50 disabled:opacity-50">{save.busy ? t('Making the PDF…') : t('Download the PDF')}</button>
      {save.failed && <p role="alert" className="mt-1 text-xs text-red-600">{t('The PDF could not be made.')}</p>}
    </div>
  );
}
