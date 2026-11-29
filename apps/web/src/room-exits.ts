import type { Session } from '@junction/shared';

const pending = new Map<string, Set<string>>();
const exited = new Map<string, Set<string>>();
const attempts = new Map<string, Promise<void>>();
const leaving = new Map<string, Promise<unknown>>();

function rooms(cache: Map<string, Set<string>>, kind: string, guestId: string) {
  const cached = cache.get(guestId);
  if (cached) return cached;
  let values: string[] = [];
  try {
    const stored: unknown = JSON.parse(sessionStorage.getItem('junction-' + kind + ':' + guestId) ?? '[]');
    if (Array.isArray(stored)) values = stored.filter(id => typeof id === 'string' && /^[a-z][a-z0-9-]{1,39}$/.test(id));
  } catch { /* Use in-memory state if browser storage is unavailable. */ }
  const result = new Set(values.slice(-40));
  cache.set(guestId, result);
  return result;
}

function save(kind: string, guestId: string, values: Set<string>) {
  if (values.size > 40) values.delete(values.values().next().value!);
  try { sessionStorage.setItem('junction-' + kind + ':' + guestId, JSON.stringify([...values])); }
  catch { /* Retain the in-memory copy. */ }
}

export function rememberExit(guestId: string, roomId: string) {
  const values = rooms(exited, 'exited', guestId);
  values.delete(roomId);
  values.add(roomId);
  save('exited', guestId, values);
}

export function wasExited(guestId: string, roomId: string) {
  return rooms(exited, 'exited', guestId).has(roomId);
}

export function forgetExit(guestId: string, roomId: string) {
  const values = rooms(exited, 'exited', guestId);
  if (values.delete(roomId)) save('exited', guestId, values);
}

export function queueRoomLeave(guestId: string, roomId: string) {
  const values = rooms(pending, 'pending-leaves', guestId);
  values.add(roomId);
  save('pending-leaves', guestId, values);
}

export function leavePending(guestId: string, roomId: string) {
  return rooms(pending, 'pending-leaves', guestId).has(roomId);
}

export function reconcileRoomLeaves(session: Session, exit: (roomId: string) => Promise<unknown>) {
  const guestId = session.guest.guestId;
  const running = attempts.get(guestId);
  if (running) return running;
  const outstanding = rooms(pending, 'pending-leaves', guestId);
  if (!outstanding.size) return;
  const attempt = Promise.allSettled([...outstanding].map(async id => {
    await exit(id);
    outstanding.delete(id);
  })).then(() => { save('pending-leaves', guestId, outstanding); })
    .finally(() => { attempts.delete(guestId); });
  attempts.set(guestId, attempt);
  return attempt;
}

export function trackRoomLeave(guestId: string, roomId: string, leave: () => Promise<unknown>) {
  const key = guestId + ':' + roomId;
  const pendingExit = leaving.get(key);
  if (pendingExit) return pendingExit;
  const exit = leave().catch(failure => {
    queueRoomLeave(guestId, roomId);
    throw failure;
  }).finally(() => { leaving.delete(key); });
  leaving.set(key, exit);
  return exit;
}

export function pendingRoomLeave(guestId: string, roomId: string) {
  return leaving.get(guestId + ':' + roomId);
}
