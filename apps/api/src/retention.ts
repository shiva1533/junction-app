import { config, log } from './config.js';
import { Junctions, Messages } from './models.js';
import type { PresenceService } from './presence.js';
import { isConversation } from './room-access.js';

export function generationFilter(generation: number) {
  return generation === 0 ? { $or: [{ generation: 0 }, { generation: { $exists: false } }] } : { generation };
}

export function retentionDue(emptyAt: Date | null | undefined, now: number, grace: number) {
  return !!emptyAt && emptyAt.getTime() + grace <= now;
}

export function createRetention(presence: PresenceService, reset: (roomId: string, generation: number) => void) {
  const operations = new Map<string, Promise<unknown>>();
  const emptySince = new Map<string, Date>();
  let sweeping = false;
  function run<T>(roomId: string, operation: () => Promise<T>) {
    const action = (operations.get(roomId) ?? Promise.resolve()).catch(() => {}).then(operation);
    operations.set(roomId, action);
    return action.finally(() => { if (operations.get(roomId) === action) operations.delete(roomId); });
  }
  async function reconcile(roomId: string, joining = false) {
    const room = await Junctions.findOne({ slug: roomId, $or: [{ isActive: true }, { kind: 'custom', visibility: 'public' }] })
      .select('chatGeneration chatEmptyAt chatPurgeThrough chatCleared kind visibility emptyAt status isActive').lean();
    if (!room || isConversation(room)) { emptySince.delete(roomId); return; }
    if (room.kind === 'custom' && room.isActive) {
      const active = joining || presence.participants(roomId).length > 0;
      const emptyAt = active ? null : room.emptyAt ?? emptySince.get(roomId) ?? new Date();
      const expired = !!emptyAt && retentionDue(emptyAt, Date.now(), config.CUSTOM_ROOM_IDLE_MS);
      await Junctions.updateOne({ _id: room._id }, { $set: {
        emptyAt, status: expired ? 'expired' : active ? 'active' : 'empty',
        expiresAt: emptyAt ? new Date(emptyAt.getTime() + config.CUSTOM_ROOM_IDLE_MS) : null,
        ...(expired ? { isActive: false } : {}),
      } });
      if (room.visibility === 'private') { emptySince.delete(roomId); return; }
    }
    if (presence.participants(roomId).length) {
      if (room.chatEmptyAt) await Junctions.updateOne({ _id: room._id }, { $set: { chatEmptyAt: null } });
    } else {
      const emptyAt = room.chatEmptyAt ?? emptySince.get(roomId) ?? new Date();
      if (!room.chatCleared && retentionDue(emptyAt, Date.now(), config.ROOM_EMPTY_RETENTION_MS)) {
        const generation = room.chatGeneration ?? 0;
        // Commit a generation boundary before physical deletion. After a crash, the persisted watermark is enough to retry safely.
        await Junctions.updateOne({ _id: room._id }, {
          $inc: { chatGeneration: 1 }, $max: { chatPurgeThrough: generation },
          $set: { chatEmptyAt: joining ? null : emptyAt, chatCleared: !joining },
        });
        room.chatPurgeThrough = generation;
        reset(roomId, generation + 1);
      } else if (joining || !room.chatEmptyAt) {
        await Junctions.updateOne({ _id: room._id }, { $set: { chatEmptyAt: joining ? null : emptyAt, chatCleared: false } });
      }
    }
    emptySince.delete(roomId);
    if ((room.chatPurgeThrough ?? -1) >= 0) {
      const through = room.chatPurgeThrough!;
      try {
        await Messages.deleteMany({ roomId, $or: [{ generation: { $lte: through } }, { generation: { $exists: false } }] });
        await Junctions.updateOne({ _id: room._id, chatPurgeThrough: through }, { $set: { chatPurgeThrough: -1 } });
      } catch { log.warn('Chat purge will retry'); }
    }
  }
  return {
    run, reconcile,
    left(roomId: string) {
      if (presence.participants(roomId).length) return Promise.resolve();
      emptySince.set(roomId, new Date());
      return run(roomId, () => reconcile(roomId)).catch(() => { log.warn('Chat retention state will retry'); });
    },
    async flush() { await Promise.allSettled([...operations.values()]); },
    async sweep() {
      if (sweeping) return;
      sweeping = true;
      try {
        const rooms = await Junctions.find({ kind: { $nin: ['direct', 'group'] }, $and: [
          { $or: [{ isActive: true }, { kind: 'custom', visibility: 'public' }] }, { $or: [
          { kind: 'custom', isActive: true, $or: [{ emptyAt: null }, { expiresAt: { $lte: new Date() } }] },
          { visibility: { $ne: 'private' }, chatEmptyAt: null },
          { visibility: { $ne: 'private' }, chatCleared: { $ne: true }, chatEmptyAt: { $lte: new Date(Date.now() - config.ROOM_EMPTY_RETENTION_MS) } },
          { chatPurgeThrough: { $gte: 0 } },
        ] }] }).distinct('slug');
        await Promise.all(rooms.filter(roomId => !presence.participants(roomId).length || emptySince.has(roomId))
          .map(roomId => run(roomId, () => reconcile(roomId))));
      } finally { sweeping = false; }
    },
  };
}
