import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation, useNavigate } from 'react-router';
import { ChevronDown, Clock3, Compass, DoorOpen, MessageCircle, PanelLeftClose, PanelLeftOpen, Plus, Search, Shuffle, Users, X } from 'lucide-react';
import type { Junction, OwnProfile } from '@junction/shared';
import { applyOwnProfile, authorized, errorText, identity, logout, request } from './api';
import { clearFriendNotice, openSettings } from './account-preferences';
import { Avatar, Button, Dialog, Empty, Input, JunctionCard, Logo, Notice, ProfileDialog, Skeleton, Spinner } from './ui';
import { ProfileCard } from './profile-card';
import { NavigationCount, useMobileLayout, useNavigationCounts } from './mobile-navigation';
import { discoveryRooms, type DiscoverySort, type DiscoveryView } from './discovery-ranking';

import { catalogKey, loadCatalog } from './junction-explorer';

type Destination = 'friends' | 'rooms' | 'create' | 'favorites';
type GuestAction = Destination | { favorite: Junction };
const views = ['All', 'Trending', 'Recently Active', 'Favorites'] as const;
const pageSize = 12;
const FriendsDialog = lazy(() => import('./social').then(module => ({ default: module.FriendsDialog })));
const CreateRoomDialog = lazy(() => import('./custom-rooms').then(module => ({ default: module.CreateRoomDialog })));
const MyRooms = lazy(() => import('./custom-rooms').then(module => ({ default: module.MyRooms })));

