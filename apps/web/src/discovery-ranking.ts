import type { Junction } from '@junction/shared';

export type DiscoveryView = 'All' | 'Trending' | 'Recently Active' | 'Favorites';
export type DiscoverySort = 'Most Active' | 'Most Voice Participants' | 'Recently Active' | 'Recently Created';
const time = (value?: string | null) => Date.parse(value ?? '') || 0;
const activity = (room: Junction) => time(room.lastActivityAt);

export function discoveryRooms(rooms: Junction[], { search, category, view, sort, favorites }: {
  search: string; category: string; view: DiscoveryView; sort: DiscoverySort; favorites: string[];
}, now = Date.now()) {
  const words = search.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const recent = (room: Junction) => activity(room) > now - 86_400_000 && activity(room) <= now;
  const trending = (room: Junction) => room.online + 2 * (room.voice ?? 0) + (recent(room) ? 1 : 0);
  return rooms.filter(room => {
    const content = [room.name, room.city, room.category, room.topic, room.description].join(' ').toLowerCase();
    return room.visibility !== 'private' && room.kind !== 'direct' && room.kind !== 'group' &&
      (!category || room.category === category) && words.every(word => content.includes(word)) &&
      (view !== 'Favorites' || favorites.includes(room.slug)) &&
      (view !== 'Recently Active' || recent(room)) &&
      (view !== 'Trending' || recent(room) || room.online > 0 || (room.voice ?? 0) > 0);
  }).sort((a, b) => {
    const order = view === 'Trending' ? trending(b) - trending(a) :
      sort === 'Most Voice Participants' ? (b.voice ?? -1) - (a.voice ?? -1) :
      sort === 'Recently Active' ? activity(b) - activity(a) :
      sort === 'Recently Created' ? time(b.createdAt) - time(a.createdAt) : b.online - a.online;
    return order || activity(b) - activity(a) || a.slug.localeCompare(b.slug);
  });
}
