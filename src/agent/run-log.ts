// A run's log, written for a person debugging it. While the run works, every step prints as one readable block:
// STEP 1 the user's prompt, then each model call (what was sent, what came back), each tool call (the payload it was
// called with, then its result) and each page capture, in the order they happened. When the run ends, one grouped report
// follows: the summary, the real flow as a Mermaid diagram, what each capture saw, and the summary as JSON.
// Everything goes to a sink (the worker's console). The same facts also go, as structured events, to an optional
// `events` callback, which the extension uses to ship them to the developer's Axiom dataset (src/extension/axiom.ts).
// Payloads are logged as the model sent them, typed values included, so this stays on the developer's console. Page
// text arrives masked (the layer masks secret fields). `payloads: false` replaces every string value by its length and
// leaves the model's messages out.
import type { PerceptionReport, Result } from '@src/browser-control';

/** A call slower than this is marked SLOW in its line. */
export const SLOW_MS = 3_000;
/** A target acted on this many times in one run is listed as repeated. */
export const REPEAT_TARGET = 3;
/** The longest piece of a payload, a result, a model reply or an outline the log keeps. */
const PAYLOAD_CAP = 600;
const RESULT_CAP = 400;
const TEXT_CAP = 300;
const OUTLINE_CAP = 12_000;

/** Where the log goes: a line, and a titled group of lines. The console implements it. */
export interface LogSink {
  line(text: string): void;
  open(title: string): void;
  close(): void;
}

export const consoleSink: LogSink = {
  line: text => console.info(text),
  open: title => console.groupCollapsed(title),
  close: () => console.groupEnd(),
};

export interface ModelEntry {
  kind: 'model';
  turn: number;
  ms: number;
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  finish: string;
  /** The names of the tools the reply called, in order. */
  calls: string[];
  /** What the reply said in words, cut. */
  text: string;
  attempts: number;
}

export interface ToolEntry {
  kind: 'tool';
  turn: number;
  callId: string;
  tool: string;
  ms: number;
  ok: boolean;
  skipped: boolean;
  /** The error code, when the call failed. */
  code?: string;
  effect?: string;
  expect?: string;
  mechanism?: string;
  target?: string;
  /** The ref or semantic target the call named, to see the same one tried again and again. */
  key?: string;
  /** The arguments the model sent, as JSON, cut. */
  payload: string;
  /** The same arguments as indented JSON, in full. */
  payloadJson: string;
  /** The first part of the result the model read. */
  result: string;
  /** The result as the model read it (the loop already caps it). */
  resultText: string;
}

export type LogEntry = ModelEntry | ToolEntry;

/** One capture, with the turn and the calls that were running when it happened. */
export interface PerceptionEntry {
  seq: number;
  turn: number;
  /** Ids of the tool calls running at the time; none for the first request's snapshot. */
  callIds: string[];
  report: PerceptionReport;
  /** Printed already, inside the step of the call that took it. */
  shown?: boolean;
}

export interface ToolStats {
  calls: number;
  failed: number;
  skipped: number;
  totalMs: number;
  maxMs: number;
}

export interface RunSummary {
  status: string;
  outcome?: string;
  turns: number;
  wallMs: number;
  modelMs: number;
  toolMs: number;
  /** Wall time that was neither a model call nor a tool call: capture, compaction, storage. */
  otherMs: number;
  modelCalls: number;
  captures: number;
  /** Input includes the cached part, output includes the reasoning part; total is input plus output. */
  tokens: { input: number; output: number; reasoning: number; cacheRead: number; total: number };
  tools: Record<string, ToolStats>;
  errorCodes: Record<string, number>;
  slowest: Array<{ turn: number; tool: string; ms: number; target?: string; code?: string }>;
  repeatedTargets: Array<{ key: string; tool: string; calls: number; failed: number; totalMs: number }>;
  /** Fields set through set and fill_form that read back as met, and those that did not. */
  readBack: { met: number; unmet: number };
}

const oneLine = (text: string) => text.replace(/\s*\n\s*/g, ' ⏎ ').trim();

function cut(text: string, max: number): string {
  const flat = oneLine(text);
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/** The arguments as JSON; without `payloads`, each string value is replaced by its length. */
export function payloadOf(args: Record<string, unknown>, payloads: boolean): string {
  const json = JSON.stringify(
    args,
    payloads ? undefined : (_key, value) => (typeof value === 'string' ? `‹${value.length} chars›` : value),
  );
  return cut(json ?? '{}', PAYLOAD_CAP);
}

/** A copy of a value with each string replaced by its length. */
function redactStrings(value: unknown): unknown {
  if (typeof value === 'string') return `‹${value.length} chars›`;
  if (Array.isArray(value)) return value.map(redactStrings);
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactStrings(v)]));
  return value;
}

