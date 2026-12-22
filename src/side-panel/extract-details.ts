// Upload document(s) → My details JSON. The files go to the backend, which holds the prompt and calls the model.
import { isAxiosError, isCancel } from 'axios';
import { api } from './auth';

export const MAX_FILE_BYTES = 4 * 1024 * 1024;

export type ExtractResult = { ok: true; details: string } | { ok: false; error: string; canceled?: boolean };

export async function detailsFromUpload(
  files: File[],
  signal?: AbortSignal,
  onUpload?: (fraction: number) => void,
): Promise<ExtractResult> {
  const tooBig = files.find(file => file.size > MAX_FILE_BYTES);
  if (tooBig) return { ok: false, error: `"${tooBig.name}" is larger than 4 MB.` };
  const form = new FormData();
  for (const file of files) form.append('files', file);
  try {
    const { data } = await api.post('/api/extract', form, {
      timeout: 180_000,
      signal,
      onUploadProgress: event => onUpload?.(event.total ? event.loaded / event.total : 0),
    });
    return { ok: true, details: JSON.stringify(data.data, null, 2) };
  } catch (error) {
    if (isCancel(error)) return { ok: false, error: 'Canceled.', canceled: true };
    const message = isAxiosError(error) ? (error.response?.data?.message ?? error.message) : String(error);
    return { ok: false, error: message };
  }
}
