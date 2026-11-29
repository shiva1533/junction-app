import { expect, it } from 'vitest';
import type { Junction } from '@junction/shared';
import { discoveryRooms } from '../apps/web/src/discovery-ranking';

const now = Date.parse('2026-11-29T09:00:00Z');
function room(slug: string, overrides: Partial<Junction> = {}): Junction {
  return { slug, name: slug, city: 'Pune', description: '', category: 'Technology', lastActivityAt: null,
    online: 0, voice: 0, image: '', ...overrides };
}
const filters = { search: '', category: '', view: 'All', sort: 'Most Active', favorites: [] } as const;
const rooms = [
  room('big', { online: 4 }),
  room('voice', { online: 2, voice: 2, topic: 'Learning TypeScript' }),
  room('recent', { lastActivityAt: '2026-11-29T08:00:00Z', category: 'Study' }),
  room('newest', { createdAt: '2026-11-29T07:00:00Z' }),
  room('private', { visibility: 'private', online: 50 }),
];

it('searches public catalog metadata and applies category filters together', () => {
  expect(discoveryRooms(rooms, { ...filters, favorites: [], search: '  PUNE typescript ' }, now).map(room => room.slug)).toEqual(['voice']);
  expect(discoveryRooms(rooms, { ...filters, favorites: [], search: 'typescript', category: 'Study' }, now)).toEqual([]);
});

it('ranks public rooms by distinct real signals and honors recorded favorites', () => {
  const ids = (view: Partial<Parameters<typeof discoveryRooms>[1]>) =>
    discoveryRooms(rooms, { ...filters, favorites: [], ...view }, now).map(room => room.slug);
  expect(ids({})).toEqual(['big', 'voice', 'recent', 'newest']);
  expect(ids({ view: 'Trending' })).toEqual(['voice', 'big', 'recent']);
  expect(ids({ view: 'Recently Active' })).toEqual(['recent']);
  expect(ids({ sort: 'Recently Created' })[0]).toBe('newest');
  expect(ids({ sort: 'Most Voice Participants' })[0]).toBe('voice');
  expect(ids({ view: 'Favorites', favorites: ['voice', 'private'] })).toEqual(['voice']);
});
