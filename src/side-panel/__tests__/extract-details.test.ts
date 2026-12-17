import { AxiosError, CanceledError } from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { composeRunText } from '../forms';

const post = vi.fn();
vi.mock('../auth', () => ({ api: { post: (...args: unknown[]) => post(...args) } }));

import { detailsFromUpload, MAX_FILE_BYTES } from '../extract-details';

const file = (name: string, size = 10) => new File([new Uint8Array(size)], name);

beforeEach(() => {
  post.mockReset();
});

describe('detailsFromUpload', () => {
  it('sends the files as multipart form data and pretty-prints the JSON', async () => {
    post.mockResolvedValue({ data: { data: { a: 1 } } });
    const result = await detailsFromUpload([file('a.pdf'), file('b.png')]);
    expect(result).toEqual({ ok: true, details: '{\n  "a": 1\n}' });
    const [url, form, config] = post.mock.calls[0]!;
    expect(url).toBe('/api/extract');
    expect((form as FormData).getAll('files')).toHaveLength(2);
    expect(config.timeout).toBe(180_000);
  });

  it('rejects a file over 4 MB without calling the backend', async () => {
    const result = await detailsFromUpload([file('big.pdf', MAX_FILE_BYTES + 1)]);
    expect(result).toEqual({ ok: false, error: '"big.pdf" is larger than 4 MB.' });
    expect(post).not.toHaveBeenCalled();
  });

  it('accepts a file of exactly 4 MB', async () => {
    post.mockResolvedValue({ data: { data: { ok: 1 } } });
    expect((await detailsFromUpload([file('edge.pdf', MAX_FILE_BYTES)])).ok).toBe(true);
  });

  it('shows the backend message on failure', async () => {
    post.mockImplementation(async () => {
      throw new AxiosError('failed', 'ERR_BAD_REQUEST', undefined, undefined, { data: { message: 'Bad' } } as never);
    });
    expect(await detailsFromUpload([file('a.pdf')])).toEqual({ ok: false, error: 'Bad' });
  });

  it('reports a cancel without an error message', async () => {
    const abort = new AbortController();
    post.mockImplementation(async () => {
      throw new CanceledError();
    });
    const result = await detailsFromUpload([file('a.pdf')], abort.signal);
    expect(result).toMatchObject({ ok: false, canceled: true });
    expect(post.mock.calls[0]![2].signal).toBe(abort.signal);
  });
});

describe('composeRunText', () => {
  it('wraps details for the agent', () => {
    const text = composeRunText(null, '{"a":1}');
    expect(text).toContain('Details');
    expect(text).toContain('{"a":1}');
  });
});
