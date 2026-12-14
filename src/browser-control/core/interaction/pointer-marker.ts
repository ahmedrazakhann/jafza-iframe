// The pointer marker, a developer aid the host turns on: after the actionability checks of an element command, Chrome's
// own debugger overlay shows where the target really is and where the layer aims. The overlay is drawn by the browser
// above the page, not put into it: the page does not change, hit tests do not see it, and input goes through it.
// One overlay shows one highlight at a time, so the marks take turns: the target's box (green), the element the layer
// found at the point when it was covered (orange), then the click point (red), twice, then they go away.
import type { ToolContext } from '../controller';
import type { Point } from '../geometry';
import type { CdpPort, SessionId } from '../ports';

/** What the checks found, filled as they run. */
export interface AimMark {
  /** The click point in the tab's top-level viewport. */
  point?: Point;
  /** The element the hit test found at the point instead of the target. */
  covering?: { sessionId: SessionId; backendNodeId: number };
}

interface Target {
  frame: { sessionId: SessionId };
  record: { backendNodeId: number };
}

type Rgba = { r: number; g: number; b: number; a: number };

const GREEN: Rgba = { r: 34, g: 197, b: 94, a: 0.3 };
const GREEN_LINE: Rgba = { r: 22, g: 163, b: 74, a: 1 };
const ORANGE: Rgba = { r: 249, g: 115, b: 22, a: 0.3 };
const ORANGE_LINE: Rgba = { r: 234, g: 88, b: 12, a: 1 };
const RED: Rgba = { r: 239, g: 68, b: 68, a: 0.85 };
const RED_LINE: Rgba = { r: 127, g: 29, b: 29, a: 1 };

/** How long each mark is shown, and the side of the click point's square, in CSS pixels. */
export const MARK_MS = 700;
const POINT_SIZE = 12;
const ROUNDS = 2;

/** The marks still to show, per tab: a new command or a screenshot cancels them. */
const pending = new Map<number, { timers: ReturnType<typeof setTimeout>[]; sessions: Set<SessionId> }>();

function boxConfig(fill: Rgba, line: Rgba) {
  return { contentColor: fill, paddingColor: fill, borderColor: line, showInfo: false };
}

async function draw(cdp: CdpPort, sessionId: SessionId, method: string, params: object): Promise<void> {
  // The overlay needs its domain on in that session; enabling it again is harmless.
  await cdp.send(sessionId, 'Overlay.enable').catch(() => undefined);
  await cdp.send(sessionId, method, params).catch(() => undefined);
}

function cancel(tabId: number): Set<SessionId> {
  const was = pending.get(tabId);
  pending.delete(tabId);
  if (!was) return new Set();
  for (const timer of was.timers) clearTimeout(timer);
  return was.sessions;
}

/** Removes the marks of the tab now, in every session they were drawn in. */
export async function hideAim(ctx: ToolContext): Promise<void> {
  if (ctx.tabId === null || !pending.has(ctx.tabId)) return;
  const sessions = cancel(ctx.tabId);
  const { cdp } = await ctx.attach();
  await Promise.all([...sessions].map(s => cdp.send(s, 'Overlay.hideHighlight').catch(() => undefined)));
}

/** Shows the marks for one command in the background; never waits and never fails the command. */
export function showAim(ctx: ToolContext, target: Target, mark: AimMark): void {
  if (ctx.tabId === null || !ctx.session.hooks.markPointer?.()) return;
  const tabId = ctx.tabId;
  void (async () => {
    const before = cancel(tabId);
    const { cdp } = await ctx.attach();
    const targetSession = target.frame.sessionId;
    // The click point is in top-level coordinates, so it is drawn by the top frame's overlay.
    const topSession: SessionId = undefined;
    const steps: Array<{ sessionId: SessionId; method: string; params: object }> = [
      {
        sessionId: targetSession,
        method: 'Overlay.highlightNode',
        params: { backendNodeId: target.record.backendNodeId, highlightConfig: boxConfig(GREEN, GREEN_LINE) },
      },
    ];
    if (mark.covering) {
      steps.push({
        sessionId: mark.covering.sessionId,
        method: 'Overlay.highlightNode',
        params: { backendNodeId: mark.covering.backendNodeId, highlightConfig: boxConfig(ORANGE, ORANGE_LINE) },
      });
    }
    if (mark.point) {
      steps.push({
        sessionId: topSession,
        method: 'Overlay.highlightRect',
        params: {
          x: Math.round(mark.point.x - POINT_SIZE / 2),
          y: Math.round(mark.point.y - POINT_SIZE / 2),
          width: POINT_SIZE,
          height: POINT_SIZE,
          color: RED,
          outlineColor: RED_LINE,
        },
      });
    }
    const sessions = new Set<SessionId>([...before, ...steps.map(s => s.sessionId)]);
    const entry = { timers: [] as ReturnType<typeof setTimeout>[], sessions };
    pending.set(tabId, entry);
    // Marks left from the previous command go first, in sessions this one may not draw in.
    await Promise.all([...before].map(s => cdp.send(s, 'Overlay.hideHighlight').catch(() => undefined)));
    const sequence = Array.from({ length: ROUNDS }, () => steps).flat();
    sequence.forEach((step, i) => {
      entry.timers.push(
        setTimeout(() => {
          // In another session the previous mark stays up unless it is hidden.
          const previous = i > 0 ? sequence[i - 1].sessionId : step.sessionId;
          if (previous !== step.sessionId) void cdp.send(previous, 'Overlay.hideHighlight').catch(() => undefined);
          void draw(cdp, step.sessionId, step.method, step.params);
        }, i * MARK_MS),
      );
    });
    entry.timers.push(
      setTimeout(() => {
        if (pending.get(tabId) !== entry) return;
        pending.delete(tabId);
        for (const s of sessions) void cdp.send(s, 'Overlay.hideHighlight').catch(() => undefined);
      }, sequence.length * MARK_MS),
    );
  })().catch(() => undefined);
}