/** Indented JSON for the log. Image data is never printed; a string longer than `max` is cut and says how much. */
export function jsonOf(value: unknown, max: number): string {
  return (
    JSON.stringify(
      value,
      (key, v) => {
        if (typeof v !== 'string') return v;
        if (key === 'image' && v.length > 200) return `‹image data: ${v.length} chars›`;
        return v.length > max ? `${v.slice(0, max)}… (+${v.length - max} chars)` : v;
      },
      2,
    ) ?? 'null'
  );
}

const BAR = '═'.repeat(72);
const divider = (label: string) => `${'-'.repeat(20)} ${label} ${'-'.repeat(20)}`;

/** The line that says what one capture saw. */
export function captureLine(r: PerceptionReport): string {
  const ax = r.frames.reduce((n, f) => n + f.axNodes, 0);
  const layout = r.layout ? `${r.layout.reduce((n, l) => n + l.nodes, 0)} nodes` : 'not captured';
  return `page capture: ${r.captureMs} ms · accessibility ${ax} nodes · layout ${layout} · refs ${r.refs.total} (layout-only ${r.refs.layout})${r.scoped ? ' · scoped' : ''} · ${r.status}`;
}

/** The tools whose repeats on one target mean the agent is struggling with it. */
const ACTING = new Set(['set', 'click', 'type', 'press', 'hover']);

function keyOf(args: Record<string, unknown>): string | undefined {
  const target = args.target as Record<string, unknown> | undefined;
  if (!target) return undefined;
  if (typeof target.ref === 'string') return target.ref;
  if (typeof target.role === 'string') return `${target.role}${target.name ? ` «${String(target.name)}»` : ''}`;
  return undefined;
}

/** The facts of one finished call that the log keeps; the layer's result has more. */
export function toolEntry(
  turn: number,
  call: { toolCallId: string; toolName: string; input?: unknown },
  outcome: { result?: Result; isError: boolean; skipped?: boolean; text: string },
  ms: number,
  payloads = true,
): ToolEntry {
  const args = (call.input ?? {}) as Record<string, unknown>;
  const r = outcome.result;
  const receipt = r?.receipt;
  return {
    kind: 'tool',
    turn,
    callId: call.toolCallId,
    tool: call.toolName,
    ms,
    ok: !outcome.isError,
    skipped: !!outcome.skipped,
    ...(r?.error ? { code: r.error.code } : {}),
    ...(receipt ? { effect: receipt.effect.verdict, mechanism: receipt.mechanism, target: receipt.target } : {}),
    ...(receipt?.postcondition ? { expect: receipt.postcondition.status } : {}),
    key: keyOf(args),
    payload: payloadOf(args, payloads),
    payloadJson: jsonOf(payloads ? args : redactStrings(args), Infinity),
    result: cut(outcome.text, RESULT_CAP),
    resultText: outcome.text,
  };
}

