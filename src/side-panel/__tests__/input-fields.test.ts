import { describe, expect, it } from 'vitest';
import { fieldError, inputFields } from '../Cards';
import type { InputField } from '../Cards';

describe('inputFields', () => {
  it('reads typed fields and treats a field with options as a choice', () => {
    expect(
      inputFields({
        fields: [
          { name: "Exporter's Code" },
          { name: 'Volume', type: 'number' },
          { name: 'Status', options: ['A', 'B'] },
        ],
      }),
    ).toEqual([
      { name: "Exporter's Code", type: 'text', options: [] },
      { name: 'Volume', type: 'number', options: [] },
      { name: 'Status', type: 'select', options: ['A', 'B'] },
    ]);
  });

  it('ignores a malformed list', () => {
    expect(inputFields({})).toEqual([]);
    expect(inputFields({ fields: 'x' })).toEqual([]);
    expect(inputFields({ fields: [null, { name: '  ' }, { name: 5 }] })).toEqual([]);
  });
});

describe('fieldError', () => {
  const text: InputField = { name: 'a', type: 'text', options: [] };
  it('requires a value', () => {
    expect(fieldError(text, '  ')).toBe('Required');
    expect(fieldError(text, 'x')).toBeNull();
  });
  it('checks numbers, dates and options', () => {
    expect(fieldError({ ...text, type: 'number' }, 'abc')).toBe('Enter a number');
    expect(fieldError({ ...text, type: 'number' }, '12.5')).toBeNull();
    expect(fieldError({ ...text, type: 'date' }, '2026-13-40')).toBe('Enter a valid date');
    expect(fieldError({ ...text, type: 'date' }, '2026-12-10')).toBeNull();
    expect(fieldError({ ...text, type: 'select', options: ['A'] }, 'B')).toBe('Choose one of the options');
    expect(fieldError({ ...text, type: 'select', options: ['A'] }, 'A')).toBeNull();
  });
});
