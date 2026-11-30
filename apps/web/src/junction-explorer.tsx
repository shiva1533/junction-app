import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { SlidersHorizontal } from 'lucide-react';
import type { Junction } from '@junction/shared';
import { errorText, request } from './api';
import { discoveryRooms } from './discovery-ranking';
import { Button, Dialog, Empty, Input, JunctionCard, Notice, Spinner } from './ui';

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
  if (view === 'All') rooms.sort((a, b) => Number(b.slug === roomId) - Number(a.slug === roomId));
  return <Dialog title="Explore Junctions" className="junction-explorer" close={close}>
    <div className="explorer-tools">
      <Input type="search" aria-label="Search Junctions" placeholder="Search by room or city" value={query} onChange={event => setQuery(event.target.value)}/>
      <details className="explorer-filters">
        <summary className="button"><SlidersHorizontal size={16} aria-hidden="true"/> Filters</summary>
        <div className="explorer-filter-options">
          <select aria-label="Junction category" value={category} onChange={event => setCategory(event.target.value)}>
            <option value="">All categories</option>{[...new Set(all.map(room => room.category))].sort().map(category => <option key={category}>{category}</option>)}
          </select>
          <div className="tabs" role="group" aria-label="Explorer filters">{(['All', 'Active', 'Available', 'Recent'] as const).map(value =>
            <Button key={value} aria-pressed={view === value} className={view === value ? 'selected' : ''} onClick={() => setView(value)}>{value}</Button>)}</div>
        </div>
      </details>
    </div>
    <div className="explorer-feedback">
      {error && <Notice text={error}/>}
      {protectedRoom && <form className="explorer-password" onSubmit={event => {
        event.preventDefault();
        choose(protectedRoom, password);
      }}>
        <label>Room password for {protectedRoom.name}<Input type="password" autoFocus required maxLength={128} value={password}
          onChange={event => setPassword(event.target.value)}/></label>
        <Button className="primary" disabled={working}>Switch with password</Button>
        <Button type="button" disabled={working} onClick={() => { setProtectedRoom(undefined); setPassword(''); }}>Cancel</Button>
      </form>}
    </div>
    <div className="explorer-results">
      {catalog.isPending && <Spinner label="Loading Junctions"/>}
      {catalog.isError && <Notice text={errorText(catalog.error)} retry={() => void catalog.refetch()}/>}
      {catalog.isSuccess && !rooms.length && <Empty>No Junctions match these filters.</Empty>}
      <ul className="explorer-list">{rooms.map(room => <li key={room.slug}>
        <JunctionCard room={room} current={roomId === room.slug} disabled={working} join={() => {
          if (room.protected) { setProtectedRoom(room); setPassword(''); }
          else { setProtectedRoom(undefined); choose(room); }
        }}/>
      </li>)}</ul>
    </div>
  </Dialog>;
}
