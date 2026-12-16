// Form payloads (target JSON shapes) and agent instructions for the Fill form panel.
import { api } from './auth';

const PAYLOADS_KEY = 'nb_form_payloads'; // the same key as src/extension/form-push.ts

export interface FormPayload {
  id: number;
  name: string;
  /** The page it is for, without scheme or query: `trade.example.com/declaration/import/*`. */
  urlPattern: string;
  /** Example / target My details JSON for this form, as text. */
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

function mapPayload(r: Record<string, unknown>): FormPayload {
  const schema = r.payloadSchema;
  return {
    id: Number(r.id),
    name: text(r.name),
    urlPattern: text(r.urlPattern),
    payloadSchema: typeof schema === 'string' ? schema : schema != null ? JSON.stringify(schema, null, 2) : '',
  };
}

async function loadLocalPayloads(): Promise<FormPayload[]> {
  const stored = await chrome.storage.local.get(PAYLOADS_KEY);
  return rows(stored[PAYLOADS_KEY]).map(mapPayload);
}

async function loadBackendPayloads(): Promise<FormPayload[]> {
  const { data } = await api.get('/api/form-payloads');
  return rows((data as { data?: unknown } | null)?.data).map(mapPayload);
}

function mergePayloads(backend: FormPayload[], local: FormPayload[]): FormPayload[] {
  const byId = new Map<number, FormPayload>();
  for (const row of backend) if (row.id) byId.set(row.id, row);
  for (const row of local) if (row.id) byId.set(row.id, row);
  return [...byId.values()].sort((a, b) => a.id - b.id);
}

export async function loadForms(): Promise<FormsState> {
  const local = await loadLocalPayloads();
  try {
    const [backend, instructionsRes] = await Promise.all([
      loadBackendPayloads(),
      api.get('/api/agent-instructions'),
    ]);
    const instructions = rows((instructionsRes.data as { data?: unknown } | null)?.data).map(r => ({
      id: Number(r.id),
      name: text(r.name),
      instructions: text(r.instructions),
    }));
    return { status: 'ready', payloads: mergePayloads(backend, local), instructions };
  } catch {
    return { status: 'ready', payloads: local, instructions: [] };
  }
}

/** Details JSON for this form, plus optional agent instruction. Safety rules come from the backend. */
export function composeRunText(instruction: AgentInstruction | null, details: string): string {
  const body = `Details (JSON for this form — match keys/values to the live page fields by meaning; ask_user if unsure):\n${details}`;
  if (!instruction) return body;
  return `Agent instruction for this form, "${instruction.name}" (the user chose it; follow it while you fill the form, but the safety rules come first):\n\n${instruction.instructions.trim()}\n\n${body}`;
}
