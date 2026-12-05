import { cleanSpecialty } from './doctors.js';

/**
 * The medical specialties Spine knows by name: the 58 of Romania's list (Ordinul 1509/2008), general medicine beside family medicine (a paper from a private clinic says the
 * first, the owner's own family doctor the second, and the owner keeps them apart) and dentistry. The model that reads a consultation is given the English names and answers
 * with one, so what a consultation is filed under is not a new word for every way a paper writes it. Only English is the model's and the store's: what a screen calls a
 * specialty is in the interface's own translation files, as a document type's name is (`web/src/specialty-names.ts`). `also` is how papers write the same specialty (folded:
 * no accents, capitals or punctuation; among them the names other countries give it, from Directive 2005/36/EC Annex V where it has them), which places a consultation read
 * before the list, or one whose specialty is only on its doctor's stamp; a wording that is none of these stays as it was written.
 */
interface Specialty { key: string; en: string; also: string[] }

export const SPECIALTIES: readonly Specialty[] = [
  { key: 'allergology_clinical_immunology', en: 'Allergy and clinical immunology', also: ['alergologie', 'alergolog', 'alergologie si imunologie', 'imunologie clinica', 'imunologie', 'allergology', 'allergologia', 'allergy', 'allergy and immunology', 'alergologie si imunologie clinica', 'allergologie', 'allergologie und klinische immunologie', 'allergologia ed immunologia clinica', 'alergologia'] },
  { key: 'anesthesia_intensive_care', en: 'Anaesthesiology', also: ['ati', 'anestezie', 'anestezist', 'anestezie terapie intensiva', 'terapie intensiva', 'anestezie si reanimare', 'anesthesiology', 'anaesthesia', 'anesthesia', 'intensive care', 'anesthesie', 'anaesthesia and intensive care', 'anesthesia and intensive care', 'anestezie si terapie intensiva', 'anesthesie reanimation', 'anasthesiologie', 'anestesia rianimazione terapia intensiva e del dolore', 'anestesiologia y reanimacion'] },
  { key: 'infectious_diseases', en: 'Infectious diseases', also: ['infectionist', 'boli infecto contagioase', 'infectioase', 'infectiology', 'boli infectioase', 'maladies infectieuses et tropicales', 'infektiologie', 'malattie infettive e tropicali', 'enfermedades infecciosas'] },
  { key: 'cardiology', en: 'Cardiology', also: ['cardiolog', 'boli cardiovasculare', 'cardio', 'kardiologie', 'cardiologia', 'cardiologist', 'cardiologie', 'medecine cardio vasculaire', 'innere medizin und kardiologie', 'malattie dell apparato cardiovascolare'] },
  { key: 'pediatric_cardiology', en: 'Paediatric cardiology', also: ['cardiologie infantila', 'cardiolog pediatru', 'cardiologie copii', 'cardiologie pediatrica', 'cardiologie pediatrique', 'kinderkardiologie', 'cardiologia pediatrica'] },
  { key: 'dermatovenerology', en: 'Dermatology', also: ['dermatologie', 'dermato venerologie', 'dermatolog', 'dermatovenerolog', 'dermato', 'dermatologia', 'dermatology and venereology', 'dermatologist', 'dermatovenerologie', 'dermatologie et venereologie', 'haut und geschlechtskrankheiten', 'dermatologia e venereologia', 'dermatologia medico quirurgica y venereologia'] },
  { key: 'diabetes_nutrition_metabolic_diseases', en: 'Diabetes, nutrition and metabolic diseases', also: ['diabet', 'diabetologie', 'diabetolog', 'diabet zaharat', 'diabet nutritie si boli metabolice', 'diabet si boli de nutritie', 'boli de nutritie', 'nutritie', 'dznbm', 'dnbm', 'diabetology', 'diabetologia', 'diabet zaharat nutritie si boli metabolice', 'diabetologie nutrition et maladies metaboliques', 'diabetologie ernahrungsmedizin und stoffwechselkrankheiten', 'diabetologia nutrizione e malattie metaboliche', 'diabetes nutricion y enfermedades metabolicas'] },
  { key: 'endocrinology', en: 'Endocrinology', also: ['endocrinolog', 'endocrino', 'boli endocrine', 'endocrinologist', 'endocrinologie', 'endokrinologie', 'endocrinologia'] },
  { key: 'work_capacity_assessment', en: 'Medical assessment of work capacity', also: ['expertiza capacitatii de munca', 'expertiza medicala', 'emcm', 'expertizare medicala', 'medic expert al asigurarilor sociale', 'expertiza medicala si recuperarea capacitatii de munca', 'expertiza medicala a capacitatii de munca', 'expertise medicale de la capacite de travail', 'begutachtung der arbeitsfahigkeit', 'valutazione medica della capacita lavorativa', 'valoracion medica de la capacidad laboral'] },
  { key: 'clinical_pharmacology', en: 'Clinical pharmacology and therapeutics', also: ['farmacologie', 'farmacolog', 'clinical pharmacology', 'farmacologie clinica', 'pharmacologie clinique', 'pharmakologie und toxikologie', 'farmacologia e tossicologia clinica', 'farmacologia clinica'] },
  { key: 'gastroenterology', en: 'Gastroenterology', also: ['gastroenterolog', 'gastro', 'gastro enterologie', 'hepatologie', 'gastroenterologie si hepatologie', 'gastroenterologia', 'gastroenterologist', 'gastroenterologie', 'hepato gastro enterologie', 'innere medizin und gastroenterologie', 'malattie dell apparato digerente', 'aparato digestivo'] },
  { key: 'pediatric_gastroenterology', en: 'Paediatric gastroenterology', also: ['gastroenterologie infantila', 'gastroenterolog pediatru', 'gastroenterologie pediatrica', 'gastro enterologie pediatrique', 'kindergastroenterologie', 'gastroenterologia pediatrica'] },
  { key: 'medical_genetics', en: 'Clinical genetics', also: ['genetica', 'genetician', 'medic genetician', 'medical genetics', 'genetics', 'genetica medicala', 'genetique medicale', 'humangenetik', 'genetica medica'] },
  { key: 'geriatrics', en: 'Geriatric medicine', also: ['geriatru', 'gerontologie', 'geriatrie gerontologie', 'geriatrics', 'geriatrie si gerontologie', 'geriatrie', 'geriatria'] },
  { key: 'hematology', en: 'Haematology', also: ['hematolog', 'hematologie clinica', 'hemato', 'hamatologie', 'hematology', 'hematologia', 'hematologie', 'innere medizin und hamatologie und onkologie', 'ematologia', 'hematologia y hemoterapia'] },
  { key: 'family_medicine', en: 'Family medicine', also: ['mf', 'medic de familie', 'medicina familiei', 'family physician', 'family doctor', 'hausarzt', 'medecin de famille', 'medicina de familie', 'medecine de famille', 'familienmedizin', 'medicina di famiglia', 'medicina familiar y comunitaria'] },
  { key: 'general_medicine', en: 'General medicine', also: ['mg', 'general practice', 'general practitioner', 'gp', 'medecin generaliste', 'medicina generala', 'medecine generale', 'allgemeinmedizin', 'medicina generale', 'medicina general'] },
  { key: 'emergency_medicine', en: 'Emergency medicine', also: ['urgente', 'urgentist', 'medic urgentist', 'emergency', 'medicina de urgenta', 'medecine d urgence', 'notfallmedizin', 'medicina d emergenza urgenza', 'medicina de urgencias y emergencias'] },
  { key: 'internal_medicine', en: 'Internal medicine', also: ['interne', 'internist', 'boli interne', 'medicina interna', 'medecine interne', 'innere medizin'] },
  { key: 'physical_rehabilitation_medicine', en: 'Physical and rehabilitation medicine', also: ['mfr', 'reabilitare medicala', 'recuperare medicala', 'recuperare medicina fizica si balneologie', 'rmfb', 'bft', 'bfkt', 'balneofizioterapie', 'balneologie', 'fizioterapie', 'balneofizioterapie si recuperare medicala', 'recuperare', 'rehabilitation', 'rehabilitation medicine', 'medicina fizica si de reabilitare', 'medecine physique et de readaptation', 'physikalische und rehabilitative medizin', 'medicina fisica e riabilitativa', 'medicina fisica y rehabilitacion'] },
  { key: 'occupational_medicine', en: 'Occupational medicine', also: ['medic de medicina muncii', 'boli profesionale', 'medicina muncii', 'medecine et sante au travail', 'arbeitsmedizin', 'medicina del lavoro', 'medicina del trabajo'] },
  { key: 'sports_medicine', en: 'Sport and exercise medicine', also: ['medic sportiv', 'cultura fizica medicala', 'sports medicine', 'medicina sportiva', 'medecine du sport', 'sportmedizin', 'medicina dello sport e dell esercizio fisico', 'medicina de la educacion fisica y del deporte'] },
  { key: 'nephrology', en: 'Nephrology', also: ['nefrolog', 'nefro', 'nephrologie', 'nefrologie', 'innere medizin und nephrologie', 'nefrologia'] },
  { key: 'pediatric_nephrology', en: 'Paediatric nephrology', also: ['nefrologie infantila', 'nefrolog pediatru', 'nefrologie pediatrica', 'nephrologie pediatrique', 'kindernephrologie', 'nefrologia pediatrica'] },
  { key: 'neonatology', en: 'Neonatology', also: ['neonatolog', 'nou nascuti', 'neo natologie', 'neonatologie', 'neonatologia'] },
  { key: 'neurology', en: 'Neurology', also: ['neurolog', 'neuro', 'boli neurologice', 'neurologist', 'neurologie', 'neurologia'] },
  { key: 'pediatric_neurology', en: 'Paediatric neurology', also: ['neurologie infantila', 'neuropediatrie', 'neurolog pediatru', 'neurologie pediatrica', 'neurologie pediatrique', 'neuropadiatrie', 'neurologia pediatrica'] },
  { key: 'medical_oncology', en: 'Medical oncology', also: ['oncologie', 'oncolog', 'oncology', 'onkologie', 'oncologia', 'oncologie medicala', 'oncologie medicale', 'medizinische onkologie', 'oncologia medica'] },
  { key: 'pediatric_oncology_hematology', en: 'Paediatric oncology and haematology', also: ['oncologie pediatrica', 'hematologie pediatrica', 'onco hematologie pediatrica', 'oncopediatrie', 'hemato oncologie pediatrica', 'oncologie si hematologie pediatrica', 'oncologie et hematologie pediatriques', 'kinder hamatologie und onkologie', 'oncoematologia pediatrica', 'oncologia y hematologia pediatricas'] },
  { key: 'pediatrics', en: 'Paediatrics', also: ['pediatru', 'medic pediatru', 'pediatrie generala', 'puericultura', 'padiatrie', 'pediatrics', 'paediatrician', 'pediatrician', 'pediatrie', 'kinder und jugendmedizin', 'pediatria', 'pediatria y sus areas especificas'] },
  { key: 'pneumology', en: 'Respiratory medicine', also: ['pneumolog', 'pneumoftiziologie', 'ftiziologie', 'pneumo', 'tbc', 'boli pulmonare', 'pulmonology', 'pneumologia', 'neumologia', 'pneumology', 'pneumologie', 'innere medizin und pneumologie', 'malattie dell apparato respiratorio'] },
  { key: 'pediatric_pneumology', en: 'Paediatric respiratory medicine', also: ['pneumologie infantila', 'pneumolog pediatru', 'pneumologie pediatrica', 'pneumologie pediatrique', 'kinderpneumologie', 'pneumologia pediatrica', 'neumologia pediatrica'] },
  { key: 'psychiatry', en: 'Psychiatry', also: ['psihiatru', 'medic psihiatru', 'psihiatrie adulti', 'boli psihice', 'psychiatrist', 'psychiatrie', 'psihiatrie', 'psychiatrie und psychotherapie', 'psichiatria', 'psiquiatria'] },
  { key: 'child_psychiatry', en: 'Child and adolescent psychiatry', also: ['psihiatrie infantila', 'psihiatria copilului si adolescentului', 'neuropsihiatrie infantila', 'pedopsihiatrie', 'psihiatrie pediatrica', 'pedopsychiatrie', 'kinder und jugendpsychiatrie und psychotherapie', 'neuropsichiatria infantile', 'psiquiatria infantil y de la adolescencia'] },
  { key: 'radiotherapy', en: 'Radiation oncology', also: ['radioterapeut', 'oncologie radioterapie', 'radioterapie oncologica', 'radiotherapy', 'radioterapie', 'radiotherapie', 'strahlentherapie', 'radioterapia', 'oncologia radioterapica'] },
  { key: 'rheumatology', en: 'Rheumatology', also: ['reumatolog', 'reumato', 'boli reumatismale', 'rheumatologie', 'reumatologie', 'rhumatologie', 'innere medizin und rheumatologie', 'reumatologia'] },
  { key: 'cardiovascular_surgery', en: 'Cardiovascular surgery', also: ['chirurgie cardiaca', 'chirurg cardiovascular', 'ccv', 'chirurgie cardio vasculara', 'chirurgie cardiovasculara', 'chirurgie cardiovasculaire', 'herzchirurgie', 'cardiochirurgia', 'cirugia cardiovascular'] },
  { key: 'general_surgery', en: 'General surgery', also: ['chirurgie', 'chirurg', 'surgery', 'chirurgia', 'cirugia general', 'chirurgie generala', 'chirurgie generale', 'allgemeine chirurgie', 'chirurgia generale', 'cirugia general y del aparato digestivo'] },
  { key: 'oral_maxillofacial_surgery', en: 'Oral and maxillo-facial surgery', also: ['chirurgie maxilo faciala', 'omf', 'bmf', 'chirurgie buco maxilo faciala', 'chirurgie omf', 'cmf', 'chirurgie orala si maxilo faciala', 'chirurgie maxillo faciale', 'mund kiefer gesichtschirurgie', 'chirurgia maxillo facciale', 'cirugia oral y maxilofacial'] },
  { key: 'pediatric_surgery', en: 'Paediatric surgery', also: ['chirurgie infantila', 'chirurg pediatru', 'chirurgie pediatrica', 'chirurgie pediatrique', 'kinderchirurgie', 'chirurgia pediatrica', 'cirugia pediatrica'] },
  { key: 'plastic_surgery', en: 'Plastic, reconstructive and aesthetic surgery', also: ['chirurgie plastica', 'chirurgie estetica', 'chirurgie plastica si reparatorie', 'chirurgie plastica microchirurgie reconstructiva', 'chirurgie plastica si microchirurgie reconstructiva', 'cpmr', 'cpemr', 'chirurg plastician', 'plastic surgery', 'chirurgie plastica estetica si microchirurgie reconstructiva', 'chirurgie plastique reconstructrice et esthetique', 'plastische und asthetische chirurgie', 'chirurgia plastica ricostruttiva ed estetica', 'cirugia plastica estetica y reparadora'] },
  { key: 'thoracic_surgery', en: 'Thoracic surgery', also: ['chirurg toracic', 'toracica', 'chirurgie toracica', 'chirurgie thoracique', 'thoraxchirurgie', 'chirurgia toracica', 'cirugia toracica'] },
  { key: 'vascular_surgery', en: 'Vascular surgery', also: ['chirurg vascular', 'vasculara', 'angiologie', 'chirurgie vasculara', 'chirurgie vasculaire', 'gefa chirurgie', 'chirurgia vascolare', 'angiologia y cirugia vascular'] },
  { key: 'neurosurgery', en: 'Neurosurgery', also: ['neurochirurg', 'nch', 'neurochirurgie', 'neurochirurgia', 'neurocirugia'] },
  { key: 'obstetrics_gynecology', en: 'Obstetrics and gynaecology', also: ['og', 'obstetrica si ginecologie', 'ginecologie', 'ginecolog', 'obstetrica', 'gynakologie', 'gynecologie', 'ginecologia', 'gynaecology', 'gynecology', 'obstetrics and gynecology', 'obstetrica ginecologie', 'gynecologie obstetrique', 'frauenheilkunde und geburtshilfe', 'ginecologia e ostetricia', 'obstetricia y ginecologia'] },
  { key: 'ophthalmology', en: 'Ophthalmology', also: ['oftalmolog', 'oftalmo', 'oculist', 'boli de ochi', 'ophthalmologie', 'ophthalmologist', 'oftalmologie', 'ophtalmologie', 'augenheilkunde', 'oftalmologia'] },
  { key: 'pediatric_orthopedics', en: 'Paediatric orthopaedics', also: ['ortopedie infantila', 'ortoped pediatru', 'ortopedie pediatrica', 'orthopedie pediatrique', 'kinderorthopadie', 'ortopedia pediatrica'] },
  { key: 'orthopedics_traumatology', en: 'Trauma and orthopaedic surgery', also: ['ortopedie', 'ortoped', 'ortopedie traumatologie', 'traumatologie', 'orthopadie', 'orthopedie', 'ortopedia', 'traumatologia', 'orthopaedics', 'orthopedics', 'orthopedic surgery', 'ortopedie si traumatologie', 'chirurgie orthopedique et traumatologie', 'orthopadie und unfallchirurgie', 'ortopedia e traumatologia', 'cirugia ortopedica y traumatologia'] },
  { key: 'otorhinolaryngology', en: 'Otolaryngology', also: ['orl', 'orelist', 'oto rino laringologie', 'otorinolaringolog', 'hno', 'ent', 'otorhinolaryngology', 'ear nose and throat', 'otorinolaringologie', 'oto rhino laryngologie et chirurgie cervico faciale', 'hals nasen ohrenheilkunde', 'otorinolaringoiatria', 'otorrinolaringologia'] },
  { key: 'urology', en: 'Urology', also: ['urolog', 'urologist', 'urologie', 'urologia'] },
  { key: 'pathology', en: 'Histopathology', also: ['anatomopatologie', 'anatomo patologie', 'anatomopatolog', 'histopatologie', 'morfopatologie', 'pathology', 'anatomic pathology', 'anatomie patologica', 'anatomie et cytologie pathologiques', 'pathologie', 'anatomia patologica'] },
  { key: 'epidemiology', en: 'Epidemiology', also: ['epidemiolog', 'epidemiologie', 'epidemiologia'] },
  { key: 'hygiene', en: 'Hygiene', also: ['igienist', 'medic igienist', 'igiena alimentatiei', 'igiena scolara', 'igiena', 'hygiene und umweltmedizin', 'igiene', 'higiene'] },
  { key: 'laboratory_medicine', en: 'Laboratory medicine', also: ['medic de laborator', 'laborator clinic si microbiologie', 'clinical laboratory', 'clinical pathology', 'labormedizin', 'medecine de laboratoire', 'medicina de laborator', 'biologie medicale', 'laboratoriumsmedizin', 'patologia clinica e biochimica clinica', 'analisis clinicos'] },
  { key: 'forensic_medicine', en: 'Forensic medicine', also: ['medic legist', 'legist', 'medicina legala', 'medecine legale', 'rechtsmedizin', 'medicina legale', 'medicina legal y forense'] },
  { key: 'nuclear_medicine', en: 'Nuclear medicine', also: ['medicina nucleara', 'medecine nucleaire', 'nuklearmedizin', 'medicina nucleare', 'medicina nuclear'] },
  { key: 'medical_microbiology', en: 'Medical microbiology', also: ['microbiologie', 'bacteriologie', 'microbiolog', 'laborator microbiologie', 'microbiologie medicala', 'microbiologie medicale', 'mikrobiologie virologie und infektionsepidemiologie', 'microbiologia e virologia', 'microbiologia y parasitologia'] },
  { key: 'radiology', en: 'Radiology', also: ['radiolog', 'imagistica', 'imagistica medicala', 'radiologie si imagistica medicala', 'radiodiagnostic', 'rim', 'radiologie imagistica', 'radiology and medical imaging', 'medical imaging', 'diagnostic radiology', 'radiologie imagistica medicala', 'radiologie et imagerie medicale', 'radiologie', 'radiodiagnostica', 'radiodiagnostico'] },
  { key: 'public_health', en: 'Public health medicine', also: ['sanatate publica', 'spm', 'management sanitar', 'medicina sociala', 'public health', 'sanatate publica si management', 'sante publique', 'offentliches gesundheitswesen', 'igiene e medicina preventiva', 'medicina preventiva y salud publica'] },
  { key: 'dentistry', en: 'Dentistry', also: ['stomatologie', 'stomatolog', 'medic dentist', 'medic stomatolog', 'dentist', 'stomatologie generala', 'ortodontie', 'ortodontie si ortopedie dento faciala', 'endodontie', 'parodontologie', 'pedodontie', 'protetica dentara', 'chirurgie dento alveolara', 'chirurgie stomatologica si maxilo faciala', 'dental medicine', 'stomatology', 'zahnarzt', 'medicina dentara', 'chirurgie dentaire', 'zahnmedizin', 'odontoiatria', 'odontologia'] },
];