export function summarize(
  entries: LogEntry[],
  end: { status: string; outcome?: string; turns: number },
  wallMs: number,
  captures = 0,
): RunSummary {
  const tools: Record<string, ToolStats> = {};
  const errorCodes: Record<string, number> = {};
  const tokens = { input: 0, output: 0, reasoning: 0, cacheRead: 0, total: 0 };
  let modelMs = 0;
  let toolMs = 0;
  let modelCalls = 0;
  const readBack = { met: 0, unmet: 0 };
  const byTarget = new Map<string, { tool: string; calls: number; failed: number; totalMs: number }>();
  const ran: ToolEntry[] = [];
  for (const e of entries) {
    if (e.kind === 'model') {
      modelCalls++;
      modelMs += e.ms;
      tokens.input += e.input;
      tokens.output += e.output;
      tokens.reasoning += e.reasoning;
      tokens.cacheRead += e.cacheRead;
      tokens.total += e.input + e.output;
      continue;
    }
    const s = (tools[e.tool] ??= { calls: 0, failed: 0, skipped: 0, totalMs: 0, maxMs: 0 });
    s.calls++;
    if (e.skipped) {
      s.skipped++;
      continue;
    }
    ran.push(e);
    s.totalMs += e.ms;
    s.maxMs = Math.max(s.maxMs, e.ms);
    toolMs += e.ms;
    if (!e.ok) {
      s.failed++;
      errorCodes[e.code ?? 'error'] = (errorCodes[e.code ?? 'error'] ?? 0) + 1;
    }
    if (e.expect === 'met') readBack.met++;
    if (e.expect === 'unmet') readBack.unmet++;
    if (e.key && ACTING.has(e.tool)) {
      const id = `${e.tool} ${e.key}`;
      const t = byTarget.get(id) ?? { tool: e.tool, calls: 0, failed: 0, totalMs: 0 };
      t.calls++;
      if (!e.ok) t.failed++;
      t.totalMs += e.ms;
      byTarget.set(id, t);
    }
  }
  return {
    status: end.status,
    ...(end.outcome ? { outcome: end.outcome } : {}),
    turns: end.turns,
    wallMs,
    modelMs,
    toolMs,
    otherMs: Math.max(0, wallMs - modelMs - toolMs),
    modelCalls,
    captures,
    tokens,
    tools,
    errorCodes,
    slowest: [...ran]
      .sort((a, b) => b.ms - a.ms)
      .slice(0, 5)
      .map(e => ({ turn: e.turn, tool: e.tool, ms: e.ms, target: e.target, ...(e.code ? { code: e.code } : {}) })),
    repeatedTargets: [...byTarget.entries()]
      .filter(([, t]) => t.calls >= REPEAT_TARGET)
      .map(([key, t]) => ({ key: key.slice(key.indexOf(' ') + 1), ...t }))
      .sort((a, b) => b.totalMs - a.totalMs),
    readBack,
  };
}

const sec = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
const num = (n: number) => n.toLocaleString('en');

export function summaryLines(s: RunSummary): string[] {
  const pct = (ms: number) => (s.wallMs ? Math.round((ms / s.wallMs) * 100) : 0);
  const lines = [
    `result  : ${s.status}${s.outcome ? `/${s.outcome}` : ''} in ${s.turns} turns, ${sec(s.wallMs)} total`,
    `time    : model ${sec(s.modelMs)} (${pct(s.modelMs)}%, ${s.modelCalls} calls) · tools ${sec(s.toolMs)} (${pct(s.toolMs)}%) · other ${sec(s.otherMs)} (${pct(s.otherMs)}%)`,
    `tokens  : total ${num(s.tokens.total)} · in ${num(s.tokens.input)} (cached ${num(s.tokens.cacheRead)}) · out ${num(s.tokens.output)} (reasoning ${num(s.tokens.reasoning)})`,
    `captures: ${s.captures}`,
  ];
  for (const [name, t] of Object.entries(s.tools).sort((a, b) => b[1].totalMs - a[1].totalMs)) {
    const avg = t.calls - t.skipped ? Math.round(t.totalMs / (t.calls - t.skipped)) : 0;
    lines.push(
      `tool    : ${name} ${t.calls} calls · ${t.failed} failed · ${t.skipped} skipped · avg ${avg}ms · max ${t.maxMs}ms`,
    );
  }
  const codes = Object.entries(s.errorCodes);
  if (codes.length) lines.push(`errors  : ${codes.map(([c, n]) => `${c} x${n}`).join(' · ')}`);
  if (s.readBack.met || s.readBack.unmet) lines.push(`readback: ${s.readBack.met} met · ${s.readBack.unmet} unmet`);
  for (const t of s.repeatedTargets)
    lines.push(`repeated: ${t.tool} on ${t.key} ${t.calls} times · ${t.failed} failed · ${sec(t.totalMs)} in total`);
  for (const t of s.slowest)
    lines.push(
      `slowest : turn ${t.turn} ${t.tool} ${t.ms}ms${t.target ? ` ${t.target}` : ''}${t.code ? ` ${t.code}` : ''}`,
    );
  return lines;
}

