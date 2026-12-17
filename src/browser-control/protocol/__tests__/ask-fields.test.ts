import { describe, expect, it } from 'vitest';
import { AskUserArgsSchema } from '../schemas';

const base = { message: 'Missing details', kind: 'input' as const };

describe('ask_user fields', () => {
  it('accepts typed fields and choices', () => {
    const ok = AskUserArgsSchema.safeParse({
      ...base,
      fields: [
        { name: 'Volume', type: 'number' },
        { name: 'Status', options: ['Open', 'Closed'] },
      ],
    });
    expect(ok.success).toBe(true);
  });

  it('rejects fields on a takeover, duplicate names, an empty list and unknown keys', () => {
    expect(AskUserArgsSchema.safeParse({ ...base, kind: 'takeover', fields: [{ name: 'a' }] }).success).toBe(false);
    expect(AskUserArgsSchema.safeParse({ ...base, fields: [{ name: 'a' }, { name: 'a' }] }).success).toBe(false);
    expect(AskUserArgsSchema.safeParse({ ...base, fields: [] }).success).toBe(false);
    expect(AskUserArgsSchema.safeParse({ ...base, fields: [{ name: 'a', required: true }] }).success).toBe(false);
  });

  it('still accepts a plain question', () => {
    expect(AskUserArgsSchema.safeParse(base).success).toBe(true);
  });
});