/** A wording without what differs between two writings of one name: accents, capitals, punctuation, and the full stops of a short form ("O.R.L." is "orl"). */
export const foldSpecialty = (text: string): string =>
  text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\./g, '').replace(/[^a-z0-9]+/g, ' ').trim();

const BY_WORDING = new Map<string, string>();
for (const s of SPECIALTIES) for (const wording of [s.key.replace(/_/g, ' '), s.en, ...s.also]) {
  const folded = foldSpecialty(wording);
  if (!BY_WORDING.has(folded)) BY_WORDING.set(folded, s.key);
}

/** The English names, as the reading prompts list them. */
export const SPECIALTY_NAMES: readonly string[] = SPECIALTIES.map(s => s.en);

/**
 * Which specialty of the list a wording is, or null when it is none: the whole wording is one of the list's names or short forms, after the grade before it
 * ("medic specialist", "specialist în") is left out. Never a part of it: "cardiologie pediatrică" is not cardiology.
 */
export function specialtyKey(text: string | null | undefined): string | null {
  const plain = cleanSpecialty(text);
  if (!plain) return null;
  const folded = foldSpecialty(plain);
  return BY_WORDING.get(folded) ?? BY_WORDING.get(folded.replace(/^(medic )?(primar|specialist|rezident) ((de|in) )?(?=\S)/, '').replace(/^medic (?=\S)/, '')) ?? null;
}