export function AccountMenu({ guest, fail }: { guest: OwnProfile; fail: (message: string) => void }) {
  const menu = useRef<HTMLDetailsElement>(null);
  const trigger = useRef<HTMLElement>(null);
  const [modal, setModal] = useState<'profile' | 'logout' | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  function close() {
    if (menu.current) menu.current.open = false;
    trigger.current?.focus();
  }
  useEffect(() => {
    function outside(event: PointerEvent) {
      if (menu.current?.open && !menu.current.contains(event.target as Node)) menu.current.open = false;
    }
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, []);
  return <><details className="discover-account" ref={menu} onKeyDown={event => {
    if (event.key === 'Escape' && menu.current?.open) { event.preventDefault(); close(); }
  }}>
    <summary ref={trigger} className="button" aria-label="Account menu">
      <Avatar avatar={guest.avatar} photo={guest.photo}/><ChevronDown size={14} aria-hidden="true"/>
    </summary>
    <div className="discover-account-list glass-popover">
      <strong>{guest.nickname}</strong>
      <small>{guest.username ? '@' + guest.username : 'Guest identity'}</small>
      <Button onClick={() => { close(); setModal('profile'); }}>My Profile</Button>
      {(['Account Settings', 'Appearance', 'Notifications', 'Account Recovery'] as const).map(label =>
        <Button key={label} onClick={() => {
          close();
          openSettings(label === 'Appearance' || label === 'Notifications' ? label : label === 'Account Recovery' ? 'Recovery' : 'Profile');
        }}>{label}</Button>)}
      {!guest.username && <Link className="button" to="/account?mode=register" onClick={close}>Upgrade to an account</Link>}
      <Button onClick={() => { close(); setModal('logout'); }}>{guest.username ? 'Log out' : 'End guest session'}</Button>
    </div>
  </details>
    {modal === 'profile' && <Dialog title="My Profile" close={() => setModal(null)}><ProfileCard person={guest}/></Dialog>}
    {modal === 'logout' && <Dialog title={guest.username ? 'Log out?' : 'End guest session?'} close={() => setModal(null)}>
      {!guest.username && <p>Your temporary identity will be signed out and cannot be recovered.</p>}
      <div className="form-actions"><Button disabled={signingOut} className="danger" onClick={() => {
        setSigningOut(true);
        void logout().catch(error => {
          fail(errorText(error));
          setModal(null);
          setSigningOut(false);
        });
      }}>{signingOut ? 'Signing out…' : 'Confirm sign out'}</Button></div>
    </Dialog>}
  </>;
}

export function Discovery({ recovering, recoveryError, retry }: { recovering: boolean; recoveryError: string; retry: () => void }) {
  const navigate = useNavigate();
  const location = useLocation();
  const mobile = useMobileLayout();
  const section = new URLSearchParams(location.search).get('section');
  const primarySection = section === 'rooms' || section === 'friends' ? section : null;
  const cache = useQueryClient();
  const guest = identity(state => state.session?.guest);
  const [search, setSearch] = useState('');
  const [keyword, setKeyword] = useState('');
  const [category, setCategory] = useState('');
  const [view, setView] = useState<DiscoveryView>('All');
  const [sort, setSort] = useState<DiscoverySort>('Most Active');
  const [limit, setLimit] = useState(pageSize);
  const [dialog, setDialog] = useState<Junction | null>(null);
  const [overlay, setOverlay] = useState<Destination | null>(null);
  const [gate, setGate] = useState<GuestAction | null>(null);
  const [failure, setFailure] = useState('');
  const [random, setRandom] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [pendingFavorites, setPendingFavorites] = useState<string[]>();
  const [introDismissed, setIntroDismissed] = useState(() => {
    try { return localStorage.getItem('junction-discovery-intro') === 'dismissed'; } catch { return false; }
  });
  const result = useQuery({ queryKey: catalogKey, queryFn: loadCatalog, staleTime: 15_000, refetchInterval: 20_000, retry: false });
  const { pending, unread } = useNavigationCounts(true);
  const all = result.data?.rooms ?? [];
  const favorites = guest ? pendingFavorites ?? guest.favoriteRooms ?? [] : [];
  const activeView = !guest && view === 'Favorites' ? 'All' : view;
  const categories = [...new Set(all.map(room => room.category))].filter(value => value !== 'City').sort();
  const cityOnly = category === 'City';
  const rooms = discoveryRooms(cityOnly ? all.filter(room => !room.kind || room.category === 'City') : all,
    { search: keyword, category: cityOnly ? '' : category, view: activeView, sort, favorites });
  const recent = (guest?.recentRooms ?? []).flatMap(slug => {
    const room = all.find(entry => entry.slug === slug);
    return room && (!category || room.category === category || cityOnly && !room.kind) ? [room] : [];
  }).slice(0, 4);
  const loadingSearch = search !== keyword;
  const unavailable = recovering || !!recoveryError;
  const directory = useRef<HTMLElement>(null);
  const scroll = () => directory.current?.scrollIntoView();

  useEffect(() => {
    const timer = window.setTimeout(() => { setKeyword(search); setLimit(pageSize); }, 250);
    return () => window.clearTimeout(timer);
  }, [search]);

  function selectView(next: DiscoveryView, jump = false) {
    setView(next);
    setSort(next === 'Recently Active' ? 'Recently Active' : 'Most Active');
    setLimit(pageSize);
    if (jump) scroll();
  }
  const sectionTools = guest && primarySection;
  function closePrimary() {
    if (location.state?.mobileSection && location.key !== 'default') void navigate(-1);
    else void navigate('/', { replace: true });
  }

  useEffect(() => {
    if (primarySection === 'friends' && guest) clearFriendNotice();
  }, [primarySection, guest?.guestId]);

  function go(destination: Destination, knownGuest = !!guest) {
    if (!knownGuest) { setGate(destination); return; }
    if (destination === 'favorites') { selectView('Favorites', true); return; }
    if (destination === 'friends') clearFriendNotice();
    setOverlay(destination);
  }
  const closePrimaryIfOpen = () => { if (primarySection) void navigate("/", { replace: true }); };
  function join(room: Junction) {
    if (guest) void navigate('/junction/' + room.slug);
    else setDialog(room);
  }
  async function joinRandom() {
    setRandom(true);
    setFailure('');
    try { join(await (guest ? authorized<Junction>('/junctions/random') : request<Junction>('/junctions/random'))); }
    catch (error) { setFailure(errorText(error)); }
    finally { setRandom(false); }
  }
  async function favorite(room: Junction) {
    if (pendingFavorites) return;
    const profile = identity.getState().session?.guest;
    if (!profile) { setGate({ favorite: room }); return; }
    const saved = profile.favoriteRooms ?? [];
    const next = saved.includes(room.slug) ? saved.filter(slug => slug !== room.slug) : [...saved, room.slug];
    if (next.length > 5) { setFailure('Save up to five favorite Junctions.'); return; }
    setPendingFavorites(next);
    setFailure('');
    try { applyOwnProfile(await authorized<OwnProfile>('/account/profile', 'PATCH', { favoriteRooms: next })); }
    catch (error) { setFailure(errorText(error)); }
    finally { setPendingFavorites(undefined); }
  }
  return <div className="discovery-shell discover-layout" data-nav-collapsed={collapsed}>
    <aside className="discovery-sidebar glass-sidebar glass-navigation">
      <Link className="discover-side-logo" to="/" aria-label="Junction home" onClick={() => { setSearch(''); setKeyword(''); setCategory(''); selectView('All'); window.scrollTo(0, 0); }}><Logo/></Link>
      <nav id="discovery-navigation" aria-label="Discovery navigation">
        <Button aria-label="Discover" title="Discover" aria-current={primarySection ? undefined : "page"} onClick={() => { closePrimaryIfOpen(); setSearch(''); setKeyword(''); setCategory(''); selectView('All', true); }}>
          <Compass size={19}/><span>Discover</span></Button>
        <Link className="button" to="/messages" aria-label="Messages" title="Messages"><MessageCircle size={19}/><span>Messages</span>
          <NavigationCount count={unread} description="unread conversations"/></Link>
        <Button aria-label="Friends" title="Friends" disabled={unavailable} onClick={() => go('friends')}><Users size={19}/><span>Friends</span>
          <NavigationCount count={pending} description="pending friend requests"/></Button>
        <Button aria-label="My Rooms" title="My Rooms" disabled={unavailable} onClick={() => go('rooms')}><DoorOpen size={19}/><span>My Rooms</span></Button>
      </nav>
      <Button className="discover-nav-toggle" aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} aria-expanded={!collapsed} aria-controls="discovery-navigation"
        onClick={() => setCollapsed(value => !value)}>{collapsed ? <PanelLeftOpen size={18}/> : <PanelLeftClose size={18}/>}<span>Collapse</span></Button>
    </aside>
    <div className="discovery-content">
      <header className="site-header"><div className="header-inner">
        <Link to="/" aria-label="Junction home"><Logo/></Link>
        <div className="header-actions">
          {result.data && <span className="online-total"><i className={result.data.online ? 'live-dot' : 'idle-dot'} aria-hidden="true"/>
            {result.data.online} online</span>}
          {guest ? <AccountMenu guest={guest} fail={setFailure}/> : <Link className="button" to="/account">Log in</Link>}
        </div>
      </div></header>
      <main className="discovery">
        {mobile && primarySection ? <Suspense fallback={<Spinner label="Loading Junction tools"/>}>
          {sectionTools === 'friends' && <FriendsDialog close={closePrimary} embedded/>}
          {sectionTools === 'rooms' && <MyRooms close={closePrimary} embedded/>}
          {!guest && (unavailable ? recoveryError ? <Notice text={recoveryError} retry={retry}/> : <Spinner label="Recovering guest session"/> :
            <ProfileDialog accountNext="/" close={closePrimary} complete={() => {}}/>)}
        </Suspense> : <>
        <section className="hero">
          <div className="hero-content">
            <h1>Explore Rooms</h1>
            <p>Join a room to talk, chat, or vibe together. No sign-up needed.</p>
            <div className="discover-directory-actions">
              <Button className="primary" disabled={random || unavailable} onClick={() => void joinRandom()}><Shuffle size={17}/>{random ? 'Finding a Junction…' : 'Join Random'}</Button>
              <Button disabled={unavailable} onClick={() => go('create')}><Plus size={17}/> Create Room</Button>
            </div>
          </div>
          <img className="hero-art" src="/headphones.webp" alt="" width={540} height={540} fetchPriority="high"/>
        </section>
        {recoveryError && <Notice text={recoveryError} retry={retry}/>}
        {location.state?.exitNotice === true && <Notice text="You left the Junction on this device. Server cleanup could not be confirmed. It retries with your next authenticated request."/>}
        {failure && <Notice text={failure}/>}
        {guest && !introDismissed && !guest.recentRooms?.length && <div className="discover-intro">
          <Compass size={20}/><p>Pick a Junction and join the conversation. Your microphone stays off until you turn it on.</p>
          <Button aria-label="Dismiss discovery tip" onClick={() => {
            setIntroDismissed(true);
            try { localStorage.setItem('junction-discovery-intro', 'dismissed'); } catch { /* Dismissed for this visit. */ }
          }}><X size={16}/></Button>
        </div>}
        <section id="junctions" ref={directory} className="directory" aria-labelledby="discover-heading">
          <div className="section-heading"><h2 id="discover-heading">Discover Junctions</h2>
            {result.data && <span className="discover-result">{all.length} public {all.length === 1 ? 'room' : 'rooms'}</span>}
          </div>
          <div className="discover-toolbar">
            <form role="search" className="search" onSubmit={event => { event.preventDefault(); setKeyword(search); setLimit(pageSize); }}>
              <Search size={17} aria-hidden="true"/><Input type="search" maxLength={100} value={search}
                onChange={event => setSearch(event.target.value)} placeholder="Search rooms or cities" aria-label="Search Junctions"
                onKeyDown={event => { if (event.key === 'Escape') setSearch(''); }}/>
            </form>
            {activeView !== 'Trending' && <label><span className="sr-only">Sort Junctions</span><select value={sort}
              onChange={event => { setSort(event.target.value as DiscoverySort); setLimit(pageSize); }}>
              <option>Most Active</option><option>Most Voice Participants</option><option>Recently Active</option>
              {all.some(room => room.createdAt) && <option>Recently Created</option>}
            </select></label>}
          </div>
          <div className="discover-categories" role="group" aria-label="Filter by category">
            {['', 'City', ...categories].map(value => <Button key={value} aria-pressed={value === category}
              onClick={() => { setCategory(value); setLimit(pageSize); }}>{value || 'All Rooms'}</Button>)}
          </div>
          <div className="discover-views">
            <div className="tabs" role="group" aria-label="Discovery views">{views.map(label =>
              <Button className={label === activeView ? 'selected' : ''} aria-pressed={label === activeView} key={label}
                disabled={label === 'Favorites' && unavailable} onClick={() => label === 'Favorites' ? go('favorites') : selectView(label)}>{label}</Button>)}</div>
          <p className="discover-result" role="status">{loadingSearch ? 'Searching Junctions…' :
            result.data && (keyword.trim() || category || activeView !== 'All') ?
              rooms.length + (rooms.length === 1 ? ' Junction' : ' Junctions') : ''}</p>
          </div>
          {result.isPending && <Skeleton/>}
          {result.isError && <Notice text={errorText(result.error)} retry={() => void result.refetch()}/>}
          {!result.isPending && !result.isError && (!rooms.length
            ? <Empty>{keyword.trim() ? 'No Junctions match your search.' :
              activeView === 'Favorites' ? 'Save a Junction with the star on its card.' : 'No Junctions match these filters.'}</Empty>
            : <div className="card-grid">{rooms.slice(0, limit).map(room => <JunctionCard key={room.slug} room={room}
              disabled={unavailable} join={() => join(room)} favorite={favorites.includes(room.slug)}
              onFavorite={unavailable || pendingFavorites ? undefined : () => void favorite(room)}/>)}</div>)}
          {rooms.length > limit && <Button className="discover-more" onClick={() => setLimit(value => value + pageSize)}>Show more Junctions</Button>}
        </section>
        {!keyword.trim() && activeView === 'All' && !!recent.length && <section className="discover-recent" aria-labelledby="recent-heading">
          <h2 id="recent-heading"><Clock3 size={19}/> Recent visits</h2><ul>{recent.map(room => <li key={room.slug}>
            <Link className="button" to={'/junction/' + room.slug}>{room.name}</Link></li>)}</ul>
        </section>}
        </>}
      </main>
    </div>
    <Suspense fallback={<div className="toast"><Spinner label="Loading Junction tools"/></div>}>
    {!mobile && sectionTools === 'friends' && <FriendsDialog close={closePrimary}/>}
    {!mobile && sectionTools === 'rooms' && <MyRooms close={closePrimary}/>}
    {overlay === 'friends' && guest && <FriendsDialog close={() => setOverlay(null)}/>}
    {overlay === 'rooms' && guest && <MyRooms close={() => setOverlay(null)}/>}
    {overlay === 'create' && guest && <CreateRoomDialog close={() => setOverlay(null)} created={id => {
      setOverlay(null);
      void cache.invalidateQueries({ queryKey: ['discovery'] });
      void cache.invalidateQueries({ queryKey: ['my-rooms'] });
      void navigate('/junction/' + id);
    }}/>}
    </Suspense>
    {gate && <ProfileDialog accountNext="/" close={() => setGate(null)} complete={() => {
      setGate(null);
      if (typeof gate === 'string') go(gate, true);
      else void favorite(gate.favorite);
    }}/>}
    {dialog && <ProfileDialog accountNext={'/junction/' + dialog.slug} close={() => setDialog(null)} complete={() => {
      void navigate('/junction/' + dialog.slug);
      setDialog(null);
    }}/>}
  </div>;
}
