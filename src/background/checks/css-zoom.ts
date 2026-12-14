// Element commands in a same-origin iframe under CSS zoom. Chrome's DOM.getContentQuads leaves out zoom set on the
// iframe or above it, so the layer takes positions from the box Chrome draws for the node (geometry.ts). In every
// case `set` must fill the fields and `click` must reach the button, with their values read in the page.
import type { Result } from '@src/browser-control';
import { FIXTURE_ORIGIN } from '../fixtures-config';
import { layer } from '../layer';
import { attach } from '../spike-session';
import { defineCheck } from './registry';
import { evaluate, sleep, withTab } from './helpers';

const CASES = ['none', 'page', 'frame', 'inner', 'scrolled'];
const FRAME = "document.querySelector('iframe').contentWindow";

function refFor(result: Result, pattern: RegExp): string {
  const line = result.page?.snapshot?.split('\n').find(l => pattern.test(l));
  const ref = line && /\[([a-zA-Z]+\d+)\]/.exec(line)?.[1];
  if (!ref) throw new Error(`no line matching ${pattern} in:\n${result.page?.snapshot ?? result.text}`);
  return ref;
}

const outcomeOf = (r: Result) => (r.ok ? 'ok' : `${r.error?.code}: ${r.error?.message}`);

defineCheck({
  name: 'css-zoom',
  title: 'Element commands under CSS zoom',
  description:
    'set and click on a form in a same-origin iframe with no zoom, CSS zoom on the page above it, on the iframe element, inside the framed page, and on a page scrolled to reach the frame; each value and click is read back in the page.',
  async run(args) {
    const cases = typeof args.cases === 'string' ? args.cases.split(',') : CASES;
    const { session } = await layer();
    const report: Record<string, Record<string, string>> = {};
    const failures: string[] = [];
    for (const kase of cases) {
      await withTab(`${FIXTURE_ORIGIN}/css-zoom.html?case=${kase}`, async tab => {
        const tabId = tab.tabId;
        await attach(tabId);
        for (
          let i = 0;
          i < 50 && (await evaluate<string>(tabId, undefined, 'document.title')) !== 'CSS zoom ready';
          i++
        )
          await sleep(100);
        // The frame's document attaches to the frame manager a moment after its load event.
        await sleep(300);
        const snap = await session.call('snapshot', { tabId, window: 'page' });
        const row: Record<string, string> = {};
        for (const [id, label] of [
          ['z1', 'Zoom field 1'],
          ['z4', 'Zoom field 4'],
        ]) {
          const r = await session.call('set', {
            tabId,
            target: { ref: refFor(snap, new RegExp(`textbox "${label}"`)) },
            value: `${kase}-${id}`,
          });
          const value = await evaluate<string>(tabId, undefined, `${FRAME}.document.getElementById('${id}').value`);
          row[id] = `${outcomeOf(r)} · value «${value}»`;
          if (!r.ok || value !== `${kase}-${id}`) failures.push(`${kase} ${id}: ${row[id]}`);
        }
        const click = await session.call('click', { tabId, target: { ref: refFor(snap, /button "Far button"/) } });
        const clicks = await evaluate<number>(tabId, undefined, `${FRAME}.farClicks`);
        row.far = `${outcomeOf(click)} · clicks ${clicks}`;
        if (!click.ok || clicks !== 1) failures.push(`${kase} far: ${row.far}`);
        report[kase] = row;
      });
    }
    if (failures.length) throw new Error(`CSS zoom: ${failures.join('; ')}\n${JSON.stringify(report, null, 2)}`);
    return report;
  },
});
