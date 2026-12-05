/**
 * What an investigation is, so a list can be narrowed to the ECGs or the MRIs: told from the words the paper uses for it (the `modality` read from it, or its title where none was),
 * in the languages papers come in. Nothing is stored and no model is asked: correcting the modality or the title on the document's page moves it.
 */
export const INVESTIGATIONS = ['ecg', 'ultrasound', 'xray', 'ct', 'mri', 'endoscopy', 'other'] as const;
export type Investigation = (typeof INVESTIGATIONS)[number];

const WORDS: Record<Exclude<Investigation, 'other'>, RegExp> = {
  ecg: /\b(ecg|ekg)\b|electrocardio|elettrocardio|elektrokardio|holter/,
  ultrasound: /ecogra|echogra|ecocardio|echocardio|echokardio|ecodoppler|ultraso|ultraschall|sonogra|doppler|\beco\b|\becho\b/,
  xray: /radiogra|rontgen|roentgen|x[- ]?ray|\brx\b|raggi x|rayos x|rayons x|examen radiologic\b|mam+ogra/,
  ct: /\bct\b|\btc\b|\btac\b|tomogra(?!.*(emisie|emission))|tomodensi|scanner/,
  mri: /\b(rmn|irm|mri|mrt|rm)\b|rezonant|resonan|risonan|magnetresonanz/,
  endoscopy: /endoscop|endoskop|gastroscop|gastroskop|colonoscop|koloskop|coloscop|bronhoscop|bronchoscop|bronchoskop|cistoscop|cystoscop|rectoscop/,
};

/** The kinds an investigation is: usually one, two where one paper reports two (an ECG and an ultrasound of the heart), `other` where none is told. */
export function investigationsOf(doc: { title?: string | null; modality?: string | null }): Investigation[] {
  const among = (text: string | null | undefined): Investigation[] => {
    const plain = (text ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
    return (Object.keys(WORDS) as Array<keyof typeof WORDS>).filter(kind => WORDS[kind].test(plain));
  };
  const read = among(doc.modality);
  const found = read.length > 0 ? read : among(doc.title);
  return found.length > 0 ? found : ['other'];
}
