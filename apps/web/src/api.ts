import type { OwnProfile, Profile, Session } from '@junction/shared';
import { create } from 'zustand';
import { leavePending, pendingRoomLeave, reconcileRoomLeaves } from './room-exits';

const base = (import.meta.env.VITE_API_URL ?? '').replace(/\/$/, '');
export const socketUrl = base || undefined;
export const profileImageUrl = (id: string) => base + '/api/v1/profile-images/' + encodeURIComponent(id);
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
        ...(method !== 'GET' ? { 'X-Junction-Request': '1', 'Content-Type': body instanceof ArrayBuffer ? 'application/octet-stream' : 'application/json' } : {}),
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
      },
      body: method === 'GET' ? undefined : body instanceof ArrayBuffer ? body : JSON.stringify(body ?? {}),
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
        if (error instanceof RequestError && (error.status === 401 || error.code === 'REFRESH_CHANGED')) {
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
  async function authenticated(current: Session) {
    const join = method === 'POST' ? /^\/junctions\/([a-z][a-z0-9-]{1,39})\/join$/.exec(path)?.[1] : undefined;
    const pendingExit = join && pendingRoomLeave(current.guest.guestId, join);
    if (pendingExit) await pendingExit.catch(() => {});
    const cleanup = reconcileRoomLeaves(current, id => request('/junctions/' + id + '/leave', 'POST', {}, current.accessToken));
    if (join && leavePending(current.guest.guestId, join)) {
      await cleanup;
      if (leavePending(current.guest.guestId, join)) {
        throw new RequestError(503, 'ROOM_EXIT_PENDING', 'Your previous room exit is still syncing. Retry joining when the connection is back.');
      }
    }
    return request<T>(path, method, body, current.accessToken);
  }
  try { return await authenticated(session); }
  catch (error) {
    if (!(error instanceof RequestError) || error.status !== 401) throw error;
    const recovered = await refresh();
    if (!recovered) throw error;
    return authenticated(recovered);
  }
}

export async function saveProfile(value: Omit<OwnProfile, 'guestId'> | Profile) {
  const current = identity.getState().session;
  if (current) {
    const guest = await authorized<OwnProfile>('/auth/profile', 'PATCH', value);
    applyOwnProfile(guest);
    return;
  }
  try {
    const session = await locked(() => request<Session>('/auth/guest', 'POST', value));
    identity.setState({ session });
  } catch (error) {
    if (!(error instanceof RequestError) || error.code !== 'SESSION_EXISTS') throw error;
    if (await refresh()) {
      await saveProfile(value);
    } else {
      const session = await locked(() => request<Session>('/auth/guest', 'POST', value));
      identity.setState({ session });
    }
  }
}

export function applyOwnProfile(guest: OwnProfile) {
  const session = identity.getState().session;
  if (session?.guest.guestId === guest.guestId && (guest.settingsVersion ?? 0) >= (session.guest.settingsVersion ?? 0)) {
    identity.setState({ session: { ...session, guest } });
  }
}

export async function logout() {
  await locked(() => request('/auth/logout', 'POST'));
  identity.setState({ session: null });
}

export async function accountAction(action: 'register' | 'login' | 'password' | 'recover', body: unknown) {
  const existing = identity.getState().session;
  const needsIdentity = action === 'password' || action === 'register' && !!existing;
  if (needsIdentity && existing && existing.expiresAt - Date.now() < 30_000) await refresh();
  return locked(async () => {
    const current = identity.getState().session;
    if (needsIdentity && (!current || current.guest.guestId !== existing?.guest.guestId)) {
      throw new RequestError(401, 'SESSION_REQUIRED', 'Your session changed. Return to your profile and try again.');
    }
    const { recoveryCode, ...session } = await request<Session & { recoveryCode?: string }>('/auth/' + action, 'POST',
      body, needsIdentity ? current?.accessToken : undefined);
    identity.setState({ session });
    return recoveryCode;
  });
}

export const errorText = (error: unknown) => error instanceof Error ? error.message : 'An unexpected error occurred.';
