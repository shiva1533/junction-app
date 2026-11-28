import type { Guest } from '@junction/shared';

export interface PresenceService {
  connect(socketId: string, guest: Guest): void;
  disconnect(socketId: string): string[];
  join(socketId: string, roomId: string): boolean;
  leave(socketId: string, roomId: string): boolean;
  has(socketId: string, roomId: string): boolean;
  participants(roomId: string): Guest[];
  update(guest: Guest): string[];
  count(): number;
  isOnline(guestId: string): boolean;
  shareRoom(first: string, second: string): boolean;
}
export class MemoryPresence implements PresenceService {
  private connections = new Map<string, { guest: Guest; rooms: Set<string> }>();
  private guests = new Map<string, Set<string>>();
  private rooms = new Map<string, Map<string, Set<string>>>();

  connect(socketId: string, guest: Guest) {
    this.connections.set(socketId, { guest, rooms: new Set() });
    const sockets = this.guests.get(guest.guestId) ?? new Set<string>();
    sockets.add(socketId);
    this.guests.set(guest.guestId, sockets);
  }

  join(socketId: string, roomId: string) {
    const connection = this.connections.get(socketId);
    if (!connection) return false;
    const guests = this.rooms.get(roomId) ?? new Map<string, Set<string>>();
    const sockets = guests.get(connection.guest.guestId) ?? new Set<string>();
    const joined = sockets.size === 0;
    sockets.add(socketId);
    guests.set(connection.guest.guestId, sockets);
    this.rooms.set(roomId, guests);
    connection.rooms.add(roomId);
    return joined;
  }

  leave(socketId: string, roomId: string) {
    const connection = this.connections.get(socketId);
    if (!connection?.rooms.delete(roomId)) return false;
    const guests = this.rooms.get(roomId);
    const sockets = guests?.get(connection.guest.guestId);
    sockets?.delete(socketId);
    if (sockets?.size) return false;
    guests?.delete(connection.guest.guestId);
    if (!guests?.size) this.rooms.delete(roomId);
    return true;
  }

  disconnect(socketId: string) {
    const connection = this.connections.get(socketId);
    if (!connection) return [];
    const changed = [...connection.rooms].filter(room => this.leave(socketId, room));
    const sockets = this.guests.get(connection.guest.guestId);
    sockets?.delete(socketId);
    if (!sockets?.size) this.guests.delete(connection.guest.guestId);
    this.connections.delete(socketId);
    return changed;
  }

  has(socketId: string, roomId: string) { return this.connections.get(socketId)?.rooms.has(roomId) ?? false; }

  participants(roomId: string) {
    return [...(this.rooms.get(roomId)?.values() ?? [])].flatMap(sockets => {
      const id = sockets.values().next().value;
      const connection = id ? this.connections.get(id) : undefined;
      return connection ? [connection.guest] : [];
    });
  }

  update(guest: Guest) {
    const rooms = new Set<string>();
    for (const socketId of this.guests.get(guest.guestId) ?? []) {
      const connection = this.connections.get(socketId);
      if (!connection) continue;
      connection.guest = guest;
      for (const room of connection.rooms) rooms.add(room);
    }
    return [...rooms];
  }

  count() { return this.guests.size; }
  isOnline(guestId: string) { return this.guests.has(guestId); }
  shareRoom(first: string, second: string) {
    for (const socket of this.guests.get(first) ?? []) {
      for (const room of this.connections.get(socket)?.rooms ?? []) {
        if (this.rooms.get(room)?.has(second)) return true;
      }
    }
    return false;
  }
}
