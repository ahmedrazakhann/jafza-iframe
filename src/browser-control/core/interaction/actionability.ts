// Actionability: Playwright's checks, done with CDP, with the hit test repeated up the frame chain.
// Every retry happens here, before anything is dispatched.
import { LayerError } from '../../protocol/errors';
import type { ProbeState, HitVerdict } from '../../probe';
import type { ToolContext } from '../controller';
import { checkCancelled } from '../controller';
import type { FrameRecord } from '../ports';
import { NodeArg } from '../probe-client';
import type { ChainStep, Point, Quad } from '../geometry';
import {
  chainToTop,
  nodeAtViewportPoint,
  nodeQuads,
  quadArea,
  quadBounds,
  quadCenter,
  scrollOffset,
  sessionRoot,
} from '../geometry';
import type { AXNode } from '../perception/ax';
import { cleanText } from '../perception/ax';
import { assertAsShown } from './resolve';
import type { AimMark } from './pointer-marker';
import { showAim } from './pointer-marker';
import type { ResolvedTarget } from './resolve';
import { quote } from '../text';
import type { Trace } from '../trace';
import { boxText, frameText, pointText, traceOf } from '../trace';

/** The budget: 5 s; re-check at 0, 20, 100, 100, 500 ms, then every 500 ms. */
export const ACTIONABILITY_BUDGET_MS = 5_000;
const SCHEDULE = [0, 20, 100, 100, 500];
/**
 * A point outside the viewport after the scroll is geometry, not something a page settles into: the checks repeat for
 * this long (a scroll or an animation may still be running), then the error goes back to the agent at once.
 */
export const OUTSIDE_VIEWPORT_BUDGET_MS = 1_000;
const STABLE_GAP_MS = 50;
const STABLE_TOLERANCE_PX = 2;

export interface Needs {
  /** Pointer actions need the hit test; text actions need an editable target. */
  pointer: boolean;
  editable?: boolean;
  budgetMs?: number;
  /**
   * For hover and scroll: a control inside the target may be at the point. The pointer only moves or turns the
   * wheel there, which activates nothing, so the rule against nested controls (made for clicks) does not apply.
   */
  overControls?: boolean;
}

