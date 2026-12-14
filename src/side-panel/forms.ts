// The Payloads tab's data. Form payloads come from chrome.storage.local (the local registry page puts them there);
// agent instructions come from the main backend, with the session the user logged in to (see auth.ts).
import { api } from './auth';

const PAYLOADS_KEY = 'nb_form_payloads'; // the same key as src/extension/form-push.ts

export interface FormPayload {
  id: number;
  name: string;
  /** The page it is for, without scheme or query: `trade.example.com/declaration/import/*`. */
  urlPattern: string;
  /** A JSON Schema or an XML schema, as text. */
  payloadSchema: string;
}

export interface AgentInstruction {
  id: number;
  name: string;
  instructions: string;
}

export interface FormsState {
  status: 'loading' | 'ready';
  payloads: FormPayload[];
  instructions: AgentInstruction[];
}

export const LOADING: FormsState = { status: 'loading', payloads: [], instructions: [] };

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const rows = (value: unknown): Array<Record<string, unknown>> => (Array.isArray(value) ? value : []);

async function loadPayloads(): Promise<FormPayload[]> {
  const stored = await chrome.storage.local.get(PAYLOADS_KEY);
  return rows(stored[PAYLOADS_KEY]).map(r => ({
    id: Number(r.id),
    name: text(r.name),
    urlPattern: text(r.urlPattern),
    payloadSchema: text(r.payloadSchema),
  }));
}

export async function loadForms(): Promise<FormsState> {
  const payloads = await loadPayloads();
  try {
    const { data } = await api.get('/api/agent-instructions');
    const instructions = rows((data as { data?: unknown } | null)?.data).map(r => ({
      id: Number(r.id),
      name: text(r.name),
      instructions: text(r.instructions),
    }));
    return { status: 'ready', payloads, instructions };
  } catch {
    // Without the backend (or its session) there are no instructions.
    return { status: 'ready', payloads, instructions: [] };
  }
}

/** The details to fill with, led by the chosen agent instruction. The rules are added by the backend on every model call. */
export function composeRunText(instruction: AgentInstruction | null, details: string): string {
  if (!instruction) return `Details:\n${details}`;
  return `Agent instruction for this form, "${instruction.name}" (the user chose it; follow it while you fill the form, but the safety rules come first):\n\n${instruction.instructions.trim()}\n\nDetails:\n${details}`;
}
