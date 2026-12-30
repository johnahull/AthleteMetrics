/**
 * A migration number names one forward migration. The pairs below are already applied to real databases and cannot be
 * renamed; do not add to the list, give the new migration the next free number instead.
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

const ALLOWED_DUPLICATES: Record<string, number> = {
  '0031': 2, '0049': 2, '0065': 2, '0076': 2, '0077': 2, '0078': 2, '0079': 2, '0080': 2,
  '0081': 3, '0089': 2, '0100': 2, '0107': 2, '0130': 2, '0134': 2,
};

describe('migration numbers', () => {
  it('has no duplicate forward migration number beyond the known ones', () => {
    const counts: Record<string, number> = {};
    for (const file of fs.readdirSync(path.resolve(__dirname, '../../migrations'))) {
      const number = /^(\d+)_.*(?<!_down|_down_preflight)\.sql$/.exec(file)?.[1];
      if (number) counts[number] = (counts[number] ?? 0) + 1;
    }
    expect(Object.fromEntries(Object.entries(counts).filter(([, n]) => n > 1))).toEqual(ALLOWED_DUPLICATES);
  });
});
