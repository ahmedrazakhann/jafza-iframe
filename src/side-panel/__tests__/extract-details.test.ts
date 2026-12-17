import { describe, expect, it } from 'vitest';
import { composeRunText } from '../forms';

describe('composeRunText', () => {
  it('wraps details for the agent', () => {
    const text = composeRunText(null, '{"a":1}');
    expect(text).toContain('Details');
    expect(text).toContain('{"a":1}');
  });
});
