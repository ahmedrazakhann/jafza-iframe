// A report of one capture for the host's log: what each tier found, how the refs split between them, and the outline
// that was printed. Read-only; the host sets the callback (SessionConfig.onPerception) and nothing here reaches the page.
import type { Capture } from './capture';
import type { Observation } from './observe';

export interface PerceptionReport {
  tabId: number;
  url: string;
  title: string;
  /** The tool-visible options of this capture. */
  mode: 'interactive' | 'all';
  window?: string;
  scoped: boolean;
  captureMs: number;
  status: 'complete' | 'partial';
  viewport: { scrollY: number; height: number; contentHeight: number } | null;
  /** Tier 1: the accessibility tree of each frame. */
  frames: Array<{ url: string; status: string; reason?: string; axNodes: number }>;
  /** Tier 2: the layout snapshot of each session; null when it was not captured. */
  layout: Array<{ session: string; documents: number; nodes: number }> | null;
  layoutError?: string;
  /** Refs printed, and how many came from the accessibility tree and from layout signals. */
  refs: { total: number; ax: number; layout: number };
  /** The refs only tier 2 found: controls with no accessibility role. */
  layoutRefs: Array<{ ref: string; line: string }>;
  notices: string[];
  /** The outline as printed (secret values are already masked in it). */
  outline: string;
}

export function perceptionReport(
  capture: Capture,
  observation: Observation,
  options: { mode: 'interactive' | 'all'; window?: string; scoped: boolean },
): PerceptionReport {
  const layoutRefs = observation.entries.filter(e => observation.shown.get(e.ref)?.source === 'layout');
  const v = capture.viewport;
  return {
    tabId: observation.tabId,
    url: observation.url,
    title: observation.title,
    mode: options.mode,
    ...(options.window ? { window: options.window } : {}),
    scoped: options.scoped,
    captureMs: observation.captureMs,
    status: observation.status,
    viewport: v
      ? { scrollY: Math.round(v.scrollY), height: Math.round(v.height), contentHeight: Math.round(v.contentHeight) }
      : null,
    frames: capture.frames.map(f => ({
      url: f.url,
      status: f.status,
      ...(f.reason ? { reason: f.reason } : {}),
      axNodes: f.nodes.length,
    })),
    layout: capture.layout
      ? Object.entries(capture.layout).map(([session, snapshot]) => ({
          session: session || 'root',
          documents: snapshot.documents.length,
          nodes: snapshot.documents.reduce((n, d) => n + (d.nodes.nodeName?.length ?? 0), 0),
        }))
      : null,
    ...(capture.layoutError ? { layoutError: capture.layoutError } : {}),
    refs: {
      total: observation.refs.length,
      ax: observation.refs.length - layoutRefs.length,
      layout: layoutRefs.length,
    },
    layoutRefs: layoutRefs.map(e => ({ ref: e.ref, line: e.line })),
    notices: observation.notices,
    outline: `${observation.header}\n${observation.body}`,
  };
}
