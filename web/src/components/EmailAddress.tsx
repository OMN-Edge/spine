/** An address cut where it may wrap: after the "@" and before each dot, so "name@example.com" never ends a line on "example.co". */
export const emailParts = (email: string): string[] => email.split(/(?<=@)|(?=\.)/);

/** An address in a narrow place (a menu, a row), wrapping at its "@" and dots; a part longer than the line still breaks inside itself. */
export default function EmailAddress({ email, className = '' }: { email: string; className?: string }) {
  return <span className={`break-words ${className}`}>{emailParts(email).map((part, i) => <span key={i}>{i > 0 && <wbr />}{part}</span>)}</span>;
}
