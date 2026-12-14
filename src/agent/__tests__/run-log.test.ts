import { describe, expect, it } from 'vitest';
import { jsonOf, mermaidFlow, mermaidText, payloadOf, RunLog, summarize, summaryLines, toolEntry } from '../run-log';
import type { LogEntry, LogEvent, LogSink, ToolEntry } from '../run-log';
import type { PerceptionReport } from '@src/browser-control';

const tool = (over: Partial<ToolEntry>): ToolEntry => ({
  kind: 'tool',
  turn: 1,
  callId: 'c1',
  tool: 'set',
  ms: 100,
  ok: true,
  skipped: false,
  payload: '{}',
  payloadJson: '{}',
  result: 'ok',
  resultText: 'ok',
  ...over,
});

const report = (over: Partial<PerceptionReport> = {}): PerceptionReport => ({
  tabId: 1,
  url: 'http://localhost/form',
  title: 'Form',
  mode: 'all',
  window: 'near',
  scoped: false,
  captureMs: 90,
  status: 'complete',
  viewport: { scrollY: 0, height: 800, contentHeight: 1200 },
  frames: [{ url: 'http://localhost/form', status: 'captured', axNodes: 120 }],
  layout: [{ session: 'root', documents: 1, nodes: 340 }],
  refs: { total: 7, ax: 6, layout: 1 },
  layoutRefs: [{ ref: 'a7', line: '[a7] clickable «Custom card»' }],
  notices: [],
  outline: 'Form · http://localhost/form\nmain\n  [a1] textbox «Name»',
  ...over,
});

function recorder(): { sink: LogSink; lines: string[] } {
  const lines: string[] = [];
  return {
    lines,
    sink: {
      line: t => lines.push(t),
      open: t => lines.push(`▼ ${t}`),
      close: () => lines.push('▲'),
    },
  };
}

const model = (turn: number, over = {}) => ({
  durationMs: 4000,
  attempts: 1,
  finish: 'tool-calls',
  text: '',
  toolCalls: [{ toolName: 'set' }],
  usage: { input: 1000, output: 50, cacheRead: 800, reasoning: 30 },
  ...over,
});

