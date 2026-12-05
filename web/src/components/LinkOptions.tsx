import { useI18n } from '../i18n';

/** What a link allows besides what it shares. */
export interface LinkChoices { scans: boolean; keep: boolean; ask: boolean; approval: boolean }

/**
 * What a link allows, the same boxes where it is made and where it is changed: each ticked box says what it means under it (a scan shows the ID number
 * and the phone, a copy outlives the link, a question sends parts of the documents to the model provider, approval is asked for each browser). Questions
 * are offered only where this server has the assistant on (`chatEnabled`): a box for something that cannot happen is not shown. `previous` is the link as
 * it stands, where it is being changed: turning approval on there means everyone let in so far must ask again, which is said.
 */
export default function LinkOptions({ value, onChange, chatEnabled, disabled = false, previous }: {
  value: LinkChoices;
  onChange: (patch: Partial<LinkChoices>) => void;
  chatEnabled: boolean;
  disabled?: boolean;
  previous?: { approval: boolean };
}) {
  const { t } = useI18n();
  const tick = (key: keyof LinkChoices, text: string, why: string, also?: string | false) => (
    <label className={`flex items-start gap-2 text-sm ${disabled ? 'text-gray-500' : 'text-gray-700'}`}>
      <input type="checkbox" checked={value[key]} disabled={disabled} onChange={e => onChange({ [key]: e.target.checked })} className="mt-0.5" />
      <span className="min-w-0 flex-1">
        {text}
        {value[key] && <span className="block text-xs text-gray-500">{why}</span>}
        {also && <span className="block text-xs text-amber-700">{also}</span>}
      </span>
    </label>
  );
  return (
    <>
      {tick('scans', t('With the scans of the pages'), t("The recipient also sees the page images. A scan shows everything on the page, including the patient's ID number and phone, which the extracted details leave out. Off by default."))}
      {value.scans && <div className="pl-6">{tick('keep', t('They can download the pages'), t('They can keep a PDF of each document’s pages, which outlives the link. Off unless you tick it.'))}</div>}
      {chatEnabled && tick('ask', t('They can ask questions about it'), t("The recipient can ask an AI assistant about the documents in this link, and only those. Each question sends their words, parts of those documents (including your notes on them) and this link's label to the model provider. Nothing they ask is kept. The copy they hold then also contains the text of every shared page as printed, with names and numbers, which the extracted details leave out. Off by default."))}
      {tick('approval', t('Ask me before anyone opens it'), t('Whoever opens the link must ask, and you approve or deny from your account. You are emailed when someone asks. Only the browser you approve can read it: the link copied elsewhere shows nothing.'), !!previous && value.approval && !previous.approval && t('Everyone approved so far will have to ask again.'))}
    </>
  );
}
