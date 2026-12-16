import { describe, expect, it } from 'vitest';
import { BASIC_FORM_PATTERN, jsonFromModelText, normalizeStructuredDetails } from '../extract-details';
import { composeRunText } from '../forms';

describe('BASIC_FORM_PATTERN', () => {
  it('is valid JSON with the shared top-level sections', () => {
    const parsed = JSON.parse(BASIC_FORM_PATTERN) as Record<string, unknown>;
    expect(parsed['General Information']).toBeTruthy();
    expect(parsed['Shipping Details']).toBeTruthy();
    expect(parsed['Invoice Details']).toBeTruthy();
    expect(parsed['Payment Details']).toBeTruthy();
  });
});

describe('normalizeStructuredDetails', () => {
  it('pretty-prints JSON', () => {
    expect(normalizeStructuredDetails('{"a":1}')).toBe('{\n  "a": 1\n}');
  });
});

describe('jsonFromModelText', () => {
  it('rejects empty objects', () => {
    expect(() => jsonFromModelText('{}')).toThrow(/empty JSON/i);
  });

  it('accepts a filled object', () => {
    expect(jsonFromModelText('{"General Information":{"x":1}}')).toContain('General Information');
  });
});

describe('composeRunText', () => {
  it('wraps details for the agent', () => {
    const text = composeRunText(null, '{"a":1}');
    expect(text).toContain('Details');
    expect(text).toContain('{"a":1}');
  });
});
