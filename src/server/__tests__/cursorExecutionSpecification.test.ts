import { mergeDisallowedTools } from '../services/cursorExecutionSpecification';

describe('mergeDisallowedTools (FEAT-002 S5 / TBI-008)', () => {
  it('VT-08: handles empty profileTools with empty and non-empty derivedTools', () => {
    expect(mergeDisallowedTools([], [])).toEqual([]);
    expect(mergeDisallowedTools([], ['task'])).toEqual(['task']);
  });

  it('VT-11: merges profileTools before derivedTools without duplicates and preserves order', () => {
    expect(mergeDisallowedTools(['shell'], ['task'])).toEqual(['shell', 'task']);

    expect(mergeDisallowedTools(['shell', 'task'], ['task'])).toEqual(['shell', 'task']);

    const merged = mergeDisallowedTools(
      ['shell', 'read', 'grep', 'glob', 'ls', 'semSearch'],
      ['task'],
    );
    expect(merged).toEqual(['shell', 'read', 'grep', 'glob', 'ls', 'semSearch', 'task']);
    expect(merged).toHaveLength(7);
  });

  it('VT-11: returns a fresh deduplicated array without mutating inputs', () => {
    const profileTools = ['shell', 'read', 'shell'];
    const derivedTools = ['task', 'read', 'task'];

    const merged = mergeDisallowedTools(profileTools, derivedTools);

    expect(merged).toEqual(['shell', 'read', 'task']);
    expect(merged).not.toBe(profileTools);
    expect(merged).not.toBe(derivedTools);
    expect(profileTools).toEqual(['shell', 'read', 'shell']);
    expect(derivedTools).toEqual(['task', 'read', 'task']);

    const emptyA: string[] = [];
    const emptyB: string[] = [];
    const emptyMerged = mergeDisallowedTools(emptyA, emptyB);
    expect(emptyMerged).toEqual([]);
    expect(emptyMerged).not.toBe(emptyA);
    expect(emptyMerged).not.toBe(emptyB);
  });
});
