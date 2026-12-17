// Upload document(s) → My details JSON. The files go to the backend, which holds the prompt and calls the model.
import { isAxiosError } from 'axios';
import { api } from './auth';

export type ExtractResult = { ok: true; details: string } | { ok: false; error: string };

export async function detailsFromUpload(files: File[]): Promise<ExtractResult> {
  const form = new FormData();
  for (const file of files) form.append('files', file);
  try {
    const { data } = await api.post('/api/extract', form, { timeout: 180_000 });
    return { ok: true, details: JSON.stringify(data.data, null, 2) };
  } catch (error) {
    const message = isAxiosError(error) ? (error.response?.data?.message ?? error.message) : String(error);
    return { ok: false, error: message };
  }
}
