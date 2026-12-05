import { useEffect, useState } from 'react';
import { api, type SharedConnections as Connections } from '../api';
import { useI18n } from '../i18n';
import ChainList from './ChainList';
import { Section } from './ui';
import { documentTitle } from '../titles';

/**
 * Around a shared document, for the recipient: what the owner linked to it (a consultation and the tests it asked for, a
 * follow-up). Only documents the link shares appear, each opens in this page, and the names follow the page's language where the
 * list has translated them. Documents that only "read alike" are the owner's own aid and are not shown to a doctor: eight loose
 * matches are noise to someone reading one patient's history.
 */
export default function SharedConnections({ shareId, id, titleOf }: { shareId: string; id: string; titleOf: (id: string) => string | null | undefined }) {
  const [data, setData] = useState<Connections | null>(null);

  useEffect(() => {
    setData(null);
    let live = true;
    api.publicShare.connections(shareId, id).then(d => { if (live) setData(d); }).catch(() => { if (live) setData({ chain: null, related: [] }); });
    return () => { live = false; };
  }, [shareId, id]);

  return data ? <ConnectionsView data={data} id={id} titleOf={titleOf} /> : null;
}

/** The confirmed connections of a shared document, drawn from what the server said. */
export function ConnectionsView({ data, id, titleOf }: { data: Connections; id: string; titleOf: (id: string) => string | null | undefined }) {
  const { t } = useI18n();
  if (!data.chain) return null;

  const name = (n: { id: string; title: string | null; doc_type: Connections['related'][number]['doc_type']; provider: string | null }) =>
    documentTitle({ ...n, title: titleOf(n.id) || n.title }, t);

  return (
    <Section id="section-chain" title={t('Connected documents')} heading="h3">
      <ChainList nodes={data.chain.nodes} edges={data.chain.edges} hereId={id} hrefOf={other => `?d=${other}`} nameOf={name} />
    </Section>
  );
}
