import { afterEach, describe, expect, it, vi } from 'vitest';
import { AxiomShipper, axiomConfig } from '../axiom';
import type { LogEvent } from '@src/agent/run-log';

const config = { url: 'https://edge.example/v1/ingest/logs', dataset: 'logs', token: 'xaat-test-token' };
const event = (kind: string, extra: Record<string, unknown> = {}): LogEvent => ({
  _time: '2026-12-08T10:00:00.000Z',
  kind,
  run_id: 'r1',
  ...extra,
});

afterEach(() => vi.useRealTimers());

describe('axiom shipper', () => {
  it('has no config in a build that was not given one', () => {
    expect(axiomConfig()).toBeNull();
  });

  it('sends the end of a run at once, as a JSON array with the bearer token', async () => {
    const fetchFn = vi.fn(async () => new Response('{}', { status: 200 }));
    const shipper = new AxiomShipper(config, fetchFn as never);
    shipper.push(event('tool'));
    shipper.push(event('run_end'));
    await shipper.flush();
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(config.url);
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer xaat-test-token');
    const body = JSON.parse(init.body as string) as LogEvent[];
    expect(body.map(e => e.kind)).toEqual(['tool', 'run_end']);
    expect(body[0]).toMatchObject({ service: 'twenty-extension' });
    // The token goes in the header only, never into an event.
    expect(init.body as string).not.toContain('xaat-test-token');
  });

  it('waits for company, then sends what is waiting after the delay', async () => {
    vi.useFakeTimers();
    const fetchFn = vi.fn(async () => new Response('{}', { status: 200 }));
    const shipper = new AxiomShipper(config, fetchFn as never, { flushMs: 2_000 });
    shipper.push(event('model_request'));
    shipper.push(event('model_reply'));
    expect(fetchFn).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(JSON.parse((fetchFn.mock.calls[0] as unknown as [string, RequestInit])[1].body as string)).toHaveLength(2);
  });

  it('cuts requests by event count and by size, keeping the order', async () => {
    const fetchFn = vi.fn(async () => new Response('{}', { status: 200 }));
    const shipper = new AxiomShipper(config, fetchFn as never, { maxBatch: 2, maxChars: 1_000_000 });
    for (let i = 0; i < 5; i++) shipper.push(event('tool', { n: i }));
    await shipper.flush();
    const sizes = fetchFn.mock.calls.map(
      c => (JSON.parse((c as unknown as [string, RequestInit])[1].body as string) as LogEvent[]).length,
    );
    expect(sizes).toEqual([2, 2, 1]);

    const bySize = vi.fn(async () => new Response('{}', { status: 200 }));
    const big = new AxiomShipper(config, bySize as never, { maxBatch: 100, maxChars: 300 });
    big.push(event('tool', { text: 'x'.repeat(200) }));
    big.push(event('tool', { text: 'y'.repeat(200) }));
    await big.flush();
    expect(bySize).toHaveBeenCalledTimes(2);
  });

  it('warns once and drops the batch when Axiom refuses or the network fails, without throwing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(new Response('no', { status: 401 }))
      .mockRejectedValueOnce(new Error('offline'));
    const shipper = new AxiomShipper(config, fetchFn as never);
    shipper.push(event('run_end'));
    await shipper.flush();
    shipper.push(event('run_end'));
    await expect(shipper.flush()).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('HTTP 401');
    expect(String(warn.mock.calls[0][0])).not.toContain('xaat-test-token');
    warn.mockRestore();
  });

  it('keeps at most maxBuffer waiting events, dropping the oldest', async () => {
    vi.useFakeTimers();
    const fetchFn = vi.fn(async () => new Response('{}', { status: 200 }));
    const shipper = new AxiomShipper(config, fetchFn as never, { maxBuffer: 3, maxBatch: 100 });
    for (let i = 0; i < 6; i++) shipper.push(event('tool', { n: i }));
    await shipper.flush();
    const body = JSON.parse(
      (fetchFn.mock.calls[0] as unknown as [string, RequestInit])[1].body as string,
    ) as LogEvent[];
    expect(body.map(e => e.n)).toEqual([3, 4, 5]);
  });
});
