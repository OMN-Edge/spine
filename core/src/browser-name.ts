/** The browser name from a user-agent string, enough to tell a phone from a laptop; the full string proves nothing. The account's list of sign-ins and the new sign-in's mail both say it this way. */
export function browserOf(agent: string): string {
  const a = agent.toLowerCase();
  const browser = a.includes('edg/') ? 'Edge' : a.includes('firefox') ? 'Firefox' : a.includes('chrome') ? 'Chrome' : a.includes('safari') ? 'Safari' : '';
  const system = a.includes('iphone') ? 'iPhone' : a.includes('ipad') ? 'iPad' : a.includes('android') ? 'Android' : a.includes('mac os') ? 'macOS' : a.includes('windows') ? 'Windows' : a.includes('linux') ? 'Linux' : '';
  return [browser, system].filter(Boolean).join(' · ');
}
