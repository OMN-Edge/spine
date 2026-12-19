/**
 * The account tables a user owns, children before parents (foreign keys), and which of them starting over empties: one list for both stores, so an
 * erase removes the same things whichever keeps the accounts. `ended_shares` is nobody's and is in neither.
 */
export const ACCOUNT_TABLES = [
  'backbone_sessions', 'oauth_codes', 'app_grants', 'clinic_apps', 'inbox_studies', 'clinic_replies', 'clinic_deliveries', 'clinic_inboxes', 'practice_messages', 'practice_grants', 'practice_asks', 'practice_links', 'practice_certificates', 'practices', 'support_messages', 'support_requests', 'support_holders', 'staff_roles', 'shared_requests', 'shared_opens', 'shared_bundles', 'user_sessions', 'cookie_sessions', 'model_usage', 'ai_usage', 'relay_alerts', 'ai_seen', 'reminder_dues', 'plan_state', 'subscriptions', 'billing_customers', 'user_devices', 'user_tokens',
  'user_passkeys', 'device_enrolments', 'vault_objects', 'vault_keys', 'user_recovery_codes', 'user_totp', 'invitations',
] as const;

/** What a wipe removes of them: not the account, how it signs in, its vault's keys (the same password and recovery kit open the emptied vault), its plan, what it used, its jobs or its talk with support. */
export const WIPED_ACCOUNT_TABLES: readonly (typeof ACCOUNT_TABLES)[number][] = ['reminder_dues', 'shared_requests', 'shared_opens', 'shared_bundles', 'user_sessions', 'cookie_sessions', 'user_tokens', 'device_enrolments', 'vault_objects'];
