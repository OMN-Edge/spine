/**
 * The names of Romania's counties and of Bucharest, by the code an address carries (ISO 3166-2:RO without its prefix, as ANAF's rules BR-RO-110 and BR-RO-111 list them): what a
 * page prints where the XML writes the code. It names nothing of Spine's (S15), so it is written here and not read from the application's form, whose list a test holds it to.
 */
export const COUNTY_NAMES: Readonly<Record<string, string>> = {
  AB: 'Alba', AR: 'Arad', AG: 'Argeș', BC: 'Bacău', BH: 'Bihor', BN: 'Bistrița-Năsăud', BT: 'Botoșani',
  BV: 'Brașov', BR: 'Brăila', B: 'București', BZ: 'Buzău', CL: 'Călărași', CS: 'Caraș-Severin', CJ: 'Cluj',
  CT: 'Constanța', CV: 'Covasna', DB: 'Dâmbovița', DJ: 'Dolj', GL: 'Galați', GR: 'Giurgiu', GJ: 'Gorj',
  HR: 'Harghita', HD: 'Hunedoara', IL: 'Ialomița', IS: 'Iași', IF: 'Ilfov', MM: 'Maramureș', MH: 'Mehedinți',
  MS: 'Mureș', NT: 'Neamț', OT: 'Olt', PH: 'Prahova', SJ: 'Sălaj', SM: 'Satu Mare', SB: 'Sibiu',
  SV: 'Suceava', TR: 'Teleorman', TM: 'Timiș', TL: 'Tulcea', VL: 'Vâlcea', VS: 'Vaslui', VN: 'Vrancea',
};

/** A county's name from its code ("CJ" or "RO-CJ" gives "Cluj"); the code as given where it is none of them. */
export const countyName = (code: string): string => COUNTY_NAMES[code.trim().toUpperCase().replace(/^RO-/, '')] ?? code;
