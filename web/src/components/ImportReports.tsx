import { useState } from 'react';
import { useI18n, type I18n } from '../i18n';
import type { ImportItem, ImportReport } from '../api/types';

/** The outcomes the person is shown in the list: what was left out, or needs a look. What was restored or added is in the line above it. */
const LISTED: ReadonlyArray<ImportItem['outcome']> = ['failed', 'repeated', 'skipped', 'already', 'set_aside'];
/** What asks the person to look, not only to know: a file that did not come in when it should have, or a document kept once of two. Shown first, and the report says so. */
const needsLook = (i: ImportItem) => i.outcome === 'failed' || i.outcome === 'repeated' || (i.outcome === 'skipped' && i.reason === 'too_many_files');

/**
 * What became of each zip uploaded (`/api/imports`), until the person ticks it as seen: what it was and how many of its files came in, a success as much as
 * one with files left out, and, opened, what was left out or needs a look. A document the zip held twice is said so, to be checked.
 */
export default function ImportReports({ reports, onSeen, openAtFirst = false }: { reports: ImportReport[]; onSeen: (id: string) => Promise<void>; /** The list shown from the start (the tests, which cannot press). */ openAtFirst?: boolean }) {
  if (reports.length === 0) return null;
  return (
    <div className="mt-4 space-y-3">
      {reports.map(r => <Report key={r.id} report={r} onSeen={onSeen} openAtFirst={openAtFirst} />)}
    </div>
  );
}

function Report({ report: r, onSeen, openAtFirst }: { report: ImportReport; onSeen: (id: string) => Promise<void>; openAtFirst: boolean }) {
  const { t, tn } = useI18n();
  const [open, setOpen] = useState(openAtFirst);
  const [ticking, setTicking] = useState(false);
  const name = r.filename ?? 'ZIP';
  const inOrder = LISTED.flatMap(o => r.items.filter(i => i.outcome === o));
  const listed = [...inOrder.filter(needsLook), ...inOrder.filter(i => !needsLook(i))];
  const toCheck = r.items.filter(needsLook).length;
  const attention = r.kind === 'refused' || toCheck > 0;
  const s = r.summary;
  // The files of an export that did not come in, counted as files (the summary's `failed` counts their documents): one that failed, or was left out of it.
  const failedFiles = r.kind === 'spine' ? r.items.filter(i => i.outcome === 'failed' || i.outcome === 'skipped').length : 0;

  // The counts that are not zero, so a success reads as one; a file that failed is said after them, not only in the list.
  const already = (s.duplicates ?? 0) > 0 ? [tn(s.duplicates ?? 0, 'one already in your archive', '{n} already in your archive')] : [];
  const parts = r.kind === 'spine'
    ? [tn(s.restored ?? 0, 'one document restored', '{n} documents restored'), ...already]
    : [...((s.accepted ?? 0) > 0 ? [tn(s.accepted ?? 0, 'one file added', '{n} files added')] : []), ...already, ...((s.refused ?? 0) > 0 ? [tn(s.refused ?? 0, 'one skipped', '{n} skipped')] : [])];
  const headline = r.kind === 'spine'
    ? t('{name} is a Spine export: {parts}.', { name, parts: parts.join(', ') })
    : r.kind === 'plain'
      ? (parts.length > 0 ? t('{name}: {parts}.', { name, parts: parts.join(', ') }) : t('{name}: nothing was added.', { name }))
      : refusal(t, name, s.reason);

  return (
    <div role="status" className={`rounded-lg border p-3 text-sm ${attention ? 'border-amber-200 bg-amber-50 text-amber-900' : 'border-brand-200 bg-brand-50 text-brand-900'}`}>
      <p>
        {headline}
        {r.kind === 'spine' && (s.duplicates ?? 0) > 0 && <> {t('Your copies of those were kept as they are.')}</>}
        {failedFiles > 0 && <> {tn(failedFiles, 'One file could not be restored.', '{n} files could not be restored.')}</>}
        {r.kind === 'spine' && s.linking && <> {t('The new documents are being compared with yours to find how they connect, which uses AI. An episode of the export that meets one of yours is shown as a suggestion.')}</>}
      </p>
      {toCheck > 0 && <p className="mt-1 font-medium">{tn(toCheck, 'One thing needs a look.', '{n} things need a look.')}</p>}
      {listed.length > 0 && (
        <>
          <button type="button" aria-expanded={open} onClick={() => setOpen(o => !o)} className="mt-2 underline">
            {open ? t('Hide the list') : tn(listed.length, 'Show what was left out or needs a look (1)', 'Show what was left out or needs a look ({n})')}
          </button>
          {open && (
            <ul className="mt-2 list-disc space-y-1 pl-5">
              {listed.map((item, i) => <li key={i} className={needsLook(item) ? 'font-medium' : undefined}>{line(t, tn, item)}</li>)}
            </ul>
          )}
        </>
      )}
      <label className="mt-3 flex items-center gap-2">
        <input type="checkbox" checked={ticking} disabled={ticking} onChange={() => { setTicking(true); onSeen(r.id).catch(() => setTicking(false)); }} />
        {t('Seen: take this away')}
      </label>
    </div>
  );
}

