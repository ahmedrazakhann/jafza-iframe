import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RefRegistry } from '../refs';
import type { Capture } from '../perception/capture';
import { buildObservation } from '../perception/observe';
import { perceptionReport } from '../perception/report';

const deep = JSON.parse(readFileSync(`${__dirname}/payloads/d-deep.capture.json`, 'utf8')) as Capture;
const options = { mode: 'all' as const, window: 'near', scoped: false };

describe('perception report', () => {
  const observation = buildObservation(deep, new RefRegistry('e'), { mode: 'all', budget: 30_000 });
  const report = perceptionReport(deep, observation, options);

  it('says what each tier found', () => {
    expect(report.frames[0]).toMatchObject({ status: 'captured', axNodes: deep.frames[0].nodes.length });
    expect(report.layout?.[0].nodes).toBeGreaterThan(0);
    expect(report.status).toBe(observation.status);
  });

  it('splits the refs between the tiers and lists the ones only layout found', () => {
    expect(report.refs.total).toBe(observation.refs.length);
    expect(report.refs.ax + report.refs.layout).toBe(report.refs.total);
    expect(report.layoutRefs.some(r => r.line.includes('Bottom button'))).toBe(true);
    expect(report.outline).toContain(observation.body);
  });

  it('reports a missing layout snapshot', () => {
    const bare = { ...deep, layout: undefined, layoutError: 'the layout snapshot failed' };
    const o = buildObservation(bare, new RefRegistry('e'), { mode: 'all', budget: 30_000 });
    const r = perceptionReport(bare, o, options);
    expect(r.layout).toBeNull();
    expect(r.layoutError).toBe('the layout snapshot failed');
    expect(r.refs.layout).toBe(0);
  });
});
