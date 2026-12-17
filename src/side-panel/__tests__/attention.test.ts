import { describe, expect, it } from 'vitest';
import { alertLine } from '../attention';

describe('alertLine', () => {
  it('has a line for every prompt kind', () => {
    for (const kind of ['write-card', 'handover', 'ask-takeover', 'ask-input', 'save-file', 'confirm'] as const) {
      expect(alertLine(kind).length).toBeGreaterThan(10);
    }
  });
});
