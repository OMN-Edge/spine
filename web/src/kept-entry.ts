import type { ClinicRecord } from 'spine-core/clinic-record';
import type { useI18n } from './i18n';

/** What the device says of a large file a clinic sent, from which the core makes its entry among the documents (`core/src/ingestion/kept-entry.ts`). */

/** The line an entry carries, in the person's language: the images are not on its page. */
export const entryNote = (t: ReturnType<typeof useI18n>['t']) => ({ label: t('Images'), value: t('Kept as the clinic sent them, in the archive of the person they belong to. They are not part of this page.') });

/** What the entry of a kept file says of it: an image study with its name as its title, the day, who sent it, and the note. */
export const entryOf = (name: string, date: string, sender: string | null, note?: { label: string; value: string }): ClinicRecord =>
  ({ doc_type: 'imaging', title: name.slice(0, 200), date, ...(sender ? { provider: sender.slice(0, 200) } : {}), ...(note ? { fields: [note] } : {}) });
