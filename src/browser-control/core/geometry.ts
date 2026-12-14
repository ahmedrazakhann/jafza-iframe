// Coordinates across frames. DOM.getContentQuads, DOM.getBoxModel and Input.dispatchMouseEvent use viewport
// coordinates of the session's root frame; DOM.getNodeForLocation takes document coordinates, so the session's scroll
// offset is added before every hit test (as measured in Chrome).
//
// For a node in a frame nested inside its session's root frame (a same-process iframe), DOM.getContentQuads and
// DOM.getBoxModel leave out CSS zoom set on the iframe element or above it: the quad is where the node would be
// without that zoom (measured in Chrome 156). The box Chrome draws for the node's DevTools highlight is right, and is
// the same as the content quad when nothing is zoomed, so `nodeQuads` takes that box for such nodes.
import type { CdpPort, FrameRecord, SessionId } from './ports';
import type { Trace } from './trace';
import { boxText, frameText, pointText } from './trace';

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type Quad = number[];

export function quadCenter(q: Quad): Point {
  return { x: (q[0] + q[2] + q[4] + q[6]) / 4, y: (q[1] + q[3] + q[5] + q[7]) / 4 };
}

export function quadArea(q: Quad): number {
  let area = 0;
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    area += q[i * 2] * q[j * 2 + 1] - q[j * 2] * q[i * 2 + 1];
  }
  return Math.abs(area) / 2;
}

