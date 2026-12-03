import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import ManageList from './ManageList';

describe('a Library row on a phone', () => {
  it('gives the name the row, whole, and puts its two actions behind one press', () => {
    const html = renderToStaticMarkup(<MemoryRouter><ManageList
      items={[{ key: 'tsh', name: 'Tirotropină (TSH)', count: '13 values' }]}
      filterLabel="Filter" empty="Nothing yet" removeLabel="Delete" removeWarning={() => ''} onRename={async () => ''} onRemove={async () => ''}
    /></MemoryRouter>);
    expect(html).toMatch(/class="[^"]*break-words sm:truncate[^"]*">Tirotropină \(TSH\)/);
    expect(html).toContain('aria-label="Actions for Tirotropină (TSH)"');
    expect(html).toMatch(/class="hidden sm:flex[^"]*"/);
  });
});
