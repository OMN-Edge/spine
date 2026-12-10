/** Who did what a line of the operator's log records: the account's name, else the command line when it was done there (`open-app`, `sandbox-people`), else an erased account. */
export function logActor(line: { actor: string | null; detail: Record<string, unknown> | null }, t: (s: string) => string): string {
  if (line.actor) return line.actor;
  return line.detail?.by === 'command line' ? t('The command line') : t('An erased account');
}
