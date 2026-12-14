// The aim trace: how an element command found where to act, for the host's log (SessionConfig.onTrace). It names each
// CDP command that measured the target, the box it returned, the point at each frame level and what the hit test found
// there, so a failed click on a live site can be read from the log alone. Tracing only reports: it never changes what
// is measured or dispatched.
import type { ToolContext } from './controller';
import type { FrameRecord } from './ports';
import type { Point, Quad } from './geometry';

/** Takes one line of the trace. */
export type Trace = (line: string) => void;

/** The session's trace hook, or undefined when the host set none. An error the hook throws is ignored. */
export function traceOf(ctx: ToolContext): Trace | undefined {
  const hook = ctx.session.hooks.onTrace;
  if (!hook) return undefined;
  return text => {
    try {
      hook(text);
    } catch {
      // The log is the host's; it never stops a command.
    }
  };
}

const r = (n: number) => Math.round(n);

export function pointText(p: Point): string {
  return `${r(p.x)},${r(p.y)}`;
}

/** A quad as its bounds: "x,y w×h". */
export function boxText(q: Quad): string {
  const xs = [q[0], q[2], q[4], q[6]];
  const ys = [q[1], q[3], q[5], q[7]];
  const [x, y] = [Math.min(...xs), Math.min(...ys)];
  return `${r(x)},${r(y)} ${r(Math.max(...xs) - x)}×${r(Math.max(...ys) - y)}`;
}

/** A frame for a trace line: the top page, or the iframe's URL without its query. */
export function frameText(frame: FrameRecord): string {
  if (!frame.parentFrameId) return 'the top page';
  let url = frame.url;
  try {
    const u = new URL(frame.url);
    url = `${u.host}${u.pathname}`;
  } catch {
    // Not a URL (about:blank, srcdoc): shown as it is.
  }
  return `iframe ${url.length > 80 ? `${url.slice(0, 79)}…` : url}`;
}
