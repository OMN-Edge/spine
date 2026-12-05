import { useEffect, useState } from 'react';
import { api, ApiError, type ShareLink } from '../api';
import { useI18n } from '../i18n';
import { canShare, copyLink, shareLink } from '../share-link';
import { makeShareSheet, sheetLanguage } from '../share-sheet';
import { paperFonts } from '../pdf-style';
import { pdfName } from '../page-pdf';

export type LinkAddress = { url: string; by: string | null; note: string | null } | 'not_kept' | null;

/**
 * What is done with a link, for as long as it lives: hand it to the phone's own sharing (where there is one), copy its address, and print
 * it on a paper with a code. The address is asked of the device when the row is drawn (`GET /api/share-links/:id/address`): the key is
 * kept with the records, so it is the address shown when the link was made, on any of the owner's devices.
 */
export default function ShareLinkActions({ link, className = '' }: { link: ShareLink; className?: string }) {
  const { lang } = useI18n();
  const [address, setAddress] = useState<LinkAddress>(null);
  const [copied, setCopied] = useState(false);
  const [shown, setShown] = useState(false);
  const [paperFailed, setPaperFailed] = useState(false);

  useEffect(() => {
    let live = true;
    api.share.address(link.id)
      .then(a => { if (live) setAddress(a); })
      .catch(err => { if (live && err instanceof ApiError && err.code === 'not_kept') setAddress('not_kept'); });
    return () => { live = false; };
  }, [link]); // a change to the link can give it a new address
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  if (address === null) return null;
  const copy = async (url: string) => { if (await copyLink(url)) setCopied(true); else setShown(true); };
  const paper = async (a: Exclude<LinkAddress, null | 'not_kept'>) => {
    setPaperFailed(false);
    try {
      // What it opens, as the paper says it: how many documents, and from which years (T-69).
      const shared = (await api.share.detail(link.id).catch(() => null))?.documents ?? null;
      const years = (shared ?? []).map(d => d.doc_date?.slice(0, 4)).filter((y): y is string => !!y).sort();
      const opens = shared ? { documents: shared.length, years: years.length ? (years[0] === years.at(-1) ? years[0]! : `${years[0]}–${years.at(-1)}`) : null } : null;
      const pdf = await makeShareSheet({ url: a.url, language: sheetLanguage(link.language, lang), expiresAt: link.expires_at, by: a.by, note: a.note, needsApproval: link.require_approval, opens }, await paperFonts());
      const href = URL.createObjectURL(new Blob([pdf as BlobPart], { type: 'application/pdf' }));
      const anchor = Object.assign(document.createElement('a'), { href, download: pdfName(`spine link ${link.label ?? ''}`) });
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(href), 60_000);
    } catch { setPaperFailed(true); }
  };
  return (
    <LinkActionsView
      address={address} canSend={canShare()} copied={copied} shown={shown} paperFailed={paperFailed} className={className}
      onSend={a => void shareLink({ url: a.url, title: link.label ?? 'Spine' })} onCopy={a => void copy(a.url)} onPaper={a => void paper(a)}
    />
  );
}

type Address = Exclude<LinkAddress, null | 'not_kept'>;

/** The actions as drawn, for a test: "Send" first where the device can share, else "Copy the address". */
export function LinkActionsView({ address, canSend, copied, shown, paperFailed, className = '', onSend, onCopy, onPaper }: {
  address: Exclude<LinkAddress, null>; canSend: boolean; copied: boolean; shown: boolean; paperFailed: boolean; className?: string;
  onSend: (a: Address) => void; onCopy: (a: Address) => void; onPaper: (a: Address) => void;
}) {
  const { t } = useI18n();
  if (address === 'not_kept') return <p className={`text-xs text-gray-500 ${className}`}>{t('This link’s address was shown once and was not kept. Make a new one.')}</p>;
  const filled = 'rounded bg-brand-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-700';
  const quiet = 'text-sm text-brand-600 hover:underline';
  return (
    <div className={className}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {canSend && <button type="button" onClick={() => onSend(address)} className={filled}>{t('Send')}</button>}
        <button type="button" onClick={() => onCopy(address)} className={canSend ? quiet : filled}>{copied ? t('Copied') : t('Copy the address')}</button>
        <button type="button" onClick={() => onPaper(address)} className={quiet}>{t('Paper with a code')}</button>
      </div>
      {shown && <p className="mt-2 break-all select-all text-xs text-gray-600">{address.url}</p>}
      {paperFailed && <p role="alert" className="mt-2 text-xs text-red-600">{t('The paper could not be made.')}</p>}
    </div>
  );
}
