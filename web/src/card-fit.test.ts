import { describe, expect, it } from 'vitest';
import { fitBack, fitFront, leftOut, startPlan, twoLanguages, type CardPlan } from './card-fit';

/** How the printed card's lines fit its faces (T-52): a card in one language continues on the back; a card in two is one language a side. Invented card. */
const first = [
  { kind: 'allergies' as const, items: ['Penicillin', 'Peanuts'] },
  { kind: 'medicines' as const, items: ['Levothyroxine 75 µg', 'Salbutamol', 'Ramipril 5 mg'] },
  { kind: 'conditions' as const, items: ['Hypothyroidism', 'Asthma'] },
  { kind: 'contact' as const, items: ['Mihai Exemplu (brother) +40 700 555 0142'] },
  { kind: 'id' as const, items: ['Health insurance EX-000'] },
  { kind: 'notes' as const, items: ['Wears contact lenses.'] },
];
const second = [{ kind: 'allergies' as const, items: ['Penicilină', 'Arahide'] }, { kind: 'medicines' as const, items: ['Levotiroxină', 'Salbutamol'] }, { kind: 'notes' as const, items: ['Poartă lentile.'] }];
const run = (plan: CardPlan, step: (p: CardPlan) => CardPlan | null, times: number) => { let p = plan; for (let i = 0; i < times; i++) p = step(p) ?? p; return p; };
const last = (plan: CardPlan, step: (p: CardPlan) => CardPlan | null) => { let p: CardPlan | null = plan; let end = plan; while (p) { end = p; p = step(p); } return end; };

describe('a card in one language', () => {
  it('gives the back whole rows, the least urgent first: the notes, the ID, then the longer list, in their place', () => {
    const plan = run(startPlan(first, []), fitFront, 3);
    expect(plan.front.map(r => r.kind)).toEqual(['allergies', 'conditions', 'contact']);
    expect(plan.moved).toEqual([first[1], first[4], first[5]]);
  });

  it('never splits a list between the faces', () => {
    let plan: CardPlan | null = startPlan(first, []);
    while (plan) {
      const p: CardPlan = plan;
      expect(p.front.map(r => r.kind).filter(kind => p.moved.some(r => r.kind === kind))).toEqual([]);
      plan = fitFront(p);
    }
  });

  it('never moves the allergies or whom to call, and leaves out only the allergies after the first when nothing else can go', () => {
    const end = last(startPlan(first, []), fitFront);
    expect(end.front.map(r => r.kind)).toEqual(['allergies', 'contact']);
    expect(end.front.find(r => r.kind === 'allergies')?.items).toEqual(['Penicillin']);
    expect(end.front.find(r => r.kind === 'contact')?.items).toHaveLength(1);
  });

  it('makes a full back’s type smaller before leaving anything out, then leaves out the least urgent, the allergies last, counted', () => {
    const plan = run(startPlan(first, []), fitFront, 4);
    expect(fitBack(plan)!.small.back).toBe(true);
    const end = last(fitBack(plan)!, fitBack);
    expect(end.moved).toEqual([]);
    expect(end.omitted.back).toBeGreaterThan(0);
  });
});

describe('a card in two languages', () => {
  it('is one language a side: nothing of the first goes to the back', () => {
    const plan = startPlan(first, second);
    expect(twoLanguages(plan)).toBe(true);
    const end = last(plan, fitFront);
    expect(end.moved).toEqual([]);
    expect(end.second).toEqual(second);
    // The front leaves its own lines out, counted on it, and keeps the last allergy and whom to call.
    expect(end.small.front).toBe(true);
    expect(end.omitted.front).toBeGreaterThan(0);
    expect(end.front.find(r => r.kind === 'allergies')?.items).toEqual(['Penicillin']);
    expect(end.front.find(r => r.kind === 'contact')?.items).toHaveLength(1);
  });

  it('fits the back on its own: a smaller type, then its notes, then the ends of its lists', () => {
    const once = fitBack(fitBack(startPlan(first, second))!)!;
    expect(once.small.back).toBe(true);
    expect(once.second.find(r => r.kind === 'notes')).toBeUndefined();
    expect(once.omitted).toEqual({ front: 0, back: 1 });
    expect(once.front).toEqual(first);
  });
});

describe('what the page says the print leaves out', () => {
  it('names each row and how many of its lines are missing, of each language, and nothing a card moved to its back', () => {
    const start = startPlan(first, second);
    const end = last(start, fitFront);
    const left = leftOut(start, fitBack(fitBack(end)!)!);
    expect(left.filter(x => x.side === 'first').reduce((sum, x) => sum + x.n, 0)).toBe(end.omitted.front);
    expect(left.filter(x => x.side === 'second')).toEqual([{ side: 'second', kind: 'notes', n: 1 }]);
    expect(left).toContainEqual({ side: 'first', kind: 'medicines', n: 2 });
    const one = startPlan(first, []);
    expect(leftOut(one, run(one, fitFront, 4))).toEqual([]);
  });
});