/** What one capture saw: the two tiers, how the refs split, then the outline. */
export function perceptionLines(p: PerceptionEntry): string[] {
  const r = p.report;
  const lines = [
    `page    : ${r.title || '(untitled)'} · ${r.url}`,
    `options : mode ${r.mode}${r.window ? ` · window ${r.window}` : ''}${r.scoped ? ' · scoped' : ''} · ${r.captureMs}ms · ${r.status}`,
    r.viewport
      ? `viewport: ${r.viewport.scrollY}–${r.viewport.scrollY + r.viewport.height} of ${r.viewport.contentHeight} px`
      : 'viewport: unknown',
    `tier 1  : accessibility tree`,
    ...r.frames.map(
      f => `          frame ${f.status}${f.reason ? ` (${f.reason})` : ''} · ${f.axNodes} nodes · ${f.url}`,
    ),
    r.layout
      ? `tier 2  : layout snapshot`
      : `tier 2  : layout NOT captured${r.layoutError ? ` (${r.layoutError})` : ''}`,
    ...(r.layout ?? []).map(l => `          ${l.session} · ${l.documents} documents · ${l.nodes} nodes`),
    `refs    : ${r.refs.total} printed · ${r.refs.ax} from the accessibility tree · ${r.refs.layout} from layout only`,
    ...r.layoutRefs.map(l => `          layout-only ${l.line}`),
  ];
  for (const n of r.notices) lines.push(`notice  : ${n}`);
  lines.push('outline :');
  const outline =
    r.outline.length > OUTLINE_CAP ? `${r.outline.slice(0, OUTLINE_CAP)}\n… outline cut in the log` : r.outline;
  lines.push(...outline.split('\n').map(l => `  ${l}`));
  return lines;
}

/** Text for a Mermaid label: quotes, angle brackets and the entity marker are escaped, newlines become breaks. */
export function mermaidText(text: string, max = 140): string {
  const flat = oneLine(text);
  const short = flat.length > max ? `${flat.slice(0, max)}…` : flat;
  return short
    .replaceAll('#', '#35;')
    .replaceAll('"', '#quot;')
    .replaceAll('<', '#lt;')
    .replaceAll('>', '#gt;')
    .replaceAll('⏎', '<br/>');
}

/**
 * The run as it happened: the user's prompt, then each turn's model call, the tool calls it made with their payloads
 * and results, and the captures taken, linked in the order they ran. Paste it into any Mermaid viewer.
 */
export function mermaidFlow(
  prompt: string,
  entries: LogEntry[],
  perception: PerceptionEntry[],
  end: { status: string; outcome?: string; turns: number },
): string {
  const out = ['flowchart TD'];
  const label = (text: string) => `"${text}"`;
  out.push(`  U[${label(`<b>USER PROMPT</b><br/>${mermaidText(prompt, 240)}`)}]`);
  let previous = 'U';
  let turn = -1;
  const callNode = new Map<string, string>();
  const failed: string[] = [];
  const slow: string[] = [];
  const model: string[] = [];
  entries.forEach((e, i) => {
    if (e.turn !== turn) {
      if (turn !== -1) out.push('  end');
      turn = e.turn;
      out.push(`  subgraph T${turn}[${label(`Turn ${turn}`)}]`);
    }
    if (e.kind === 'model') {
      const id = `M${i}`;
      model.push(id);
      out.push(
        `    ${id}[${label(`<b>MODEL CALL</b> ${sec(e.ms)}<br/>in ${e.input} · out ${e.output} · reasoning ${e.reasoning}<br/>finish ${e.finish}${e.calls.length ? ` · calls: ${mermaidText(e.calls.join(', '), 80)}` : ''}${e.text ? `<br/>says: ${mermaidText(e.text, 120)}` : ''}`)}]`,
      );
      out.push(`    ${previous} --> ${id}`);
      previous = id;
      return;
    }
    const call = `C${i}`;
    const result = `R${i}`;
    callNode.set(e.callId, call);
    out.push(
      `    ${call}[${label(`<b>TOOL CALL</b> ${mermaidText(e.tool)}<br/>payload: ${mermaidText(e.payload, 200)}`)}]`,
      `    ${result}[${label(e.skipped ? '<b>RESULT</b> skipped' : `<b>RESULT</b> ${e.ms}ms · ${e.ok ? 'ok' : `FAIL ${mermaidText(e.code ?? 'error')}`}${e.effect ? ` · effect ${e.effect}` : ''}${e.expect ? ` · expect ${e.expect}` : ''}<br/>${mermaidText(e.result, 160)}`)}]`,
      `    ${previous} --> ${call}`,
      `    ${call} --> ${result}`,
    );
    if (!e.ok && !e.skipped) failed.push(result);
    if (e.ms >= SLOW_MS) slow.push(result);
    previous = result;
  });
  if (turn !== -1) out.push('  end');
  // Captures hang off the call that was running, or off the prompt for the first request's snapshot.
  for (const p of perception) {
    const id = `P${p.seq}`;
    const r = p.report;
    out.push(
      `  ${id}[${label(`<b>CAPTURE</b> ${r.captureMs}ms<br/>accessibility ${r.frames.reduce((n, f) => n + f.axNodes, 0)} nodes · layout ${r.layout ? r.layout.reduce((n, l) => n + l.nodes, 0) : 'not captured'}<br/>refs ${r.refs.total} (layout-only ${r.refs.layout})${r.scoped ? ' · scoped' : ''}`)}]`,
    );
    const owners = p.callIds.map(c => callNode.get(c)).filter((c): c is string => !!c);
    if (owners.length) for (const o of owners) out.push(`  ${o} -.-> ${id}`);
    else out.push(`  U -.-> ${id}`);
  }
  out.push(
    `  E[${label(`<b>RUN END</b><br/>${mermaidText(end.status)}${end.outcome ? `/${mermaidText(end.outcome)}` : ''} after ${end.turns} turns`)}]`,
  );
  out.push(`  ${previous} --> E`);
  out.push('  classDef model fill:#fde7c8,stroke:#b45f06,color:#000');
  out.push('  classDef fail fill:#f4cccc,stroke:#990000,color:#000');
  out.push('  classDef slow fill:#fff2cc,stroke:#bf9000,color:#000');
  out.push('  classDef user fill:#d9ead3,stroke:#38761d,color:#000');
  if (model.length) out.push(`  class ${model.join(',')} model`);
  if (slow.length) out.push(`  class ${slow.join(',')} slow`);
  if (failed.length) out.push(`  class ${failed.join(',')} fail`);
  out.push('  class U user');
  return out.join('\n');
}

