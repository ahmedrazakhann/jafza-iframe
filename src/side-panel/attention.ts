// Operator attention: a chime and the banner line for a prompt that waits for the operator. The agent itself is
// paused by the prompt (it waits for the answer), so this only makes the wait noticeable.
import type { OpenPrompt } from '@src/ui/protocol';

const LINES: Record<OpenPrompt['kind'], string> = {
  'write-card': 'Approval needed: the agent wants to change something on the page.',
  handover: 'Your action is needed: complete a step on the page yourself, then press Done.',
  'ask-takeover': 'Your action is needed: do a step on the page, then press Done.',
  'ask-input': 'The agent has a question for you.',
  'save-file': 'Approval needed: the agent wants to save a file.',
  confirm: 'The agent needs your confirmation.',
};

export const alertLine = (kind: OpenPrompt['kind']): string => LINES[kind] ?? LINES.confirm;

let beep: HTMLAudioElement | undefined;

/** Plays the sound once, to its end. Silent when Chrome has not allowed sound yet (no click in the panel); the banner is the signal then. */
export function playAlert(): void {
  beep ??= new Audio(chrome.runtime.getURL('/sounds/loud_beeps.mp3'));
  beep.currentTime = 0;
  void beep.play().catch(() => {});
}
