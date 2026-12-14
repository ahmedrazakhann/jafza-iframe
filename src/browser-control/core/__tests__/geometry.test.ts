import { describe, expect, it } from 'vitest';
import { chainToTop, highlightContentQuad, nodeQuads } from '../geometry';
import type { CdpPort, FrameRecord } from '../ports';

const frames = [
  { frameId: 'main', sessionId: undefined, loaderId: 'l1', url: 'http://a.test/', depth: 0 },
  { frameId: 'child', parentFrameId: 'main', sessionId: 's1', loaderId: 'l2', url: 'http://b.test/', depth: 1 },
] as unknown as FrameRecord[];

/** A CDP whose only answers are the owner iframe of the child frame and that iframe's content quad. */
const cdpWith = (content: number[]) =>
  ({
    tabId: 1,
    send: async (_session: unknown, method: string) =>
      method === 'DOM.getFrameOwner' ? { backendNodeId: 7 } : { model: { content } },
    on: () => () => undefined,
  }) as unknown as CdpPort;
const viewport = async () => ({ width: 200, height: 100 });

describe('chainToTop: a point in an out-of-process frame, in the top-level viewport', () => {
  it('adds the iframe’s corner for an untransformed iframe', async () => {
    // Content box at (50, 30), 200 × 100.
    const steps = await chainToTop(
      cdpWith([50, 30, 250, 30, 250, 130, 50, 130]),
      frames,
      frames[1],
      { x: 20, y: 10 },
      viewport,
    );
    expect(steps[steps.length - 1].point).toEqual({ x: 70, y: 40 });
  });

  it('scales with a scaled iframe', async () => {
    // The same iframe drawn at half size.
    const steps = await chainToTop(
      cdpWith([50, 30, 150, 30, 150, 80, 50, 80]),
      frames,
      frames[1],
      { x: 20, y: 10 },
      viewport,
    );
    expect(steps[steps.length - 1].point).toEqual({ x: 60, y: 35 });
  });

  it('follows a rotated iframe', async () => {
    // Rotated a quarter turn clockwise about its top-left corner at (300, 30): the child's x axis runs down the page.
    const steps = await chainToTop(
      cdpWith([300, 30, 300, 230, 200, 230, 200, 30]),
      frames,
      frames[1],
      { x: 20, y: 10 },
      viewport,
    );
    expect(steps[steps.length - 1].point).toEqual({ x: 290, y: 50 });
  });
});

describe('highlightContentQuad: the box Chrome draws for a node', () => {
  it('reads the content path as a quad', () => {
    // Recorded from Overlay.getHighlightObjectForTest, Chrome 156: a field in an iframe under zoom 1.25.
    const highlight = {
      paths: [
        { path: ['M', 213, 99, 'L', 422, 99, 'L', 422, 135, 'L', 213, 135, 'Z'], name: 'content' },
        { path: ['M', 211, 97, 'L', 424, 97, 'L', 424, 137, 'L', 211, 137, 'Z'], name: 'border' },
      ],
    };
    expect(highlightContentQuad(highlight)).toEqual([213, 99, 422, 99, 422, 135, 213, 135]);
  });

  it('gives the bounds of a path of another shape, and null without a usable path', () => {
    const many = {
      paths: [{ name: 'content', path: ['M', 0, 0, 'L', 10, 0, 'L', 12, 5, 'L', 10, 10, 'L', 0, 10, 'Z'] }],
    };
    expect(highlightContentQuad(many)).toEqual([0, 0, 12, 0, 12, 10, 0, 10]);
    expect(highlightContentQuad({ paths: [] })).toBeNull();
    expect(
      highlightContentQuad({ paths: [{ name: 'content', path: ['M', 5, 5, 'L', 5, 5, 'L', 5, 5, 'L', 5, 5] }] }),
    ).toBeNull();
    expect(highlightContentQuad(null)).toBeNull();
  });
});

describe('nodeQuads: where a node is', () => {
  const sameProcess = [
    { frameId: 'main', sessionId: undefined, loaderId: 'l1', url: 'http://a.test/', depth: 0 },
    { frameId: 'inner', parentFrameId: 'main', sessionId: undefined, loaderId: 'l2', url: 'http://a.test/f', depth: 1 },
  ] as unknown as FrameRecord[];
  const drawn = [213, 99, 422, 99, 422, 135, 213, 135];
  const content = [170, 79, 337, 79, 337, 108, 170, 108];
  /** A CDP answering the highlight with `drawn` (or failing it) and the content quads with `content`. */
  const cdpFor = (highlight: boolean, calls: string[] = []) =>
    ({
      tabId: 1,
      send: async (_session: unknown, method: string) => {
        calls.push(method);
        if (method === 'DOM.pushNodesByBackendIdsToFrontend') return { nodeIds: [9] };
        if (method === 'Overlay.getHighlightObjectForTest') {
          if (!highlight) throw new Error("'Overlay.getHighlightObjectForTest' wasn't found");
          return {
            highlight: {
              paths: [{ name: 'content', path: ['M', 213, 99, 'L', 422, 99, 'L', 422, 135, 'L', 213, 135, 'Z'] }],
            },
          };
        }
        if (method === 'DOM.getContentQuads') return { quads: [content] };
        return {};
      },
      on: () => () => undefined,
    }) as unknown as CdpPort;

  it('takes the drawn box for a node in a frame nested in its session', async () => {
    expect(await nodeQuads(cdpFor(true), sameProcess, sameProcess[1], 4)).toEqual([drawn]);
  });

  it('falls back to the content quads when the highlight is not available', async () => {
    expect(await nodeQuads(cdpFor(false), sameProcess, sameProcess[1], 4)).toEqual([content]);
  });

  it('asks only for the content quads in a session root frame', async () => {
    const calls: string[] = [];
    expect(await nodeQuads(cdpFor(true, calls), sameProcess, sameProcess[0], 4)).toEqual([content]);
    expect(calls).toEqual(['DOM.getContentQuads']);
  });

  it('traces which command measured the node and what the other one would give', async () => {
    const lines: string[] = [];
    await nodeQuads(cdpFor(true), sameProcess, sameProcess[1], 4, l => lines.push(l));
    expect(lines).toEqual([
      'measure node 4 in iframe a.test/f (same-process iframe) → Overlay.getHighlightObjectForTest box 213,99 209×36 (DOM.getContentQuads would aim 68 px away, at 254,94 in 170,79 167×29: CSS zoom is on or above the iframe)',
    ]);
  });

  it('traces the fallback with the reason the highlight was not available', async () => {
    const lines: string[] = [];
    await nodeQuads(cdpFor(false), sameProcess, sameProcess[1], 4, l => lines.push(l));
    expect(lines[0]).toContain("unavailable (error: 'Overlay.getHighlightObjectForTest' wasn't found)");
    expect(lines[0]).toContain('fell back to DOM.getContentQuads box 170,79 167×29');
  });

  it('traces the content quads in a session root frame without asking for the highlight', async () => {
    const lines: string[] = [];
    const calls: string[] = [];
    await nodeQuads(cdpFor(true, calls), sameProcess, sameProcess[0], 4, l => lines.push(l));
    expect(lines).toEqual(['measure node 4 in the top page (session root) → DOM.getContentQuads box 170,79 167×29']);
    expect(calls).toEqual(['DOM.getContentQuads']);
  });
});
