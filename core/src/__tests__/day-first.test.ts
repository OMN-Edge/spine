import { describe, expect, it } from 'vitest';
import { dayFirst } from '../ingestion/day-first.js';

describe('a date read month first', () => {
  it('is put back when the page prints only its swap, day first', () => {
    expect(dayFirst('2024-05-03', 'Data: 05.03.2024', 'ro')).toBe('2024-03-05');
    expect(dayFirst('2024-05-03', 'Datum 5.3.2024', 'de')).toBe('2024-03-05');
    expect(dayFirst('2024-05-03', 'Data 05/03/2024', 'ro')).toBe('2024-03-05');
  });

  it('is left as read when the page prints it, or prints both, or cannot be swapped', () => {
    expect(dayFirst('2024-05-03', 'Data: 03.05.2024', 'ro')).toBe('2024-05-03');
    expect(dayFirst('2024-05-03', 'Recoltat 03.05.2024, control 05.03.2024', 'ro')).toBe('2024-05-03');
    expect(dayFirst('2024-03-25', 'Data: 25.03.2024', 'ro')).toBe('2024-03-25');
    expect(dayFirst('2024-04-04', 'Data: 04.04.2024', 'ro')).toBe('2024-04-04');
    expect(dayFirst(null, 'Data: 05.03.2024', 'ro')).toBeNull();
    // Nothing printed day first: an English paper writing 05/03/2024 for the third of May keeps the reading's date.
    expect(dayFirst('2024-05-03', 'Date: 05/03/2024', 'en')).toBe('2024-05-03');
    expect(dayFirst('2024-05-03', 'Lot 105.03.2024', 'ro')).toBe('2024-05-03');
  });
});
