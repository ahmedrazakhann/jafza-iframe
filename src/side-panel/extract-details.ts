// Upload document(s) → My details JSON using a shared nested form pattern (adapted per document).
// An optional payload example may soft-hint key names; it is not required for every form.
import { isAxiosError } from 'axios';
import { api } from './auth';

const MAX_CHARS = 100_000;
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_FILES = 8;

/** Pattern only — not a complete schema for every form. Extract adapts keys from the document. */
export const BASIC_FORM_PATTERN = `{
  "General Information": {
    "Declaration Header": {
      "Regime Type": "",
      "Declaration Type": "",
      "Cargo Channel (Outbound)": "",
      "Cargo Channel (Inbound)": "",
      "Client's Dec. Ref. No.": ""
    },
    "Person/Parties": {
      "Exporter's Code": "",
      "Importer's Code": "",
      "Cargo Handler's Code": "",
      "Agent's Code": "",
      "Exporting CW/FZ": ""
    },
    "Availability of Required Documents": {
      "Invoice": "",
      "AWB / BOL": "",
      "Packing List": "",
      "Cert. of Origin": ""
    }
  },
  "Shipping Details": {
    "General Shipping Details": {
      "Outbound - Shipping Details": {
        "Carrier Registration No": "",
        "Scheduled Date": "",
        "MAWB / BOL": "",
        "HAWB": ""
      },
      "Inbound - Shipping Details": {
        "Carrier Registration No": "",
        "Scheduled Date": "",
        "MAWB / BOL": "",
        "HAWB": ""
      },
      "Port Details": {
        "Original Load Port": "",
        "Port of Load": "",
        "Port of Discharge": "",
        "Destination Country": "",
        "Custom's Exit Point": ""
      },
      "Cargo Weight/Volume/Type": {
        "Net Weight": "",
        "Net Weight Unit": "",
        "Gross Weight": "",
        "Gross Weight Unit": "",
        "Cargo Type": ""
      }
    },
    "Package Details": [
      {
        "No. of packages": "",
        "Package Type": "",
        "Shipping Marks": ""
      }
    ],
    "Container Details": [
      {
        "Container No": "",
        "Seal No": "",
        "Container Size": "",
        "Container Type": ""
      }
    ]
  },
  "Invoice Details": [
    {
      "Invoice No": "",
      "Invoice Date": "",
      "Buyer": "",
      "Seller": "",
      "No. of Pages": "",
      "Invoice Type": "",
      "Terms of Delivery": "",
      "Value": "",
      "Currency": "",
      "Payment Term": "",
      "Line Items": [
        {
          "HS Code": "",
          "Goods Description": "",
          "Condition": "",
          "Country of Origin": "",
          "Statistical Quantity": "",
          "Weight": "",
          "Weight Unit": "",
          "Value of Goods": ""
        }
      ]
    }
  ],
  "Payment Details": {
    "Payment Mode": "",
    "Payment Reference": "",
    "Accept Declaration": "Leave unticked. Operator only."
  }
}`;

export type ExtractResult = { ok: true; details: string } | { ok: false; error: string };

export type ExtractOptions = {
  /** Optional example JSON for a similar form (soft template). Not required. */
  exampleSchema?: string;
  formName?: string;
};

type ContentPart =
  | { type: 'input_text'; text: string }
  | { type: 'input_file'; filename: string; file_data: string }
  | { type: 'input_image'; image_url: string };

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** Pretty-print JSON when the file is already structured details. */
export function normalizeStructuredDetails(raw: string): string | null {
  const text = stripBom(raw).trim();
  if (!text) return null;
  if (text.startsWith('<')) return text;
  if (text.startsWith('{') || text.startsWith('[')) {
    try {
      return JSON.stringify(JSON.parse(text), null, 2);
    } catch {
      return null;
    }
  }
  return null;
}

function collectText(node: unknown, into: string[]): void {
  if (typeof node === 'string') {
    if (node.trim()) into.push(node.trim());
    return;
  }
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) collectText(item, into);
    return;
  }
  const row = node as Record<string, unknown>;
  if (typeof row.output_text === 'string') collectText(row.output_text, into);
  if (typeof row.text === 'string') collectText(row.text, into);
  if (typeof row.refusal === 'string' && row.refusal.trim()) {
    throw new Error(`Model refused: ${row.refusal.trim()}`);
  }
  if ('output' in row) collectText(row.output, into);
  if ('content' in row) collectText(row.content, into);
  if ('summary' in row) collectText(row.summary, into);
}

function outputText(data: unknown): string {
  const parts: string[] = [];
  collectText(data, parts);
  return parts.join('\n').trim();
}

function responseHint(data: unknown): string {
  if (!data || typeof data !== 'object') return '';
  const row = data as {
    status?: unknown;
    incomplete_details?: { reason?: unknown };
    error?: { message?: unknown };
  };
  const bits: string[] = [];
  if (typeof row.status === 'string') bits.push(`status=${row.status}`);
  if (typeof row.incomplete_details?.reason === 'string') bits.push(row.incomplete_details.reason);
  if (typeof row.error?.message === 'string') bits.push(row.error.message);
  return bits.join('; ');
}

