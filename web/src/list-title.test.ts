import { describe, expect, it } from 'vitest';
import { listTitle } from './titles';

describe('a title as a list shows it', () => {
  it('calms a heading printed in capitals, alone or before what tells the paper apart, and leaves an acronym and a written title', () => {
    expect(listTitle('REȚETĂ MEDICALĂ', 'ro')).toBe('Rețetă medicală');
    expect(listTitle('BULETIN DE ANALIZE MEDICALE: Funcție tiroidiană', 'ro')).toBe('Buletin de analize medicale: Funcție tiroidiană');
    expect(listTitle('RMN')).toBe('RMN');
    expect(listTitle('Lettera medica: ENDOCRINOLOGIA', 'it')).toBe('Lettera medica: Endocrinologia');
    expect(listTitle('Profil lipidic: LDL crescut')).toBe('Profil lipidic: LDL crescut');
  });
});
