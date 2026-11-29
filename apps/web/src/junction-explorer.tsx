import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Junction } from '@junction/shared';
import { errorText, request } from './api';
import { discoveryRooms } from './discovery-ranking';
import { Button, Dialog, Empty, Input, Notice, Spinner } from './ui';
import { junctionArtwork } from './junction-artwork';

type Catalog = { rooms: Junction[]; online: number; nextCursor?: string | null };
export const catalogKey = ['discovery', 'catalog'] as const;

export async function loadCatalog() {
  const first = await request<Catalog>('/junctions');
  let cursor = first.nextCursor;
  const rooms = [...first.rooms];
  while (cursor) {
    const next = await request<Catalog>('/junctions?after=' + encodeURIComponent(cursor));
    rooms.push(...next.rooms);
    if (next.nextCursor && next.nextCursor <= cursor) throw Error('The Junction directory could not be paged.');
    cursor = next.nextCursor;
  }
  return { rooms, online: first.online };
}

type View = 'All' | 'Active' | 'Available' | 'Recent';
export function JunctionExplorer({ roomId, recent, close, choose, working, error }: {
  roomId: string; recent: string[]; close: () => void; choose: (room: Junction, password?: string) => void;
  working: boolean; error: string;
}) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('');
  const [view, setView] = useState<View>('All');
  const [protectedRoom, setProtectedRoom] = useState<Junction>();
  const [password, setPassword] = useState('');
  const catalog = useQuery({ queryKey: catalogKey, queryFn: loadCatalog, staleTime: 15_000, retry: false });
  const all = catalog.data?.rooms ?? [];
  const rooms = discoveryRooms(all, { search: query, category, view: 'All', sort: 'Most Active', favorites: [] })
    .filter(room => view === 'Active' ? room.online > 0 || (room.voice ?? 0) > 0
      : view === 'Available' ? !room.full : view === 'Recent' ? recent.includes(room.slug) : true);
  if (view === 'Recent') rooms.sort((a, b) => recent.indexOf(a.slug) - recent.indexOf(b.slug));
  return <Dialog title="Explore Junctions" className="junction-explorer" close={close}>
    <div className="explorer-filters">
      <Input type="search" aria-label="Search Junctions" placeholder="Search by room or city" value={query} onChange={event => setQuery(event.target.value)}/>
      <select aria-label="Junction category" value={category} onChange={event => setCategory(event.target.value)}>
        <option value="">All categories</option>{[...new Set(all.map(room => room.category))].sort().map(category => <option key={category}>{category}</option>)}
      </select>
    </div>
    <div className="tabs" role="group" aria-label="Explorer filters">{(['All', 'Active', 'Available', 'Recent'] as const).map(value =>
      <Button key={value} aria-pressed={view === value} className={view === value ? 'selected' : ''} onClick={() => setView(value)}>{value}</Button>)}</div>
    {catalog.isPending && <Spinner label="Loading Junctions"/>}
    {catalog.isError && <Notice text={errorText(catalog.error)} retry={() => void catalog.refetch()}/>}
    {error && <Notice text={error}/>}
    {protectedRoom && <form className="explorer-password" onSubmit={event => {
      event.preventDefault();
      choose(protectedRoom, password);
    }}>
      <label>Room password for {protectedRoom.name}<Input type="password" required maxLength={128} value={password}
        onChange={event => setPassword(event.target.value)}/></label>
      <Button className="primary" disabled={working}>Switch with password</Button>
      <Button type="button" disabled={working} onClick={() => { setProtectedRoom(undefined); setPassword(''); }}>Cancel</Button>
    </form>}
    {catalog.isSuccess && !rooms.length && <Empty>No Junctions match these filters.</Empty>}
    <ul className="explorer-list">{rooms.map(room => <li key={room.slug} aria-current={roomId === room.slug ? 'true' : undefined}>
      <img src={junctionArtwork(room.image)} alt="" loading="lazy"/>
      <div><strong>{room.name}</strong><small>{room.city} · {room.category}</small>
        <small>{room.online} online · {room.voice ?? '—'} in voice</small></div>
      <Button disabled={working || roomId === room.slug || room.full} onClick={() => {
        if (room.protected) { setProtectedRoom(room); setPassword(''); }
        else { setProtectedRoom(undefined); choose(room); }
      }}>{roomId === room.slug ? 'Current' : room.full ? 'Full' : 'Switch'}</Button>
    </li>)}</ul>
  </Dialog>;
}