export function quadBounds(q: Quad): Rect {
  const xs = [q[0], q[2], q[4], q[6]];
  const ys = [q[1], q[3], q[5], q[7]];
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

export async function scrollOffset(cdp: CdpPort, sessionId: SessionId): Promise<Point> {
  const m = await cdp.send<{ cssLayoutViewport: { pageX: number; pageY: number } }>(sessionId, 'Page.getLayoutMetrics');
  return { x: m.cssLayoutViewport.pageX, y: m.cssLayoutViewport.pageY };
}

/** Whether `frame` is nested inside its session's root frame, where the content quads leave out CSS zoom. */
function nestedInSession(frames: FrameRecord[], frame: FrameRecord): boolean {
  return frame.parentFrameId !== undefined && sessionRoot(frames, frame).frameId !== frame.frameId;
}

/**
 * The content box of a DevTools highlight (`Overlay.getHighlightObjectForTest`) as a quad: its "content" path,
 * ['M', x, y, 'L', x, y, 'L', x, y, 'L', x, y, 'Z'], in the order of a content quad. A path of another shape gives
 * its bounds. Null when there is no such path.
 */
export function highlightContentQuad(highlight: unknown): Quad | null {
  const paths = (highlight as { paths?: Array<{ path?: unknown[]; name?: string }> } | null)?.paths;
  const content = paths?.find(p => p.name === 'content') ?? paths?.[0];
  const numbers = content?.path?.filter((v): v is number => typeof v === 'number') ?? [];
  if (numbers.length < 8 || numbers.length % 2 !== 0) return null;
  const quad = numbers.length === 8 ? numbers : boundsQuad(numbers);
  return quadArea(quad) > 0 ? quad : null;
}

function boundsQuad(numbers: number[]): Quad {
  const xs = numbers.filter((_, i) => i % 2 === 0);
  const ys = numbers.filter((_, i) => i % 2 === 1);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  return [x0, y0, x1, y0, x1, y1, x0, y1];
}

/**
 * The box Chrome draws for the node's highlight, in viewport coordinates of the session's root frame; when there is
 * none, why not (for the trace).
 */
async function drawnQuad(
  cdp: CdpPort,
  sessionId: SessionId,
  backendNodeId: number,
): Promise<{ quad: Quad | null; why?: string }> {
  try {
    await cdp.send(sessionId, 'Overlay.enable');
    const push = () =>
      cdp.send<{ nodeIds: number[] }>(sessionId, 'DOM.pushNodesByBackendIdsToFrontend', {
        backendNodeIds: [backendNodeId],
      });
    // Node ids exist only once the session's document was requested; ask for it (no children) when it was not.
    let nodeIds = await push().then(
      r => r.nodeIds,
      () => null,
    );
    if (!nodeIds?.[0]) {
      await cdp.send(sessionId, 'DOM.getDocument', { depth: 0 });
      nodeIds = (await push()).nodeIds;
    }
    if (!nodeIds[0]) return { quad: null, why: 'the node has no DevTools node id' };
    const { highlight } = await cdp.send<{ highlight: unknown }>(sessionId, 'Overlay.getHighlightObjectForTest', {
      nodeId: nodeIds[0],
      includeDistance: false,
      includeStyle: false,
      showAccessibilityInfo: false,
    });
    const quad = highlightContentQuad(highlight);
    return quad ? { quad } : { quad: null, why: 'the highlight has no usable content box' };
  } catch (error) {
    return { quad: null, why: `error: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/**
 * A node's quads in viewport coordinates of its session's root frame. For a node in a frame nested in its session,
 * the box Chrome draws for it (see the top of this file); when that is not available, and for every other node, the
 * content quads. With a trace, says which command gave the box and what it returned; for a nested node it also asks
 * DOM.getContentQuads, so the log shows whether the two disagree (CSS zoom on or above the iframe).
 */
export async function nodeQuads(
  cdp: CdpPort,
  frames: FrameRecord[],
  frame: FrameRecord,
  backendNodeId: number,
  trace?: Trace,
): Promise<Quad[]> {
  const contentQuads = () =>
    cdp.send<{ quads: Quad[] }>(frame.sessionId, 'DOM.getContentQuads', { backendNodeId }).then(r => r.quads);
  const where = `node ${backendNodeId} in ${frameText(frame)}`;
  if (nestedInSession(frames, frame)) {
    const drawn = await drawnQuad(cdp, frame.sessionId, backendNodeId);
    if (drawn.quad) {
      if (trace) {
        const other = await contentQuads().then(
          q => q.find(x => quadArea(x) > 0),
          () => undefined,
        );
        // The highlight's content box leaves out padding and border, so the two are compared by their centres: the
        // click point.
        const offBy = other ? distance(quadCenter(other), quadCenter(drawn.quad)) : 0;
        const compare = !other
          ? 'DOM.getContentQuads gave no box'
          : offBy <= 1
            ? `DOM.getContentQuads gives the same click point, box ${boxText(other)}`
            : `DOM.getContentQuads would aim ${Math.round(offBy)} px away, at ${pointText(quadCenter(other))} in ${boxText(other)}: CSS zoom is on or above the iframe`;
        trace(
          `measure ${where} (same-process iframe) → Overlay.getHighlightObjectForTest box ${boxText(drawn.quad)} (${compare})`,
        );
      }
      return [drawn.quad];
    }
    const quads = await contentQuads();
    trace?.(
      `measure ${where} (same-process iframe) → Overlay.getHighlightObjectForTest unavailable (${drawn.why}); fell back to DOM.getContentQuads ${quadsText(quads)}`,
    );
    return quads;
  }
  const quads = await contentQuads();
  trace?.(
    `measure ${where} (${frame.parentFrameId ? 'own-process iframe' : 'session root'}) → DOM.getContentQuads ${quadsText(quads)}`,
  );
  return quads;
}

function quadsText(quads: Quad[]): string {
  const boxes = quads.filter(q => quadArea(q) > 0);
  if (!boxes.length) return 'no box';
  return boxes.length === 1 ? `box ${boxText(boxes[0])}` : `${boxes.length} boxes, first ${boxText(boxes[0])}`;
}

function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Hit test at a viewport point of the session's root frame. */
export async function nodeAtViewportPoint(
  cdp: CdpPort,
  sessionId: SessionId,
  p: Point,
): Promise<{ backendNodeId: number; frameId: string } | null> {
  const offset = await scrollOffset(cdp, sessionId);
  try {
    return await cdp.send<{ backendNodeId: number; frameId: string }>(sessionId, 'DOM.getNodeForLocation', {
      x: Math.round(p.x + offset.x),
      y: Math.round(p.y + offset.y),
      includeUserAgentShadowDOM: true,
      ignorePointerEventsNone: false,
    });
  } catch {
    return null;
  }
}

/** The frame whose session owns `frame` as its root: the nearest ancestor-or-self on a different session than its parent. */
export function sessionRoot(frames: FrameRecord[], frame: FrameRecord): FrameRecord {
  const byId = new Map(frames.map(f => [f.frameId, f]));
  let current = frame;
  for (;;) {
    const parent = current.parentFrameId ? byId.get(current.parentFrameId) : undefined;
    if (!parent || parent.sessionId !== current.sessionId) return current;
    current = parent;
  }
}

/** The viewport of a session's root frame in CSS pixels, scrollbars included (the probe's `viewport`). */
export type ViewportOf = (root: FrameRecord) => Promise<{ width: number; height: number }>;

export interface ChainStep {
  /** The session root frame the point is in at this level. */
  frame: FrameRecord;
  point: Point;
  /** The owner iframe element of `frame` in the parent session, when there is one. */
  owner?: { sessionId: SessionId; backendNodeId: number; frameId: string };
}

/**
 * Converts a viewport point of `frame`'s session up to the tab's top-level viewport, one process boundary at a time:
 * the owner iframe's content quad in the parent session, scaled by the child viewport's size.
 * `viewportOf` gives that size with the frame's scrollbars, which the iframe's content quad includes and the layout
 * viewport of `Page.getLayoutMetrics` does not. Returns every level, nearest first; the last point is top-level.
 */
export async function chainToTop(
  cdp: CdpPort,
  frames: FrameRecord[],
  frame: FrameRecord,
  point: Point,
  viewportOf: ViewportOf,
  trace?: Trace,
): Promise<ChainStep[]> {
  const byId = new Map(frames.map(f => [f.frameId, f]));
  const steps: ChainStep[] = [];
  let root = sessionRoot(frames, frame);
  let p = point;
  for (;;) {
    const parent = root.parentFrameId ? byId.get(root.parentFrameId) : undefined;
    if (!parent) {
      steps.push({ frame: root, point: p });
      return steps;
    }
    const { backendNodeId } = await cdp.send<{ backendNodeId: number }>(parent.sessionId, 'DOM.getFrameOwner', {
      frameId: root.frameId,
    });
    // The owner's content box as drawn: right when the owner itself is in a zoomed same-process frame.
    const nested = nestedInSession(frames, parent);
    const drawn = nested ? await drawnQuad(cdp, parent.sessionId, backendNodeId) : null;
    const content =
      drawn?.quad ??
      (await cdp.send<{ model: { content: Quad } }>(parent.sessionId, 'DOM.getBoxModel', { backendNodeId })).model
        .content;
    const how = drawn?.quad
      ? 'Overlay.getHighlightObjectForTest'
      : nested
        ? `DOM.getBoxModel (highlight unavailable: ${drawn?.why})`
        : 'DOM.getBoxModel';
    const viewport = await viewportOf(root);
    steps.push({
      frame: root,
      point: p,
      owner: { sessionId: parent.sessionId, backendNodeId, frameId: parent.frameId },
    });
    // The point's position in the child viewport, as fractions, placed on the owner's content quad (top-left,
    // top-right, bottom-right, bottom-left): right for a scaled or rotated iframe too.
    const c = content;
    const fx = p.x / Math.max(1, viewport.width);
    const fy = p.y / Math.max(1, viewport.height);
    const up = {
      x: c[0] + (c[2] - c[0]) * fx + (c[6] - c[0]) * fy,
      y: c[1] + (c[3] - c[1]) * fx + (c[7] - c[1]) * fy,
    };
    trace?.(
      `frame step: ${frameText(root)} (viewport ${Math.round(viewport.width)}×${Math.round(viewport.height)}) is iframe node ${backendNodeId} in ${frameText(parent)}, content box ${boxText(c)} by ${how}; point ${pointText(p)} → ${pointText(up)}`,
    );
    p = up;
    root = sessionRoot(frames, parent);
  }
}

/** A node's first quad, converted to top-level viewport coordinates (null when it has no box). */
export async function topLevelQuad(
  cdp: CdpPort,
  frames: FrameRecord[],
  frame: FrameRecord,
  backendNodeId: number,
  viewportOf: ViewportOf,
): Promise<Quad | null> {
  let quads: Quad[];
  try {
    quads = await nodeQuads(cdp, frames, frame, backendNodeId);
  } catch {
    return null;
  }
  const quad = quads.find(q => quadArea(q) > 0);
  if (!quad) return null;
  if (!frame.parentFrameId || sessionRoot(frames, frame).parentFrameId === undefined) return quad;
  const corners: Point[] = [0, 1, 2, 3].map(i => ({ x: quad[i * 2], y: quad[i * 2 + 1] }));
  const converted: number[] = [];
  for (const corner of corners) {
    const steps = await chainToTop(cdp, frames, frame, corner, viewportOf);
    const top = steps[steps.length - 1].point;
    converted.push(top.x, top.y);
  }
  return converted;
}
