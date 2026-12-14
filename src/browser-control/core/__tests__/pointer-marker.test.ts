import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hideAim, MARK_MS, showAim } from '../interaction/pointer-marker';
import type { ToolContext } from '../controller';

/** A tool context whose CDP records every call, with the marker switched on or off. */
function contextWith(on: boolean) {
  const calls: Array<{ session: unknown; method: string; params?: Record<string, unknown> }> = [];
  const cdp = {
    tabId: 1,
    send: async (session: unknown, method: string, params?: Record<string, unknown>) => {
      calls.push({ session, method, params });
      return {};
    },
    on: () => () => undefined,
  };
  const ctx = {
    tabId: 1,
    session: { hooks: { markPointer: () => on } },
    attach: async () => ({ cdp }),
  } as unknown as ToolContext;
  const drawn = () => calls.filter(c => c.method !== 'Overlay.enable');
  return { ctx, calls, drawn };
}

const target = { frame: { sessionId: 'frame-session' }, record: { backendNodeId: 42 } };

describe('pointer marker', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
  });

  it('draws nothing when the host has not turned it on', async () => {
    const { ctx, calls } = contextWith(false);
    showAim(ctx, target, { point: { x: 100, y: 50 } });
    await vi.runAllTimersAsync();
    expect(calls).toEqual([]);
  });

  it('shows the target, the covering element and the click point in turn, twice, then hides them', async () => {
    const { ctx, drawn } = contextWith(true);
    showAim(ctx, target, {
      point: { x: 100, y: 50 },
      covering: { sessionId: 'frame-session', backendNodeId: 7 },
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(drawn()[0]).toMatchObject({
      session: 'frame-session',
      method: 'Overlay.highlightNode',
      params: { backendNodeId: 42 },
    });
    await vi.advanceTimersByTimeAsync(MARK_MS);
    expect(drawn().at(-1)).toMatchObject({ method: 'Overlay.highlightNode', params: { backendNodeId: 7 } });
    await vi.advanceTimersByTimeAsync(MARK_MS);
    // The point is in top-level coordinates, so the top frame's overlay draws it, centred on the point.
    const point = drawn().filter(c => c.method === 'Overlay.highlightRect');
    expect(point.at(-1)).toMatchObject({ session: undefined, params: { x: 94, y: 44, width: 12, height: 12 } });
    await vi.runAllTimersAsync();
    const methods = drawn().map(c => c.method);
    expect(methods.filter(m => m === 'Overlay.highlightNode')).toHaveLength(4);
    expect(methods.filter(m => m === 'Overlay.highlightRect')).toHaveLength(2);
    expect(methods.at(-1)).toBe('Overlay.hideHighlight');
  });

  it('stops and hides the marks for a screenshot', async () => {
    const { ctx, drawn } = contextWith(true);
    showAim(ctx, target, { point: { x: 10, y: 10 } });
    await vi.advanceTimersByTimeAsync(0);
    await hideAim(ctx);
    const count = drawn().length;
    expect(drawn().at(-1)?.method).toBe('Overlay.hideHighlight');
    await vi.runAllTimersAsync();
    expect(drawn()).toHaveLength(count);
  });
});
