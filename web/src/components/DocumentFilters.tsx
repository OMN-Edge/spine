import { useEffect, useState } from 'react';
import { api, type Episode } from '../api';
import { useI18n } from '../i18n';
import { Combobox } from './Combobox';
import { useEpisodeName } from './episode';
import { useTerms } from '../useListTitles';

/**
 * The filters with one changed: a filter set to nothing ("All", an empty date) is taken out, not kept with no value, which the address of the request would
 * carry as the word "undefined" and the list would then be filtered by.
 */
export function withFilter(filters: Record<string, string>, key: string, value: string): Record<string, string> {
  const rest = Object.fromEntries(Object.entries(filters).filter(([k]) => k !== key));
  return value ? { ...rest, [key]: value } : rest;
}

/**
 * The filters beyond type and dates (FR-ORG-03): the facility a document came from, the specialty of a doctor named on it, and the
 * episode it belongs to. Each is a list of what the archive really has, so every choice finds something.
 */
export default function DocumentFilters({ value, onChange, className, wrapperClassName = 'relative w-44' }: {
  value: Record<string, string>;
  onChange: (key: 'provider' | 'specialty' | 'episode', v: string) => void;
  className?: string;
  wrapperClassName?: string;
}) {
  const { t } = useI18n();
  const names = useTerms();
  const [providers, setProviders] = useState<string[]>([]);
  const [specialties, setSpecialties] = useState<string[]>([]);
  const [episodes, setEpisodes] = useState<Episode[]>([]);
  const nameOf = useEpisodeName(episodes);

  useEffect(() => {
    api.providers.list().then(list => setProviders(list.map(p => p.name))).catch(() => undefined);
    api.doctors.list()
      .then(list => setSpecialties([...new Set(list.map(d => d.specialty?.trim()).filter((s): s is string => !!s))].sort((a, b) => a.localeCompare(b))))
      .catch(() => undefined);
    api.episodes.list('confirmed').then(setEpisodes).catch(() => undefined);
  }, []);

  const pick = (label: string, key: 'provider' | 'specialty' | 'episode', all: string, options: Array<{ value: string; label: string }>) =>
    options.length === 0 ? null : (
      <Combobox
        key={key} ariaLabel={label} wrapperClassName={wrapperClassName} className={className} value={value[key] ?? ''}
        onChange={v => onChange(key, v)}
        options={[{ value: '', label: all }, ...options]}
      />
    );

  return (
    <>
      {pick(t('Facility'), 'provider', t('Any facility'), providers.map(name => ({ value: name, label: name })))}
      {pick(t('Doctor’s specialty'), 'specialty', t('Doctors: any'), specialties.map(name => ({ value: name, label: names.specialty(name) })))}
      {pick(t('Episode'), 'episode', t('Any episode'), episodes.map(e => ({ value: e.id, label: nameOf(e) })))}
    </>
  );
}
