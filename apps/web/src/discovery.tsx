import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { ArrowDown, Globe2, Search, UserRound, Users } from 'lucide-react';
import type { ClientEvents, Junction, ServerEvents } from '@junction/shared';
import type { Socket } from 'socket.io-client';
import { io } from 'socket.io-client';
import { errorText, identity, refresh, request, socketUrl } from './api';
import { Avatar, Button, Empty, Input, JunctionCard, Logo, Notice, ProfileDialog, Skeleton } from './ui';
import { FriendsDialog } from './social';

const tabs = ['All Junctions', 'Trending', 'Popular', 'Recently Active'] as const;
export function Discovery({ recovering, recoveryError, retry }: { recovering: boolean; recoveryError: string; retry: () => void }) {
  const navigate = useNavigate();
  const cache = useQueryClient();
  const session = identity(state => state.session);
  const guest = session?.guest;
  const guestId = guest?.guestId;
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('All categories');
  const [tab, setTab] = useState<typeof tabs[number]>('All Junctions');
  const [dialog, setDialog] = useState<Junction | 'profile' | null>(null);
  const [friendsOpen, setFriendsOpen] = useState(false);
  const result = useQuery({
    queryKey: ['discovery'], queryFn: () => request<{ rooms: Junction[]; online: number }>('/junctions'),
    refetchInterval: 5000, retry: false,
  });
  const token = session?.accessToken;
  const expiresAt = session?.expiresAt;
  useEffect(() => {
    if (!token || !expiresAt) return;
    const socket: Socket<ServerEvents, ClientEvents> = io(socketUrl, { auth: { token }, timeout: 8000, reconnectionDelayMax: 5000 });
    const refreshSocial = () => { void cache.invalidateQueries({ queryKey: ['social', guestId] }); };
    socket.on('connect', refreshSocial);
    socket.on('social:updated', refreshSocial);
    const timer = window.setTimeout(() => { void refresh().catch(() => {}); }, Math.max(0, expiresAt - Date.now() - 30_000));
    socket.on('connect_error', error => {
      if (error.message === 'SESSION_REQUIRED') void refresh().catch(() => {});
    });
    return () => { window.clearTimeout(timer); socket.removeAllListeners(); socket.disconnect(); };
  }, [token, expiresAt, guestId, cache]);
  const all = result.data?.rooms ?? [];
  const recent = (room: Junction) => !!room.lastActivityAt && Date.now() - Date.parse(room.lastActivityAt) < 86_400_000;
  const activity = (room: Junction) => Date.parse(room.lastActivityAt ?? '1970-01-01');
  const rooms = all.filter(room => room.city.toLowerCase().includes(search.toLowerCase().trim()) &&
    (category === 'All categories' || category === room.category) &&
    (tab !== 'Trending' || (room.online > 0 && recent(room))) &&
    (tab !== 'Popular' || room.online > 0) && (tab !== 'Recently Active' || recent(room)));
  if (tab === 'Trending' || tab === 'Popular') rooms.sort((a, b) => b.online - a.online || activity(b) - activity(a));
  if (tab === 'Recently Active') rooms.sort((a, b) => activity(b) - activity(a));
  function join(room: Junction) {
    if (guest) void navigate('/junction/' + room.slug);
    else setDialog(room);
  }
  return <>
    <header className="site-header"><div className="header-inner">
      <a href="/" aria-label="Junction home"><Logo/></a>
      <label className="search"><Search size={18}/><Input value={search} onChange={event => setSearch(event.target.value)} placeholder="Search cities" aria-label="Search cities"/></label>
      <div className="header-actions"><span className="online-total"><i className="live-dot"/>{result.data ? result.data.online + ' online' : 'Online count unavailable'}</span>
      {guest && <Button aria-label="Friends" onClick={() => setFriendsOpen(true)}><Users size={18}/></Button>}
      <Button aria-label="Guest profile" onClick={() => setDialog('profile')} disabled={recovering || !!recoveryError}>{guest ? <Avatar avatar={guest.avatar}/> : <UserRound size={19}/>}</Button></div>
    </div></header>
    <main className="discovery">
      <section className="hero">
        <div className="hero-content"><span className="hero-label"><Globe2 size={15}/> Live city conversations</span>
          <h1>Every city has a conversation. <em>Find yours.</em></h1>
          <p>Join live conversations, meet new people, and discover communities from anywhere.</p>
          <a className="button primary" href="#junctions">Explore Junctions <ArrowDown size={16}/></a>
        </div>
        <img className="hero-art" src="/cities/hero.svg" alt=""/>
      </section>
      {recoveryError && <Notice text={recoveryError} retry={retry}/>}
      <section id="junctions" className="directory">
        <div className="section-heading"><h2>Explore Junctions</h2>
          <Button disabled={!rooms.length || recovering || !!recoveryError} onClick={() => {
            const room = rooms[Math.floor(Math.random() * rooms.length)];
            if (room) join(room);
          }}>Random Junction</Button>
          <label><span className="sr-only">Filter by category</span><select value={category} onChange={event => setCategory(event.target.value)}>
            {['All categories', ...new Set(all.map(value => value.category))].map(value => <option key={value}>{value}</option>)}
          </select></label>
        </div>
        <div className="tabs" aria-label="Discovery views">{tabs.map(label => <Button className={label === tab ? 'selected' : ''} aria-pressed={label === tab} key={label} onClick={() => setTab(label)}>{label}</Button>)}</div>
        {result.isPending && <Skeleton/>}
        {result.isError && <Notice text={errorText(result.error)} retry={() => void result.refetch()}/>}
        {!result.isPending && !result.isError && (!rooms.length
          ? <Empty>{search ? 'No Junctions match your search.' : 'No Junctions match this view yet.'}</Empty>
          : <div className="card-grid">{rooms.map(room => <JunctionCard key={room.slug} room={room} disabled={recovering || !!recoveryError} join={() => join(room)}/>)}</div>)}
      </section>
    </main>
    {friendsOpen && guest && <FriendsDialog close={() => setFriendsOpen(false)}/>}
    {dialog && <ProfileDialog canReset={dialog === 'profile'} rooms={all} close={() => setDialog(null)} complete={() => {
      if (dialog !== 'profile') void navigate('/junction/' + dialog.slug);
      setDialog(null);
    }}/>}
  </>;
}
