/**
 * What an account calls its own first records until the person gives them a name: a placeholder, never a name, which a screen shows as `t('Me')` and
 * nothing else takes for one (not the card, a share link, the account's name or the buyer on an invoice). Imports nothing: the core's worker reads it too.
 */
export const OWN_DEFAULT_NAME = 'Me';

/** A person's name as a name: '' where there is none, or only the placeholder. */
export const realName = (name: string | null | undefined): string => (name && name !== OWN_DEFAULT_NAME ? name : '');