/** One structured event of a run: flat fields, `kind` says which. `_time` is what Axiom reads as the event's time. */
export interface LogEvent {
  _time: string;
  kind: string;
  run_id: string;
  [field: string]: unknown;
}

export interface RunLogOptions {
  /** Log the arguments as sent, values included. Without it, a string value is replaced by its length. */
  payloads?: boolean;
  /** Told about every step as a structured event; the extension ships them to Axiom when it is configured. */
  events?: (event: LogEvent) => void;
}

/** The longest string an event carries; a longer one is cut and says how much. */
const EVENT_STRING = 20_000;
const capped = (text: string): string =>
  text.length > EVENT_STRING ? `${text.slice(0, EVENT_STRING)}… (+${text.length - EVENT_STRING} chars)` : text;

/** What a model request holds, as the loop built it. */
export interface ModelRequestInfo {
  model: string;
  reasoning?: string;
  maxOutputTokens?: number;
  system: string;
  messages: unknown[];
  tools: Array<{ name: string; description?: string; parameters?: unknown }>;
  chars: number;
}

/** A string in a message longer than this is cut in the visible block; the full request is in its own group. */
const VISIBLE_STRING = 1_500;

export class RunLog {
  readonly entries: LogEntry[] = [];
  readonly perceptions: PerceptionEntry[] = [];
  readonly payloads: boolean;
  readonly #events?: (event: LogEvent) => void;
  #prompt = '';
  #turn = 0;
  #step = 0;
  /** The step of the model call whose reply is expected. */
  #modelStep = 0;
  #sentMessages = 0;
  /** Tokens of every request so far: the run's running total. */
  #tokens = 0;
  #systemStep = 0;
  readonly #running = new Map<string, string>();
  /** The layer's aim traces of calls still running, printed with their call. */
  #traces: Array<{ callIds: string[]; text: string }> = [];
  readonly #start = Date.now();

  /** Where the formatted blocks go: the given sink, and a copy of every line to the events when they are wanted. */
  private readonly sink: LogSink;

  constructor(
    sink: LogSink,
    readonly runId: string,
    options: RunLogOptions = {},
  ) {
    this.payloads = options.payloads ?? true;
    this.#events = options.events;
    this.sink = options.events && this.payloads ? this.#teeSink(sink) : sink;
  }