describe('run log', () => {
  it('summarizes time, failures, repeated targets and the slowest calls', () => {
    const entries: LogEntry[] = [
      {
        kind: 'model',
        turn: 1,
        ms: 4000,
        input: 1000,
        output: 50,
        reasoning: 30,
        cacheRead: 800,
        finish: 'tool-calls',
        calls: ['set'],
        text: '',
        attempts: 1,
      },
      tool({ ms: 5000, ok: false, code: 'DISABLED', key: 'a7' }),
      tool({ ms: 5000, ok: false, code: 'DISABLED', key: 'a7' }),
      tool({ ms: 300, key: 'a7', expect: 'met' }),
      tool({ tool: 'snapshot', ms: 200 }),
      tool({ tool: 'click', skipped: true, ms: 0 }),
    ];
    const s = summarize(entries, { status: 'done', outcome: 'success', turns: 2 }, 20_000, 3);
    expect(s.modelMs).toBe(4000);
    expect(s.tokens).toEqual({ input: 1000, output: 50, reasoning: 30, cacheRead: 800, total: 1050 });
    expect(s.toolMs).toBe(10_500);
    expect(s.otherMs).toBe(5500);
    expect(s.tools.set).toMatchObject({ calls: 3, failed: 2, totalMs: 10_300, maxMs: 5000 });
    expect(s.tools.click).toMatchObject({ calls: 1, skipped: 1 });
    expect(s.errorCodes).toEqual({ DISABLED: 2 });
    expect(s.readBack).toEqual({ met: 1, unmet: 0 });
    expect(s.repeatedTargets).toEqual([{ key: 'a7', tool: 'set', calls: 3, failed: 2, totalMs: 10_300 }]);
    expect(s.slowest[0]).toMatchObject({ tool: 'set', ms: 5000, code: 'DISABLED' });
    expect(summaryLines(s).join('\n')).toContain('repeated: set on a7 3 times');
  });

  it('logs the payload as sent, and with payloads off only the length of each string', () => {
    const args = { target: { ref: 'a1' }, value: 'Ada Lovelace' };
    expect(payloadOf(args, true)).toBe('{"target":{"ref":"a1"},"value":"Ada Lovelace"}');
    const hidden = payloadOf(args, false);
    expect(hidden).toContain('‹12 chars›');
    expect(hidden).not.toContain('Ada');
    const call = { toolCallId: 'c1', toolName: 'set', input: args };
    const entry = toolEntry(1, call, { isError: false, text: 'set · [a1] textbox «Name»' }, 12, false);
    expect(entry.payload).not.toContain('Ada');
  });

  it('prints each step as a block: prompt, model request and reply, tool payload then result', () => {
    const { sink, lines } = recorder();
    const log = new RunLog(sink, 'abcdef123');
    log.prompt('Fill the form: name Ada');
    log.perception(report());
    log.modelRequest(1, {
      model: 'gpt-5.5',
      reasoning: 'none',
      maxOutputTokens: 32000,
      system: 'You are an agent.',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Fill the form' }] }],
      tools: [{ name: 'set' }, { name: 'click' }],
      chars: 1234,
    });
    log.model(1, model(1, { text: 'I will fill the name.' }));
    log.toolStart(1, 'c1', 'set');
    log.perception(report({ scoped: true }));
    const call = { toolCallId: 'c1', toolName: 'set', input: { target: { ref: 'a1' }, value: 'Ada' } };
    log.tool(
      toolEntry(
        1,
        call,
        {
          isError: true,
          text: 'error NOT_VISIBLE\nThe element is not visible.',
          result: { ok: false, text: '', error: { code: 'NOT_VISIBLE' } } as never,
        },
        5200,
      ),
    );
    log.end({ status: 'done', outcome: 'partial', turns: 1 });
    const all = lines.join('\n');
    // Steps are numbered in the order they happened.
    const steps = [...all.matchAll(/STEP (\d+) · ([A-Z ]+)/g)].map(m => `${m[1]} ${m[2].trim()}`);
    expect(steps).toEqual(['1 USER PROMPT', '2 PAGE CAPTURE', '3 MODEL CALL', '4 TOOL CALL']);
    expect(all).toContain('Fill the form: name Ada');
    // The model request names what is sent, and the reply is printed under the same step.
    expect(all).toContain('model    : gpt-5.5');
    expect(all).toContain('sending  : 1 messages (1 new) · 2 tools · 1,234 characters');
    expect(all).toContain('model reply (step 3)');
    expect(all).toContain('says       : I will fill the name.');
    // Tokens: this request, the run so far, and the total at the end.
    expect(all).toContain('tokens this request : 1,050 total = 1,000 in (800 cached) + 50 out (30 reasoning)');
    expect(all).toContain('tokens in this run  : 1,050 so far');
    expect(all).toContain('TOTAL TOKENS CONSUMED : 1,050');
    expect(all).toContain('requests: 1  (average 1,050 per request)');
    // The tool call shows its payload as JSON, then a divider, then the result, then the outcome.
    const block = all.slice(all.indexOf('STEP 4'));
    expect(block.indexOf('calling set with this payload')).toBeLessThan(block.indexOf('tool result'));
    expect(block.indexOf('tool result')).toBeLessThan(block.indexOf('outcome'));
    expect(block).toContain('"value": "Ada"');
    expect(block).toContain('The element is not visible.');
    expect(block).toContain('5200 ms SLOW · FAILED NOT_VISIBLE');
    // A capture taken inside the call is printed with it, once.
    expect(block).toContain('page capture:');
    expect(block).toContain('layout-only [a7] clickable «Custom card»');
    expect(all.match(/page capture:/g)?.length).toBe(2);
    // The full request and the system prompt are in groups; every group that opens is closed.
    expect(all).toContain('system prompt (17 characters)');
    expect(all).toContain('full request JSON (1 messages, 2 tool definitions)');
    for (const part of ['1 SUMMARY', '2 FLOW', '3 PERCEPTION (2 captures', '4 JSON']) expect(all).toContain(part);
    expect(lines.filter(l => l.startsWith('▼')).length).toBe(lines.filter(l => l === '▲').length);
  });

  it('shows only the new messages after the first request, and the system prompt once', () => {
    const { sink, lines } = recorder();
    const log = new RunLog(sink, 'abcdef123');
    const m = (text: string) => ({ role: 'user', content: [{ type: 'text', text }] });
    const base = { model: 'gpt-5.5', system: 'S', tools: [{ name: 'set' }], chars: 10 };
    log.modelRequest(1, { ...base, messages: [m('first')] });
    log.modelRequest(2, { ...base, messages: [m('first'), m('second')] });
    const all = lines.join('\n');
    expect(all).toContain('system   : 1 characters (same as step 1)');
    expect(all.match(/system prompt \(1 characters\)/g)?.length).toBe(1);
    const second = all.slice(all.indexOf('STEP 2'));
    expect(second).toContain('2 messages (1 new)');
    expect(second.split('full request JSON')[0]).not.toContain('"first"');
  });

  it('cuts long strings in the visible block but never prints image data', () => {
    const long = 'x'.repeat(2000);
    const text = jsonOf({ a: long, image: 'A'.repeat(500) }, 1500);
    expect(text).toContain('… (+500 chars)');
    expect(text).toContain('‹image data: 500 chars›');
    expect(jsonOf({ a: long }, Infinity)).toContain(long);
  });

  it('leaves the model messages and typed values out when payloads are off', () => {
    const { sink, lines } = recorder();
    const log = new RunLog(sink, 'abcdef123', { payloads: false });
    log.modelRequest(1, {
      model: 'gpt-5.5',
      system: 'S',
      tools: [],
      chars: 1,
      messages: [{ role: 'user', content: 'secret-value-123' }],
    });
    const call = { toolCallId: 'c1', toolName: 'set', input: { target: { ref: 'a1' }, value: 'secret-value-123' } };
    log.tool(toolEntry(1, call, { isError: false, text: 'ok' }, 5, false));
    expect(lines.join('\n')).not.toContain('secret-value-123');
    expect(lines.join('\n')).toContain('‹16 chars›');
  });

  it('draws the real flow as Mermaid: prompt, model, call with payload, result, captures, end', () => {
    const { sink } = recorder();
    const log = new RunLog(sink, 'r1');
    log.perception(report());
    log.model(1, model(1));
    log.toolStart(1, 'c1', 'set');
    log.perception(report({ scoped: true }));
    log.tool(
      tool({ callId: 'c1', ms: 5200, ok: false, code: 'DISABLED', payload: '{"value":"A \\"quoted\\" <b> #1"}' }),
    );
    const flow = mermaidFlow('Fill the "form"', log.entries, log.perceptions, { status: 'done', turns: 1 });
    expect(flow.startsWith('flowchart TD')).toBe(true);
    expect(flow).toContain('USER PROMPT');
    expect(flow).toContain('Fill the #quot;form#quot;');
    expect(flow).toContain('MODEL CALL');
    expect(flow).toContain('TOOL CALL');
    expect(flow).toContain('FAIL DISABLED');
    expect(flow).toContain('#lt;b#gt; #35;1');
    expect(flow).toContain('U -.-> P1');
    expect(flow).toContain('C1 -.-> P2');
    expect(flow).toContain('RUN END');
    expect(flow).toMatch(/class R\d fail/);
    // No raw quote or angle bracket is left inside a label.
    for (const line of flow.split('\n').filter(l => l.includes('["'))) {
      const body = line.slice(line.indexOf('["') + 2, line.lastIndexOf('"]'));
      expect(body).not.toContain('"');
      expect(body.replaceAll('<br/>', '').replaceAll('<b>', '').replaceAll('</b>', '')).not.toMatch(/[<>]/);
    }
    expect(mermaidText('a\nb')).toBe('a <br/> b');
  });
  it('sends the same steps as structured events', () => {
    const { sink } = recorder();
    const all: LogEvent[] = [];
    const log = new RunLog(sink, 'abcdef123', { events: e => all.push(e) });
    log.prompt('Fill the form: name Ada');
    log.perception(report());
    log.modelRequest(1, {
      model: 'gpt-5.5',
      reasoning: 'none',
      maxOutputTokens: 32000,
      system: 'You are an agent.',
      messages: [{ role: 'user', content: 'Fill the form' }],
      tools: [{ name: 'set' }],
      chars: 99,
    });
    log.model(1, model(1, { text: 'ok' }));
    log.toolStart(1, 'c1', 'set');
    const call = { toolCallId: 'c1', toolName: 'set', input: { target: { ref: 'a1' }, value: 'Ada' } };
    log.tool(toolEntry(1, call, { isError: false, text: 'set · [a1] textbox' }, 120));
    log.end({ status: 'done', outcome: 'success', turns: 1 });
    const events = all.filter(e => e.kind !== 'console');
    expect(events.map(e => e.kind)).toEqual([
      'run_start',
      'capture',
      'model_request',
      'model_reply',
      'tool',
      'run_end',
    ]);
    expect(events.every(e => e.run_id === 'abcdef123' && !Number.isNaN(Date.parse(e._time)))).toBe(true);
    expect(events[0]).toMatchObject({ prompt: 'Fill the form: name Ada' });
    expect(events[1]).toMatchObject({ ax_nodes: 120, layout_nodes: 340, refs_total: 7, refs_layout: 1 });
    expect(events[2]).toMatchObject({ step: 3, model: 'gpt-5.5', system: 'You are an agent.', messages: 1 });
    expect(events[3]).toMatchObject({
      step: 3,
      ms: 4000,
      input_tokens: 1000,
      total_tokens: 1050,
      run_total_tokens: 1050,
      calls: [{ tool: 'set' }],
    });
    expect(events[4]).toMatchObject({ tool: 'set', ok: true, ms: 120 });
    expect(String(events[4].payload)).toContain('"value": "Ada"');
    expect(events[5]).toMatchObject({ status: 'done', outcome: 'success', turns: 1, total_tokens: 1050 });
    expect(String(events[5].flow)).toContain('flowchart TD');
  });

  it('prints the layer trace of a call with that call, and sends it as an event', () => {
    const { sink, lines } = recorder();
    const all: LogEvent[] = [];
    const log = new RunLog(sink, 'abcdef123', { events: e => all.push(e) });
    log.toolStart(1, 'c1', 'set');
    log.trace('aim at textbox «Name» (pointer): ready after 1 attempt, 80 ms');
    expect(lines).toEqual([]);
    log.tool(tool({ callId: 'c1' }));
    expect(lines[0]).toContain('layer trace');
    expect(lines[0]).toContain('aim at textbox «Name» (pointer): ready');
    expect(all.find(e => e.kind === 'layer_trace')).toMatchObject({ call_ids: ['c1'], turn: 1 });
    log.trace('outside a call');
    expect(lines[1]).toContain('outside a call');
  });

  it('also sends every printed line as a console event, with the group it was printed in', () => {
    const { sink, lines } = recorder();
    const events: LogEvent[] = [];
    const log = new RunLog(sink, 'abcdef123', { events: e => events.push(e) });
    log.prompt('Fill the form: name Ada');
    log.modelRequest(1, {
      model: 'gpt-5.5',
      system: 'You are an agent.',
      messages: [{ role: 'user', content: 'Fill the form' }],
      tools: [{ name: 'set' }],
      chars: 99,
    });
    const consoleEvents = events.filter(e => e.kind === 'console');
    expect(consoleEvents.length).toBeGreaterThan(2);
    expect(consoleEvents.map(e => e.seq)).toEqual(consoleEvents.map((_, i) => i + 1));
    expect(String(consoleEvents[0].text)).toContain('STEP 1 · USER PROMPT');
    expect(consoleEvents.some(e => typeof e.group === 'string' && String(e.group).includes('system prompt'))).toBe(
      true,
    );
    // The console still gets exactly what it got before.
    expect(lines.join('\n')).toContain('STEP 1 · USER PROMPT');
  });

  it('leaves typed values, messages and page text out of the events when payloads are off', () => {
    const { sink } = recorder();
    const events: LogEvent[] = [];
    const log = new RunLog(sink, 'abcdef123', { payloads: false, events: e => events.push(e) });
    log.prompt('my secret prompt');
    log.perception(report());
    log.modelRequest(1, {
      model: 'm',
      system: 'secret system',
      messages: [{ role: 'user', content: 'secret message' }],
      tools: [],
      chars: 1,
    });
    const call = { toolCallId: 'c1', toolName: 'set', input: { value: 'secret value' } };
    log.tool(toolEntry(1, call, { isError: false, text: 'ok' }, 5, false));
    log.end({ status: 'done', turns: 1 });
    const all = JSON.stringify(events);
    for (const secret of ['secret prompt', 'secret system', 'secret message', 'secret value'])
      expect(all).not.toContain(secret);
    expect(events.find(e => e.kind === 'capture')).not.toHaveProperty('outline');
  });

  it('never lets a failing events callback reach the run', () => {
    const { sink } = recorder();
    const log = new RunLog(sink, 'abcdef123', {
      events: () => {
        throw new Error('boom');
      },
    });
    expect(() => log.prompt('hi')).not.toThrow();
  });
});