export function jsonFromModelText(text: string): string {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = (fenced ? fenced[1] : trimmed).trim();
  const start = body.search(/[{[]/);
  if (start < 0) throw new Error('The model did not return JSON.');
  const parsed: unknown = JSON.parse(body.slice(start));
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    (Array.isArray(parsed) ? !parsed.length : !Object.keys(parsed).length)
  ) {
    throw new Error('Extraction returned empty JSON. Try again with clearer document images.');
  }
  return JSON.stringify(parsed, null, 2);
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read the file.'));
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Could not read the file.'));
    };
    reader.readAsDataURL(file);
  });
}

async function extractWithLlm(parts: ContentPart[]): Promise<string> {
  try {
    const { data } = await api.post(
      '/api/llm/responses',
      {
        extract: true,
        text: { format: { type: 'json_object' } },
        input: [{ role: 'user', content: parts }],
      },
      { timeout: 180_000 },
    );
    const hint = responseHint(data);
    const text = outputText(data);
    if (!text) {
      throw new Error(
        hint ? `Empty model response (${hint}).` : 'Empty model response while extracting details.',
      );
    }
    return jsonFromModelText(text);
  } catch (error) {
    if (isAxiosError(error)) {
      const status = error.response?.status;
      const body = error.response?.data as
        | { error?: { message?: string } | string; message?: string }
        | string;
      let detail = '';
      if (typeof body === 'string') detail = body;
      else if (body && typeof body === 'object') {
        if (typeof body.error === 'string') detail = body.error;
        else if (body.error && typeof body.error === 'object' && body.error.message)
          detail = body.error.message;
        else if (typeof body.message === 'string') detail = body.message;
      }
      throw new Error(detail || (status ? `Request failed with status code ${status}` : error.message));
    }
    throw error;
  }
}

function isPdf(file: File): boolean {
  return file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
}

function isImage(file: File): boolean {
  return (
    /^image\/(png|jpe?g|gif|webp)$/i.test(file.type) || /\.(png|jpe?g|gif|webp)$/i.test(file.name)
  );
}

function isOffice(file: File): boolean {
  return /\.(docx?|xlsx?)$/i.test(file.name);
}

async function partsFromFile(file: File): Promise<ContentPart[] | ExtractResult> {
  if (!file.size) return { ok: false, error: `"${file.name}" is empty.` };
  if (file.size > MAX_FILE_BYTES) {
    return {
      ok: false,
      error: `"${file.name}" is too large (max ${MAX_FILE_BYTES / (1024 * 1024)} MB).`,
    };
  }
  if (isOffice(file)) {
    return {
      ok: false,
      error: `"${file.name}": Word/Excel are not supported. Use PDF, image, .json, .xml, or .txt.`,
    };
  }
  if (isPdf(file)) {
    return [
      { type: 'input_file', filename: file.name, file_data: await readAsDataUrl(file) },
      { type: 'input_text', text: `Document file: ${file.name}` },
    ];
  }
  if (isImage(file)) {
    return [
      { type: 'input_image', image_url: await readAsDataUrl(file) },
      { type: 'input_text', text: `Document image: ${file.name}` },
    ];
  }
  const raw = stripBom(await file.text()).trim();
  if (!raw) return { ok: false, error: `"${file.name}" is empty.` };
  const structured = normalizeStructuredDetails(raw);
  return [
    {
      type: 'input_text',
      text: `Document file: ${file.name}\n\n${(structured ?? raw).slice(0, MAX_CHARS)}`,
    },
  ];
}

/** Read uploaded files and build My details JSON from the shared form pattern + document content. */
export async function detailsFromUpload(
  files: File | File[],
  options: ExtractOptions = {},
): Promise<ExtractResult> {
  try {
    const list = (Array.isArray(files) ? files : [files]).filter(Boolean);
    if (!list.length) return { ok: false, error: 'No files selected.' };
    if (list.length > MAX_FILES) {
      return { ok: false, error: `Select at most ${MAX_FILES} files.` };
    }

    const parts: ContentPart[] = [];
    for (const file of list) {
      const built = await partsFromFile(file);
      if (!Array.isArray(built)) return built;
      parts.push(...built);
    }

    const example = options.exampleSchema?.trim();
    const guide = [
      'Build My details JSON for form filling from the uploaded document(s).',
      list.length > 1
        ? `These ${list.length} files are one submission. Merge all facts into one JSON object.`
        : `File: ${list[0]!.name}`,
      options.formName?.trim() ? `Optional form name hint: ${options.formName.trim()}` : '',
      '',
      'BASIC STRUCTURE PATTERN (adapt keys to this document; omit empty sections):',
      BASIC_FORM_PATTERN,
      example
        ? `\nOPTIONAL EXAMPLE FROM A SIMILAR FORM (soft template for key names only):\n${example.slice(0, MAX_CHARS)}`
        : '',
    ]
      .filter(Boolean)
      .join('\n');

    const details = await extractWithLlm([{ type: 'input_text', text: guide }, ...parts]);
    return { ok: true, details };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: message || 'Could not extract details from that file.' };
  }
}
