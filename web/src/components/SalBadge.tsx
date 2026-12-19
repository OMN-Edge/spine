import { useI18n } from '../i18n';
import type { Operator } from '../api';

/** ANPC's page for alternative dispute resolution (SAL): where Order 449/2022, art. 2(2), as Order 270/2026 amended it, says the pictogram links. */
export const ANPC_SAL = 'https://reclamatiisal.anpc.ro';

/**
 * The SAL pictogram a Romanian trader that sells online shows on its home page (Order 449/2022, art. 2(1)). `anpc-sal.png` is ANPC's own file, unchanged
 * (docs/requirements.md, CR-ADR-01, says where it came from and its hash): 201 by 50, which is what ANPC publishes, though the order names 250 by 50. Shown only where a seller is named,
 * since the seller is who sells: an instance that sells nothing names none and shows nothing.
 */
export function SalBadge({ operator }: { operator: Operator | null }) {
  const { t } = useI18n();
  if (!operator) return null;
  return (
    <a href={ANPC_SAL} target="_blank" rel="noopener noreferrer" className="inline-block">
      <img src="/anpc-sal.png" width={201} height={50} alt={t('ANPC: alternative dispute resolution')} />
    </a>
  );
}