type T = I18n['t'];
type TN = I18n['tn'];

/** One line of the list, in the person's words. */
function line(t: T, tn: TN, i: ImportItem): string {
  const file = i.file ?? t('A file');
  const n = i.documents ?? 0;
  switch (i.outcome) {
    case 'failed': return t('{file} could not be restored. Try it again from its row below, or add the ZIP again.', { file });
    case 'repeated':
      return i.document !== undefined
        ? t('“{document}” in {file} is also in {also}: one copy was kept. Check that nothing is missing.', { document: i.document ?? t('A document'), file, also: i.also ?? t('another file of the ZIP') })
        : t('{file} is the same file as {also}: it was left out. Check that nothing is missing.', { file, also: i.also ?? t('another file of the ZIP') });
    case 'already': return n > 0 ? tn(n, '{file}: its document is already in your archive, and your copy was kept.', '{file}: its {n} documents are already in your archive, and your copies were kept.', { file }) : t('{file} is already in your archive.', { file });
    case 'set_aside': return tn(n, '{file}: one of its documents was already in your archive and was set aside.', '{file}: {n} of its documents were already in your archive and were set aside.', { file });
    case 'skipped': return skipped(t, tn, file, i);
    default: return file;
  }
}

function skipped(t: T, tn: TN, file: string, i: ImportItem): string {
  switch (i.reason) {
    case 'too_large': return t('{file} was not added: it is too large.', { file });
    case 'export_file_missing': return t('{file} was not added: it is missing from the ZIP.', { file });
    case 'too_many_files': return tn(i.documents ?? 0, 'One more file was not looked at: there were too many for one ZIP. Add it in another ZIP.', '{n} more files were not looked at: there were too many for one ZIP. Add them in another ZIP.');
    case 'not_pdf': return t('{file} was not added: it is not a document Spine reads.', { file });
    default: return t('{file} was not added.', { file });
  }
}

/** Why a whole zip was refused, in the box and in the Upload page's list when no report could be kept: null for a reason that is not a zip's. */
export function zipRefusal(t: T, name: string, reason: string | undefined | null): string | null {
  switch (reason) {
    case 'zip_unreadable': return t('{name} could not be opened as a ZIP: it may be damaged. Make the ZIP again and add it here.', { name });
    case 'zip_empty': return t('{name} has no files to add.', { name });
    case 'export_invalid': return t('{name} looks like a Spine export, but its contents are not valid. Export it again from Spine and add the new ZIP.', { name });
    case 'export_version': return t('{name} was made by a newer version of Spine, which this one cannot read.', { name });
    default: return null;
  }
}

function refusal(t: T, name: string, reason: string | undefined): string {
  return zipRefusal(t, name, reason) ?? (reason === 'too_large' ? t('{name} was not added: it is too large.', { name }) : t('{name} could not be added.', { name }));
}
