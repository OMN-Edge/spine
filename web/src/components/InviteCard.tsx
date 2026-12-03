import { useBilling } from '../billing';
import { useFormat } from '../format';
import { useI18n } from '../i18n';
import InviteLink from './InviteLink';

/**
 * The link an account sends a friend: both get pages when the friend makes an account with it. A card of its own under the plan's, since it is no part of what the plan is or
 * of what can be done with it; on a plan with seats it stands after them and says it is for someone outside the plan, so that a seat is not mistaken for it.
 */
export default function InviteCard() {
  const { t } = useI18n();
  const billing = useBilling();
  const format = useFormat();
  if (!billing?.enabled || !billing.invite) return null;
  const { invite } = billing;
  // The rewards still waiting, by the day they arrive: friends who chose a plan on the same day are one line. The date is kept on one line.
  const arriving = new Map<string, number>();
  for (const at of invite.on_the_way ?? []) { const day = format.date(at).replace(/ /g, '\u00a0'); arriving.set(day, (arriving.get(day) ?? 0) + invite.reward_pages); }
  return (
    <section className="bg-white border border-gray-200 rounded-lg p-5 mt-6">
      <h3 className="font-medium text-gray-900 mb-1">{t('Invite a friend')}</h3>
      <p className="text-sm text-gray-500 mb-3">{t('When they make an account with your link they get {n} more pages, and you get {reward} two weeks after they choose a plan, if they keep it.', { n: invite.pages, reward: invite.reward_pages })}</p>
      {billing.seat === 'organizer' && <p className="text-sm text-gray-500 mb-3">{t('This link is for someone outside your plan. A seat in your plan is given above, under “Your family’s seats”.')}</p>}
      <InviteLink url={`${window.location.origin}/register?ref=invite&by=${invite.token}`} />
      {arriving.size > 0 && (
        <ul className="mt-3 text-sm text-gray-900">
          {[...arriving].map(([day, pages]) => <li key={day} className="flex gap-2"><span aria-hidden="true" className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-brand-500" />{t('{pages} pages are on their way: they arrive on {date}, if the plan is kept.', { pages, date: day })}</li>)}
        </ul>
      )}
      <p className="text-xs text-gray-500 mt-2">{t('You can be rewarded for {max} invitations; {done} so far.', { max: invite.max, done: invite.rewarded })}</p>
    </section>
  );
}
