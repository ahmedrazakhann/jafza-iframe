// The backend session, by access token. Login returns a token; it is kept in chrome.storage.local and sent as a Bearer
// token with every call. The panel asks the backend who the token belongs to when it opens. The same token is the key
// for the model: the backend adds its rules to each model call and sends it to OpenAI with its own key.
import axios, { isAxiosError } from 'axios';
import { keysStorage, providersStorage, settingsStorage } from '@src/store/settings';
import type { ProviderConfig } from '@src/store/settings';

// The main backend. A build made with WXT_BACKEND_URL set (for a local backend) uses that instead.
export const BACKEND_URL = import.meta.env.WXT_BACKEND_URL || 'https://backend-chrome-plugin.gptglow.com';

const TOKEN_KEY = 'nb_auth_token';

export interface User {
  fullName: string | null;
  email: string;
}

export type LoginResult = { status: 'ok'; user: User } | { status: 'bad-credentials' | 'mfa' | 'failed' };

let token = '';

export const api = axios.create({ baseURL: BACKEND_URL, timeout: 10_000 });
api.interceptors.request.use(config => {
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

const saveToken = async (value: string) => {
  token = value;
  if (value) await chrome.storage.local.set({ [TOKEN_KEY]: value });
  else await chrome.storage.local.remove(TOKEN_KEY);
};

/** The signed-in user's name and email, from the backend (`data` is the usual response envelope). */
async function fetchUser(): Promise<User> {
  const { data } = await api.get('/api/me');
  const user = (data as { data: { fullName?: string | null; email: string } }).data;
  return { fullName: user.fullName ?? null, email: user.email };
}

const MODEL_PROVIDER_ID = 'twenty-backend';
const MODEL = 'gpt-6.1-sol';

async function syncModel(): Promise<void> {
  const provider: ProviderConfig = {
    id: MODEL_PROVIDER_ID,
    kind: 'openai',
    name: 'Twenty',
    baseUrl: `${BACKEND_URL}/api/llm`,
    models: [{ name: MODEL }],
  };
  await providersStorage.set(list => [...list.filter(p => p.id !== provider.id), provider]);
  await keysStorage.set(keys => ({ ...keys, [provider.id]: token }));
  await settingsStorage.set(s => ({ ...s, defaultModel: { providerId: provider.id, model: MODEL } }));
}

/** The user the stored token belongs to, or null when there is no token or the backend no longer accepts it. */
export async function restoreSession(): Promise<User | null> {
  token = ((await chrome.storage.local.get(TOKEN_KEY))[TOKEN_KEY] as string | undefined) ?? '';
  if (!token) return null;
  try {
    const user = await fetchUser();
    await syncModel();
    return user;
  } catch (error) {
    // Only a refused token ends the session; a backend that is down keeps it.
    if (isAxiosError(error) && error.response?.status === 401) await saveToken('');
    return null;
  }
}

export async function login(email: string, password: string): Promise<LoginResult> {
  try {
    const { data } = await api.post('/api/login', { email, password });
    const result = (data as { data?: { token?: string; requiresMfa?: boolean; requiresMfaSetup?: boolean } }).data;
    if (result?.requiresMfa || result?.requiresMfaSetup) return { status: 'mfa' };
    if (!result?.token) return { status: 'failed' };
    await saveToken(result.token);
    const user = await fetchUser();
    await syncModel();
    return { status: 'ok', user };
  } catch (error) {
    const status = isAxiosError(error) ? error.response?.status : undefined;
    return { status: status === 400 || status === 401 || status === 422 ? 'bad-credentials' : 'failed' };
  }
}

export async function logout(): Promise<void> {
  try {
    await api.post('/api/logout', {});
  } catch {
    // The token is dropped either way.
  }
  await saveToken('');
}