  /**
   * The console shows formatted blocks (steps, dividers, collapsed groups); the structured events carry the same facts
   * as fields. This also sends each printed line as a `console` event, so a dataset holds the exact text read in the
   * console, in order, with the title of the group it was printed in. Only with payloads on: the console prints values
   * that the structured events leave out when they are off.
   */
  #teeSink(sink: LogSink): LogSink {
    let seq = 0;
    const groups: string[] = [];
    return {
      line: text => {
        sink.line(text);
        this.#emit('console', { seq: ++seq, group: groups[groups.length - 1], text: capped(text) });
      },
      open: title => {
        sink.open(title);
        groups.push(title);
      },
      close: () => {
        sink.close();
        groups.pop();
      },
    };
  }

  /** One structured event for the `events` callback; it never throws into the run. */
  #emit(kind: string, fields: Record<string, unknown>): void {
    if (!this.#events) return;
    try {
      this.#events({ _time: new Date().toISOString(), kind, run_id: this.runId, ...fields });
    } catch {
      // logging only
    }
  }

  get #tag(): string {
    return `[run-log ${this.runId.slice(0, 6)}]`;
  }

  /** The block that opens a step. */
  #header(title: string): string {
    this.#step++;
    return `${BAR}\n${this.#tag} STEP ${this.#step} · ${title}\n${BAR}`;
  }

  /** The user's message the run answers, and the start of the run. */
  prompt(text: string): void {
    this.#prompt = text;
    this.sink.line([this.#header('USER PROMPT'), text].join('\n'));
    this.#emit('run_start', {
      step: this.#step,
      prompt: this.payloads ? capped(text) : `‹${text.length} chars›`,
    });
  }

  /** A tool call began: captures taken meanwhile belong to it. */
  toolStart(turn: number, callId: string, tool: string): void {
    this.#turn = turn;
    this.#running.set(callId, tool);
  }

  /** What is about to be sent to the model, printed before the call so a slow call shows what it waits on. */
  modelRequest(turn: number, req: ModelRequestInfo): void {
    this.#turn = turn;
    const fresh =
      req.messages.length > this.#sentMessages ? req.messages.slice(this.#sentMessages) : req.messages.slice(-2);
    const sameSystem = this.#systemStep > 0;
    const lines = [
      this.#header(`MODEL CALL · turn ${turn}`),
      `model    : ${req.model}`,
      `settings : reasoning ${req.reasoning ?? 'default'} · max output tokens ${req.maxOutputTokens ?? 'default'}`,
      `sending  : ${req.messages.length} messages (${fresh.length} new) · ${req.tools.length} tools · ${req.chars.toLocaleString('en')} characters`,
      `tools    : ${req.tools.map(t => t.name).join(', ')}`,
      `system   : ${req.system.length.toLocaleString('en')} characters${sameSystem ? ` (same as step ${this.#systemStep})` : ' (shown below)'}`,
    ];
    this.#modelStep = this.#step;
    this.#emit('model_request', {
      step: this.#modelStep,
      turn,
      model: req.model,
      reasoning: req.reasoning,
      max_output_tokens: req.maxOutputTokens,
      messages: req.messages.length,
      new_messages_count: fresh.length,
      tools: req.tools.map(t => t.name),
      chars: req.chars,
      system_chars: req.system.length,
      ...(this.payloads
        ? { new_messages: capped(jsonOf(fresh, EVENT_STRING)), ...(sameSystem ? {} : { system: capped(req.system) }) }
        : {}),
    });
    if (this.payloads) {
      lines.push(divider('model request: the new messages'), jsonOf(fresh, VISIBLE_STRING));
    } else {
      lines.push(divider('model request'), 'messages left out (payloads are off)');
    }
    this.sink.line(lines.join('\n'));
    if (this.payloads) {
      if (!sameSystem) {
        this.#systemStep = this.#modelStep;
        this.sink.open(`${this.#tag} step ${this.#modelStep} · system prompt (${req.system.length} characters)`);
        this.sink.line(req.system);
        this.sink.close();
      }
      this.sink.open(
        `${this.#tag} step ${this.#modelStep} · full request JSON (${req.messages.length} messages, ${req.tools.length} tool definitions)`,
      );
      this.sink.line(
        jsonOf({ model: req.model, reasoning: req.reasoning, messages: req.messages, tools: req.tools }, Infinity),
      );
      this.sink.close();
    }
    this.#sentMessages = req.messages.length;
  }

  /** The model's reply, printed under the request of the same step. */
  model(
    turn: number,
    reply: {
      durationMs: number;
      attempts: number;
      finish: string;
      text: string;
      toolCalls: Array<{ toolName: string; input?: unknown }>;
      usage: { input: number; output: number; cacheRead?: number; reasoning?: number } | null;
    },
  ): void {
    this.#turn = turn;
    const u = reply.usage;
    const e: ModelEntry = {
      kind: 'model',
      turn,
      ms: reply.durationMs,
      input: u?.input ?? 0,
      output: u?.output ?? 0,
      reasoning: u?.reasoning ?? 0,
      cacheRead: u?.cacheRead ?? 0,
      finish: reply.finish,
      calls: reply.toolCalls.map(c => c.toolName),
      text: cut(reply.text, TEXT_CAP),
      attempts: reply.attempts,
    };
    this.entries.push(e);
    const total = e.input + e.output;
    this.#tokens += total;
    const calls = reply.toolCalls.map((c, i) => {
      const args = (c.input ?? {}) as Record<string, unknown>;
      return `  ${i + 1}. ${c.toolName} ${payloadOf(args, this.payloads)}`;
    });
    this.#emit('model_reply', {
      step: this.#modelStep,
      turn,
      text: this.payloads ? capped(reply.text) : `‹${reply.text.length} chars›`,
      calls: reply.toolCalls.map(c => ({
        tool: c.toolName,
        payload: payloadOf((c.input ?? {}) as Record<string, unknown>, this.payloads),
      })),
      ms: e.ms,
      total_tokens: total,
      run_total_tokens: this.#tokens,
      input_tokens: e.input,
      output_tokens: e.output,
      reasoning_tokens: e.reasoning,
      cached_tokens: e.cacheRead,
      finish: e.finish,
      attempts: e.attempts,
    });
    this.sink.line(
      [
        divider(`model reply (step ${this.#modelStep})`),
        `says       : ${reply.text.trim() ? reply.text.trim() : '(nothing)'}`,
        `tool calls : ${calls.length ? `\n${calls.join('\n')}` : 'none'}`,
        divider('model usage'),
        `${e.ms} ms${e.ms >= SLOW_MS ? ' SLOW' : ''} · finish ${e.finish}${e.attempts > 1 ? ` · attempts ${e.attempts}` : ''}`,
        `tokens this request : ${num(total)} total = ${num(e.input)} in (${num(e.cacheRead)} cached) + ${num(e.output)} out (${num(e.reasoning)} reasoning)`,
        `tokens in this run  : ${num(this.#tokens)} so far`,
      ].join('\n'),
    );
  }

  /** A finished tool call: the payload it was called with, then its result and outcome. */
  tool(entry: ToolEntry): void {
    this.#running.delete(entry.callId);
    this.entries.push(entry);
    const mine = this.perceptions.filter(p => !p.shown && p.callIds.includes(entry.callId));
    mine.forEach(p => (p.shown = true));
    const lines = [this.#header(`TOOL CALL · ${entry.tool} · turn ${entry.turn}`)];
    lines.push(divider(`calling ${entry.tool} with this payload`), entry.payloadJson);
    this.#emit('tool', {
      step: this.#step,
      turn: entry.turn,
      tool: entry.tool,
      call_id: entry.callId,
      ms: entry.ms,
      ok: entry.ok,
      skipped: entry.skipped,
      code: entry.code,
      effect: entry.effect,
      expect: entry.expect,
      mechanism: entry.mechanism,
      target: entry.target ?? entry.key,
      payload: capped(entry.payloadJson),
      result: capped(entry.resultText),
    });
    if (entry.skipped) {
      lines.push(divider('tool result'), `skipped: ${entry.resultText || 'the call was not run'}`);
      return this.sink.line(lines.join('\n'));
    }
    lines.push(divider('tool result'), entry.resultText || '(empty)');
    const facts = [
      `${entry.ms} ms${entry.ms >= SLOW_MS ? ' SLOW' : ''}`,
      entry.ok ? 'OK' : `FAILED ${entry.code ?? 'error'}`,
      entry.mechanism && `mechanism ${entry.mechanism}`,
      entry.effect && `effect ${entry.effect}`,
      entry.expect && `expect ${entry.expect}`,
      (entry.target ?? entry.key) && `target ${entry.target ?? entry.key}`,
    ];
    lines.push(divider('outcome'), facts.filter(Boolean).join(' · '));
    for (const p of mine) {
      lines.push(captureLine(p.report));
      for (const l of p.report.layoutRefs) lines.push(`  layout-only ${l.line}`);
      for (const n of p.report.notices) lines.push(`  notice: ${n}`);
    }
    const traced = this.#traces.filter(t => t.callIds.includes(entry.callId));
    this.#traces = this.#traces.filter(t => !t.callIds.includes(entry.callId));
    if (traced.length)
      lines.push(divider('layer trace (how the target was measured and aimed at)'), ...traced.map(t => t.text));
    this.sink.line(lines.join('\n'));
  }

  /**
   * A line of the layer's aim trace: which CDP command measured the target, the box it gave, the click point and the
   * hit test. One written during a tool call is printed with that call; any other prints at once.
   */
  trace(text: string): void {
    const callIds = [...this.#running.keys()];
    this.#emit('layer_trace', {
      turn: this.#turn,
      call_ids: callIds,
      text: this.payloads ? capped(text) : `‹${text.length} chars›`,
    });
    if (callIds.length) {
      this.#traces.push({ callIds, text });
      return;
    }
    this.sink.line(`${this.#tag} layer trace\n${text}`);
  }

  /** The layer reports a capture. One taken inside a tool call is printed with that call; any other prints at once. */
  perception(report: PerceptionReport): void {
    const entry: PerceptionEntry = {
      seq: this.perceptions.length + 1,
      turn: this.#turn,
      callIds: [...this.#running.keys()],
      report,
    };
    this.perceptions.push(entry);
    this.#emit('capture', {
      seq: entry.seq,
      turn: entry.turn,
      call_ids: entry.callIds,
      ms: report.captureMs,
      url: report.url,
      title: report.title,
      status: report.status,
      scoped: report.scoped,
      mode: report.mode,
      window: report.window,
      ax_nodes: report.frames.reduce((n, f) => n + f.axNodes, 0),
      layout_nodes: report.layout ? report.layout.reduce((n, l) => n + l.nodes, 0) : null,
      layout_error: report.layoutError,
      refs_total: report.refs.total,
      refs_ax: report.refs.ax,
      refs_layout: report.refs.layout,
      layout_only: report.layoutRefs.map(l => l.line),
      notices: report.notices,
      ...(this.payloads ? { outline: capped(report.outline) } : {}),
    });
    if (entry.callIds.length) return;
    entry.shown = true;
    const lines = [this.#header('PAGE CAPTURE (the page, attached to the prompt)'), captureLine(report)];
    for (const l of report.layoutRefs) lines.push(`  layout-only ${l.line}`);
    for (const n of report.notices) lines.push(`  notice: ${n}`);
    this.sink.line(lines.join('\n'));
  }

  /** Prints the run's report, grouped, and returns its summary. */
  end(end: { status: string; outcome?: string; turns: number }): RunSummary {
    const summary = summarize(this.entries, end, Date.now() - this.#start, this.perceptions.length);
    const flow = mermaidFlow(this.#prompt, this.entries, this.perceptions, end);
    this.#emit('run_end', {
      ...summary,
      total_tokens: summary.tokens.total,
      input_tokens: summary.tokens.input,
      output_tokens: summary.tokens.output,
      cached_tokens: summary.tokens.cacheRead,
      reasoning_tokens: summary.tokens.reasoning,
      flow: this.payloads ? capped(flow) : undefined,
    });
    const tag = this.#tag;
    const group = (title: string, lines: string[]) => {
      this.sink.open(`${tag} ${title}`);
      // One block per group, so the dataset holds a capture as one event instead of one event per outline line.
      this.sink.line(lines.join('\n'));
      this.sink.close();
    };
    this.sink.open(
      `${tag} REPORT · ${end.status}${end.outcome ? `/${end.outcome}` : ''} · ${end.turns} turns · ${sec(summary.wallMs)}`,
    );
    group('1 SUMMARY', summaryLines(summary));
    group('2 FLOW (Mermaid: paste into any Mermaid viewer)', ['```mermaid', flow, '```']);
    this.sink.open(`${tag} 3 PERCEPTION (${this.perceptions.length} captures: accessibility tree, layout, outline)`);
    for (const p of this.perceptions) {
      group(
        `capture ${p.seq} · turn ${p.turn} · refs ${p.report.refs.total} · ${p.report.captureMs}ms · ${p.report.url}`,
        perceptionLines(p),
      );
    }
    this.sink.close();
    group('4 JSON (copy to share)', [JSON.stringify(summary)]);
    this.sink.close();
    const t = summary.tokens;
    this.sink.line(
      [
        BAR,
        `${tag} RUN FINISHED · ${end.status}${end.outcome ? `/${end.outcome}` : ''} · ${end.turns} turns · ${sec(summary.wallMs)}`,
        BAR,
        `TOTAL TOKENS CONSUMED : ${num(t.total)}`,
        `  input   : ${num(t.input)}  (cached ${num(t.cacheRead)} · not cached ${num(t.input - t.cacheRead)})`,
        `  output  : ${num(t.output)}  (of which reasoning ${num(t.reasoning)})`,
        `  requests: ${summary.modelCalls}  (average ${num(summary.modelCalls ? Math.round(t.total / summary.modelCalls) : 0)} per request)`,
      ].join('\n'),
    );
    return summary;
  }
}
