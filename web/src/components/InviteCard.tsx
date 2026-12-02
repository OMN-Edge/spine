import { useBilling } from '../billing';
import { useI18n } from '../i18n';
import InviteLink from './InviteLink';

/**
 * The link an account sends a friend: both get pages when the friend makes an account with it. A card of its own under the plan's, since it is no part of what the plan is or
 * of what can be done with it; on a plan with seats it stands after them and says it is for someone outside the plan, so that a seat is not mistaken for it.
 */
export default function InviteCard() {
  const { t } = useI18n();
  const billing = useBilling();
  if (!billing?.enabled || !billing.invite) return null;
  const { invite } = billing;
  return (
    <section className="bg-white border border-gray-200 rounded-lg p-5 mt-6">
      <h3 className="font-medium text-gray-900 mb-1">{t('Invite a friend')}</h3>
      <p className="text-sm text-gray-500 mb-3">{t('When they make an account with your link they get {n} more pages, and you get {reward} two weeks after they choose a plan, if they keep it.', { n: invite.pages, reward: invite.reward_pages })}</p>
      {billing.seat === 'organizer' && <p className="text-sm text-gray-500 mb-3">{t('This link is for someone outside your plan. A seat in your plan is given above, under “Your family’s seats”.')}</p>}
      <InviteLink url={`${window.location.origin}/register?ref=invite&by=${invite.token}`} />
      <p className="text-xs text-gray-500 mt-2">{t('You can be rewarded for {max} invitations; {done} so far.', { max: invite.max, done: invite.rewarded })}</p>
    </section>
  );
}
