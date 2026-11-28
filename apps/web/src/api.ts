import type { OwnProfile, Profile, Session } from '@junction/shared';
import { create } from 'zustand';

const base = (import.meta.env.VITE_API_URL ?? '').replace(/\/$/, '');
export const socketUrl = base || undefined;
export const identity = create<{ session: Session | null }>(() => ({ session: null }));

export class RequestError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}
export async function request<T>(path: string, method = 'GET', body?: unknown, token?: string): Promise<T> {
  let response: Response;
  try {
    response = await fetch(base + '/api/v1' + path, {
      method, credentials: 'include', signal: AbortSignal.timeout(12000),
      headers: {
        ...(method !== 'GET' ? { 'X-Junction-Request': '1', 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
      },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
    });
  } catch { throw new RequestError(503, 'NETWORK', 'Junction is unreachable. Check your connection and retry.'); }
  const data = await response.json().catch(() => null);
  if (!response.ok && !data?.error && response.status >= 500) {
    throw new RequestError(response.status, 'API_UNAVAILABLE', 'The Junction API is unavailable. If you just started the app, wait for the API to finish connecting to MongoDB.');
  }
  if (!response.ok) throw new RequestError(response.status, data?.error?.code ?? 'REQUEST_FAILED', data?.error?.message ?? 'The request could not be completed.');
  return data as T;
}

let pendingRefresh: Promise<Session | null> | undefined;
const startupRetryDelays = [350, 750, 1500, 2500];
async function locked<T>(action: () => Promise<T>): Promise<T> {
  return navigator.locks ? navigator.locks.request('junction-guest-session', action) : action();
}
export function refresh(): Promise<Session | null> {
  pendingRefresh ??= locked(async () => {
    for (let attempt = 0; ; attempt++) {
      try {
        const session = await request<Session>('/auth/refresh', 'POST');
        identity.setState({ session });
        return session;
      } catch (error) {
        const delay = startupRetryDelays[attempt];
        if (error instanceof RequestError && delay !== undefined &&
          ['API_UNAVAILABLE', 'DATABASE_UNAVAILABLE', 'REFRESH_CHANGED'].includes(error.code)) {
          await new Promise(resolve => setTimeout(resolve, delay));
          continue;
        }
        if (error instanceof RequestError && error.status === 401) {
          identity.setState({ session: null });
          return null;
        }
        throw error;
      }
    }
  }).finally(() => { pendingRefresh = undefined; });
  return pendingRefresh;
}

export async function authorized<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  let session = identity.getState().session;
  if (!session || session.expiresAt - Date.now() < 10_000) session = await refresh();
  if (!session) throw new RequestError(401, 'SESSION_REQUIRED', 'Create a guest identity to continue.');
  try { return await request<T>(path, method, body, session.accessToken); }
  catch (error) {
    if (!(error instanceof RequestError) || error.status !== 401) throw error;
    const recovered = await refresh();
    if (!recovered) throw error;
    return request<T>(path, method, body, recovered.accessToken);
  }
}

export async function saveProfile(value: Omit<OwnProfile, 'guestId'> | Profile) {
  const current = identity.getState().session;
  if (current) {
    const guest = await authorized<OwnProfile>('/auth/profile', 'PATCH', value);
    const latest = identity.getState().session;
    if (latest?.guest.guestId === current.guest.guestId) identity.setState({ session: { ...latest, guest } });
    return;
  }
  try {
    const session = await locked(() => request<Session>('/auth/guest', 'POST', value));
    identity.setState({ session });
  } catch (error) {
    if (!(error instanceof RequestError) || error.code !== 'SESSION_EXISTS') throw error;
    if (!await refresh()) throw error;
    await saveProfile(value);
  }
}

export async function logout() {
  await locked(() => request('/auth/logout', 'POST'));
  identity.setState({ session: null });
}

export const errorText = (error: unknown) => error instanceof Error ? error.message : 'An unexpected error occurred.';