export interface Actionable {
  /** Top-level viewport point: what is checked at every level is what is clicked. */
  point: Point;
  /** The same point in the target's session root viewport. */
  localPoint: Point;
  chain: ChainStep[];
  quad: Quad;
  state: ProbeState;
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const TERMINAL = new Set(['NODE_DETACHED', 'TARGET_CHANGED', 'NOT_INTERACTABLE', 'FRAME_DETACHED', 'STALE_DOCUMENT']);

export async function waitForActionable(ctx: ToolContext, target: ResolvedTarget, needs: Needs): Promise<Actionable> {
  const budget = needs.budgetMs ?? ACTIONABILITY_BUDGET_MS;
  const start = performance.now();
  let attempt = 0;
  // What the last attempt found, for the pointer marker: shown once, when the checks pass or give up.
  const mark: AimMark = {};
  // The trace: the lines of the latest attempt and the errors of the earlier ones, written once at the end.
  const trace = traceOf(ctx);
  let lines: string[] = [];
  const earlier: string[] = [];
  const report = (outcome: string) => {
    if (!trace) return;
    const ms = Math.round(performance.now() - start);
    const head = `aim at ${target.description} (${needs.pointer ? 'pointer' : 'no pointer'}): ${outcome} after ${attempt + 1} attempt${attempt ? 's' : ''}, ${ms} ms`;
    const before = earlier.length ? [`earlier attempts: ${countOf(earlier)}`] : [];
    trace([head, ...before, ...lines].join('\n  '));
  };
  for (;;) {
    checkCancelled(ctx);
    lines = [];
    const note: Trace | undefined = trace ? line => lines.push(line) : undefined;
    try {
      mark.covering = undefined;
      const actionable = await checkOnce(ctx, target, needs, mark, note);
      // The hit test accepted what it found (the target or a part of it): nothing covers the target.
      mark.covering = undefined;
      showAim(ctx, target, mark);
      report('ready');
      return actionable;
    } catch (error) {
      const code = error instanceof LayerError ? error.code : 'ERROR';
      lines.push(`→ ${code}: ${error instanceof Error ? error.message : String(error)}`);
      if (!(error instanceof LayerError) || TERMINAL.has(error.code) || nestedHit(error)) {
        showAim(ctx, target, mark);
        report(`failed ${code}`);
        throw error;
      }
      const wait = SCHEDULE[Math.min(attempt + 1, SCHEDULE.length - 1)];
      const limit = outsideViewport(error) ? Math.min(budget, OUTSIDE_VIEWPORT_BUDGET_MS) : budget;
      if (performance.now() - start + wait > limit) {
        showAim(ctx, target, mark);
        report(`gave up with ${code}`);
        throw error;
      }
      earlier.push(code);
      attempt++;
      await sleep(wait);
    }
  }
}

/** "OBSCURED ×3, NOT_STABLE ×1": the codes, counted, in the order they first came. */
function countOf(codes: string[]): string {
  const counts = new Map<string, number>();
  for (const c of codes) counts.set(c, (counts.get(c) ?? 0) + 1);
  return [...counts].map(([c, n]) => `${c} ×${n}`).join(', ');
}

/** A control inside the target is at its click point: part of the page's structure, not something to wait out. */
function nestedHit(error: LayerError): boolean {
  return error.code === 'OBSCURED' && (error.details as { kind?: string } | undefined)?.kind === 'nested';
}

/** The click point is outside the visible part of the page, though the element was scrolled to. */
function outsideViewport(error: LayerError): boolean {
  return error.code === 'NOT_VISIBLE' && (error.details as { kind?: string } | undefined)?.kind === 'viewport';
}

async function scrollIntoView(ctx: ToolContext, target: ResolvedTarget): Promise<void> {
  const { cdp } = await ctx.attach();
  await cdp
    .send(target.frame.sessionId, 'DOM.scrollIntoViewIfNeeded', { backendNodeId: target.record.backendNodeId })
    .catch(() => undefined);
  // An out-of-process frame scrolls only its own document; bring each owner iframe into view in its parent too.
  const byId = new Map(target.frames.map(f => [f.frameId, f]));
  let root = sessionRoot(target.frames, target.frame);
  while (root.parentFrameId) {
    const parent = byId.get(root.parentFrameId);
    if (!parent) break;
    try {
      const { backendNodeId } = await cdp.send<{ backendNodeId: number }>(parent.sessionId, 'DOM.getFrameOwner', {
        frameId: root.frameId,
      });
      await cdp.send(parent.sessionId, 'DOM.scrollIntoViewIfNeeded', { backendNodeId });
    } catch {
      // The frame is going away; the checks below report it.
    }
    root = sessionRoot(target.frames, parent);
  }
}

async function firstQuad(ctx: ToolContext, target: ResolvedTarget, note?: Trace): Promise<Quad | null> {
  const { cdp } = await ctx.attach();
  try {
    const quads = await nodeQuads(cdp, target.frames, target.frame, target.record.backendNodeId, note);
    return quads.find(q => quadArea(q) > 0) ?? null;
  } catch (error) {
    note?.(`measure failed: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

async function checkOnce(
  ctx: ToolContext,
  target: ResolvedTarget,
  needs: Needs,
  mark: AimMark,
  note?: Trace,
): Promise<Actionable> {
  const probe = ctx.tab().probe!;
  const name = target.description;
  const state = await probe.call<ProbeState>(target.frame, target.objectId, 'state');
  note?.(
    `state: node ${target.record.backendNodeId} in ${frameText(target.frame)}; ${state.visible ? 'visible' : 'not visible'}, ${state.enabled ? 'enabled' : 'disabled'}${needs.editable ? `, ${state.editable ? 'editable' : 'not editable'}` : ''}${state.type ? `, type ${state.type}` : ''}`,
  );
  if (!state.connected) throw new LayerError('NODE_DETACHED', `${name} is no longer in the page`);
  await scrollIntoView(ctx, target);
  if (!state.enabled) throw new LayerError('DISABLED', `${name} is disabled`);
  if (needs.editable && !state.editable) throw new LayerError('NOT_EDITABLE', `${name} does not accept text`);
  let quad = state.visible ? await firstQuad(ctx, target) : null;
  // A hidden native checkbox or radio is clicked through its visible label, at a point off any link or control
  // inside the label.
  const viaLabel = !quad && needs.pointer && (state.type === 'checkbox' || state.type === 'radio');
  // Measured twice for the stability check; the trace keeps the second measurement, the one that is clicked.
  const pointOf = async (trace?: Trace): Promise<{ quad: Quad; point: Point } | null> => {
    if (!viaLabel) {
      const q = await firstQuad(ctx, target, trace);
      return q ? { quad: q, point: quadCenter(q) } : null;
    }
    return labelPoint(ctx, target, trace);
  };
  if (!state.visible && !viaLabel) throw new LayerError('NOT_VISIBLE', `${name} is not visible`);
  const first = await pointOf();
  if (!first)
    throw new LayerError(
      'NOT_VISIBLE',
      viaLabel ? `${name} is hidden and has no label to click` : `${name} has no box on the page`,
    );
  quad = first.quad;
  await sleep(STABLE_GAP_MS);
  const second = await pointOf(note);
  const again = second?.quad;
  const a = first.point;
  const b = second ? second.point : null;
  if (!b || Math.abs(a.x - b.x) > STABLE_TOLERANCE_PX || Math.abs(a.y - b.y) > STABLE_TOLERANCE_PX) {
    note?.(`stability: first point ${pointText(a)}, then ${b ? pointText(b) : 'no box'}`);
    throw new LayerError('NOT_STABLE', `${name} is moving`);
  }
  note?.(
    `click point ${pointText(b)}${viaLabel ? ' on its label' : ''} (centre of ${boxText(again!)}) in the viewport of ${frameText(sessionRoot(target.frames, target.frame))}`,
  );
  const { cdp } = await ctx.attach();
  const chain = await chainToTop(cdp, target.frames, target.frame, b, root => probe.callGlobal(root, 'viewport'), note);
  const top = chain[chain.length - 1].point;
  mark.point = top;
  const metrics = await cdp.send<{ cssLayoutViewport: { clientWidth: number; clientHeight: number } }>(
    undefined,
    'Page.getLayoutMetrics',
  );
  note?.(
    `top-level point ${pointText(top)} in a visible part of ${metrics.cssLayoutViewport.clientWidth}×${metrics.cssLayoutViewport.clientHeight}`,
  );
  if (
    top.x < 0 ||
    top.y < 0 ||
    top.x >= metrics.cssLayoutViewport.clientWidth ||
    top.y >= metrics.cssLayoutViewport.clientHeight
  ) {
    const { clientWidth: w, clientHeight: h } = metrics.cssLayoutViewport;
    throw new LayerError(
      'NOT_VISIBLE',
      `${name} is outside the visible part of the page (its click point is at ${Math.round(top.x)},${Math.round(top.y)}; the visible part is ${w}×${h})`,
      { details: { kind: 'viewport' } },
    );
  }
  if (needs.pointer) await hitTest(ctx, target, b, chain, !!needs.overControls, mark, note);
  // The wait above can last seconds, and it scrolls: the element that is now actionable must still be the one the
  // session was shown. A node hidden when it was resolved had nothing to compare until now.
  await assertAsShown(ctx, target, { context: true });
  return { point: top, localPoint: b, chain, quad: again!, state };
}

/**
 * Where the target, the click point and the covering element are, for the message of a "covered" error: it shows
 * whether the covering element really sits over the target or the point was worked out in the wrong place.
 */
async function geometryNote(
  ctx: ToolContext,
  target: ResolvedTarget,
  hit: { backendNodeId: number; frameId: string },
  local: Point,
): Promise<string> {
  try {
    const { cdp } = await ctx.attach();
    const offset = await scrollOffset(cdp, target.frame.sessionId);
    const box = async (frame: FrameRecord, backendNodeId: number): Promise<string> => {
      const quads = await nodeQuads(cdp, target.frames, frame, backendNodeId);
      const quad = quads.find(q => quadArea(q) > 0);
      if (!quad) return 'no box';
      const b = quadBounds(quad);
      return `${Math.round(b.x)},${Math.round(b.y)} ${Math.round(b.width)}×${Math.round(b.height)}`;
    };
    const mine = await box(target.frame, target.record.backendNodeId);
    const hitFrame = target.frames.find(f => f.frameId === hit.frameId) ?? target.frame;
    const theirs = await box(hitFrame, hit.backendNodeId);
    return ` [click point ${Math.round(local.x)},${Math.round(local.y)}; page scrolled ${Math.round(offset.x)},${Math.round(offset.y)}; target box ${mine}; covering box ${theirs}]`;
  } catch {
    return '';
  }
}

/** The receives-events check: in the target's session, then at every process boundary up to the top. */
async function hitTest(
  ctx: ToolContext,
  target: ResolvedTarget,
  local: Point,
  chain: ChainStep[],
  overControls: boolean,
  mark: AimMark,
  note?: Trace,
): Promise<void> {
  const { cdp } = await ctx.attach();
  const probe = ctx.tab().probe!;
  const sessionId = target.frame.sessionId;
  const hit = await nodeAtViewportPoint(cdp, sessionId, local);
  note?.(
    `hit test DOM.getNodeForLocation at ${pointText(local)} → ${hit ? `node ${hit.backendNodeId}${hit.backendNodeId === target.record.backendNodeId ? ' (the target)' : ''}${hit.frameId !== target.frame.frameId ? ` in another frame ${hit.frameId}` : ''}` : 'nothing'}`,
  );
  if (!hit) throw new LayerError('NOT_VISIBLE', `Nothing is at the click point of ${target.description}`);
  const hitFrame = target.frames.find(f => f.frameId === hit.frameId);
  // Kept for the pointer marker; it is cleared again when the hit test accepts the node.
  if (hit.backendNodeId !== target.record.backendNodeId) {
    mark.covering = { sessionId: (hitFrame ?? target.frame).sessionId, backendNodeId: hit.backendNodeId };
  }
  if (hit.frameId === target.frame.frameId) {
    const hitObject = await probe.resolve(target.frame, hit.backendNodeId);
    try {
      const verdict = await probe.call<HitVerdict>(target.frame, target.objectId, 'hitAccepts', new NodeArg(hitObject));
      note?.(`hit verdict: ${verdict.accepted ? 'accepted' : 'refused'}${verdict.kind ? ` (${verdict.kind})` : ''}`);
      if (!verdict.accepted && !(overControls && verdict.kind === 'nested')) {
        const covering = await nameCovering(ctx, target.frame, hit.backendNodeId);
        if (verdict.kind === 'nested') {
          // A separate control inside the target (a "Pay" button inside a clickable card) would take the click,
          // and it was not what was classified.
          throw new LayerError(
            'OBSCURED',
            `The click point of ${target.description} is on ${covering}, a separate control inside it, which would take the click.`,
            {
              details: { covering, kind: verdict.kind },
              hint: 'A control inside the target is at its centre. Act on that control by its own ref if that is what you mean, or choose another element.',
            },
          );
        }
        const message =
          verdict.kind === 'ancestor'
            ? `${target.description} does not take pointer events; its container ${covering} would receive the click.`
            : `${target.description} is covered by ${covering} at its click point.${await geometryNote(ctx, target, hit, local)}`;
        throw new LayerError('OBSCURED', message, { details: { covering, kind: verdict.kind } });
      }
    } finally {
      await probe.release(target.frame, hitObject);
    }
  } else {
    const covering = hitFrame
      ? await nameCovering(ctx, hitFrame, hit.backendNodeId)
      : `an element in frame ${hit.frameId}`;
    throw new LayerError('OBSCURED', `${target.description} is covered by ${covering} at its click point.`, {
      details: { covering },
    });
  }
  // Up the chain: in each parent session, the converted point must hit the owner iframe element itself.
  for (let i = 0; i < chain.length - 1; i++) {
    const owner = chain[i].owner!;
    const point = chain[i + 1].point;
    const up = await nodeAtViewportPoint(cdp, owner.sessionId, point);
    note?.(
      `hit test level ${i + 1} at ${pointText(point)} → ${up ? `node ${up.backendNodeId}` : 'nothing'} (owner iframe is node ${owner.backendNodeId}: ${up && up.backendNodeId === owner.backendNodeId ? 'ok' : 'not it'})`,
    );
    if (up && up.backendNodeId === owner.backendNodeId) continue;
    const frame = up ? target.frames.find(f => f.frameId === up.frameId) : undefined;
    const covering = up && frame ? await nameCovering(ctx, frame, up.backendNodeId) : 'nothing (outside the page)';
    const where = frame && frame.parentFrameId ? ` in frame ${quote(frame.url)}` : ' in the page';
    throw new LayerError('OBSCURED', `${target.description} is covered by ${covering}${where} at its click point.`, {
      details: { covering, level: i + 1 },
    });
  }
}

/**
 * Names the element at a point for a message: the nearest element with an accessibility role and name, its ref when
 * it has one, and the element itself (tag, id, classes, text).
 */
/** The click point of a hidden checkbox or radio on its label, in the session root's viewport. */
async function labelPoint(
  ctx: ToolContext,
  target: ResolvedTarget,
  note?: Trace,
): Promise<{ quad: Quad; point: Point } | null> {
  const probe = ctx.tab().probe!;
  const fractions = await probe.call<{ fx: number; fy: number } | null>(target.frame, target.objectId, 'labelPoint');
  if (!fractions) return null;
  const label = await probe.callForNode(target.frame, target.objectId, 'labelFor');
  if (label === null) return null;
  const { cdp } = await ctx.attach();
  const quads = await nodeQuads(cdp, target.frames, target.frame, label, note);
  const quad = quads.find(q => quadArea(q) > 0);
  if (!quad) return null;
  const b = quad;
  // Bilinear position inside the quad, so the point follows a transformed label too.
  const top = { x: b[0] + (b[2] - b[0]) * fractions.fx, y: b[1] + (b[3] - b[1]) * fractions.fx };
  const bottom = { x: b[6] + (b[4] - b[6]) * fractions.fx, y: b[7] + (b[5] - b[7]) * fractions.fx };
  return {
    quad,
    point: { x: top.x + (bottom.x - top.x) * fractions.fy, y: top.y + (bottom.y - top.y) * fractions.fy },
  };
}

export async function nameCovering(ctx: ToolContext, frame: FrameRecord, backendNodeId: number): Promise<string> {
  const { cdp } = await ctx.attach();
  const probe = ctx.tab().probe!;
  let element = `node ${backendNodeId}`;
  try {
    const objectId = await probe.resolve(frame, backendNodeId);
    element = await probe.call<string>(frame, objectId, 'describe');
    await probe.release(frame, objectId);
  } catch {
    // Described by its ID only.
  }
  try {
    const { nodes } = await cdp.send<{ nodes: AXNode[] }>(frame.sessionId, 'Accessibility.getPartialAXTree', {
      backendNodeId,
      fetchRelatives: true,
    });
    const byId = new Map(nodes.map(n => [n.nodeId, n]));
    let node = nodes.find(n => n.backendDOMNodeId === backendNodeId);
    while (node) {
      const role = typeof node.role?.value === 'string' ? node.role.value : '';
      const name = cleanText(typeof node.name?.value === 'string' ? node.name.value : '');
      const ref = node.backendDOMNodeId
        ? ctx.controller.registry.findLive(ctx.tab().tabId, frame.frameId, frame.loaderId, node.backendDOMNodeId)
        : undefined;
      if (role === 'RootWebArea' || role === 'WebArea') break;
      if (!node.ignored && (ref || (name && !['generic', 'none', 'StaticText', 'paragraph'].includes(role)))) {
        return `${ref ? `[${ref.ref}] ` : ''}${role}${name ? ` ${quote(name, 60)}` : ''} (${quote(element, 80)})`;
      }
      node = node.parentId ? byId.get(node.parentId) : undefined;
    }
  } catch {
    // No accessibility information; the element description stands alone.
  }
  return element;
}
