import { lazy, Suspense, useCallback, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router';
import { ArrowLeft, Bell, BellOff, DoorOpen, MessageCircle, Plus, Users } from 'lucide-react';
import { avatars, type Conversation, type FriendsPage, type Guest, type OwnProfile } from '@junction/shared';
import { authorized, errorText, identity } from './api';
import { clearFriendNotice, useFriendNotice } from './account-preferences';
import { useChat } from './chat';
import { ChatPanel } from './room';
import { AccountMenu } from './discovery';
import { FriendsDialog, GuestSocialDialog } from './social';
import { Avatar, Button, Dialog, Empty, Input, Logo, Notice, ProfileDialog, Spinner } from './ui';

const Voice = lazy(() => import('./room-voice'));
const views = ['All', 'Direct', 'Groups', 'Unread'] as const;

export default function MessagesPage({ recovering, recoveryError, retry }: { recovering: boolean; recoveryError: string; retry: () => void }) {
  const session = identity(state => state.session);
  const guest = session?.guest;
  const { id } = useParams();
  const navigate = useNavigate();
  const cache = useQueryClient();
  const [search, setSearch] = useState('');
  const [accountError, setAccountError] = useState('');
  const [view, setView] = useState<typeof views[number]>('All');
  const [dialog, setDialog] = useState<'direct' | 'group' | 'friends' | 'guest' | null>(null);
  const socialUnread = useFriendNotice();
  const guestId = guest?.guestId;
  const queryKey = ['conversations', guest?.guestId];
  const list = useQuery({ queryKey, enabled: !!guest, queryFn: () => authorized<Conversation[]>('/conversations'), refetchInterval: 25_000 });
  const current = list.data?.find(conversation => conversation.id === id);
  const visible = (list.data ?? []).filter(conversation => conversation.name.toLowerCase().includes(search.trim().toLowerCase()) &&
    (view === 'All' || view === 'Direct' && conversation.kind === 'direct' || view === 'Groups' && conversation.kind === 'group' || view === 'Unread' && conversation.unread > 0));

  return <main className={'inbox' + (current ? ' inbox-selected' : '')}>
    <aside className="inbox-list glass-sidebar">
      <header className="inbox-brand"><Link to="/" aria-label="Junction home"><Logo/></Link>
        {guest && <AccountMenu guest={guest} fail={setAccountError}/>}</header>
      <div className="panel-heading"><h1>Messages</h1></div>
      {guest && <nav className="inbox-desktop-links" aria-label="Social navigation">
        <Button onClick={() => { clearFriendNotice(); setDialog('friends'); }}><Users size={16}/> Friends {socialUnread && <i className="live-dot" aria-label="Unread friend updates"/>}</Button>
        <Link className="button" to="/?section=rooms"><DoorOpen size={16}/> My Rooms</Link>
      </nav>}
      {accountError && <Notice text={accountError}/>}
      {recovering && <Spinner label="Recovering session"/>}
      {recoveryError && <Notice text={recoveryError} retry={retry}/>}
      {!guest && !recovering && !recoveryError && <div className="form-actions">
        <Link className="button primary" to="/account?next=/messages">Log in</Link>
        <Button onClick={() => setDialog('guest')}>Continue as guest</Button></div>}
      {guest && <>
        <Input aria-label="Search conversations" placeholder="Search conversations" value={search} onChange={event => setSearch(event.target.value)}/>
        <div className="tabs inbox-tabs" aria-label="Filter conversations">{views.map(value => <Button key={value} aria-pressed={value === view}
          className={view === value ? 'selected' : ''} onClick={() => setView(value)}>{value}</Button>)}</div>
        <div className="form-actions"><Button onClick={() => setDialog('direct')}><MessageCircle size={16}/> New message</Button>
          <Button onClick={() => setDialog('group')}><Plus size={16}/> New group</Button></div>
        {list.isPending && <Spinner label="Loading conversations"/>}
        {list.error && <Notice text={errorText(list.error)} retry={() => void list.refetch()}/>}
        {list.isSuccess && !visible.length && <Empty>No conversations match this view.</Empty>}
        <nav aria-label="Conversations">{visible.map(item => <Link key={item.id} className="inbox-item" aria-current={id === item.id ? 'page' : undefined} to={'/messages/' + item.id}>
          <Avatar avatar={item.avatar} photo={item.kind === 'direct' ? item.members.find(member => member.guestId !== guestId)?.photo : undefined}/>
          <span className="inbox-preview"><strong>{item.name}</strong><small>{item.blocked ? 'Access paused by a block' : item.last?.content ?? 'Start the conversation'}</small>
            {item.online !== undefined && <small>{item.online ? 'Online' : 'Offline'}</small>}</span>
          <span className="inbox-meta">{item.last && <time dateTime={item.last.createdAt}>{new Date(item.last.createdAt).toLocaleDateString([], { month: 'short', day: 'numeric' })}</time>}
            {!!item.unread && <span className="inbox-unread" aria-label={item.unread + ' unread messages'}>{item.unread}</span>}</span>
        </Link>)}</nav>
      </>}
    </aside>
    {guest && current ? <ConversationPanel key={current.id} guest={guest} conversation={current}/> :
      <section className="inbox-placeholder glass-panel"><Empty>{id && list.isSuccess ? 'This conversation is unavailable.' : 'Choose a conversation.'}</Empty></section>}
    {dialog === 'guest' && <ProfileDialog close={() => setDialog(null)} complete={() => setDialog(null)}/>}
    {dialog === 'friends' && <FriendsDialog close={() => setDialog(null)}/>}
    {guest && (dialog === 'direct' || dialog === 'group') && <ConversationBuilder kind={dialog} own={guest.guestId}
      close={() => setDialog(null)} complete={async roomId => {
        if (roomId) {
          await cache.invalidateQueries({ queryKey });
          void navigate('/messages/' + roomId);
        }
        setDialog(null);
      }}/>}
  </main>;
}

export function ConversationOverlay({ guest, id, close }: { guest: OwnProfile; id: string; close: () => void }) {
  const conversations = useQuery({ queryKey: ['conversations', guest.guestId],
    queryFn: () => authorized<Conversation[]>('/conversations'), staleTime: 20_000 });
  const conversation = conversations.data?.find(item => item.id === id);
  return <Dialog title="Messages" className="room-message-dialog" close={close}>
    {conversation ? <ConversationPanel guest={guest} conversation={conversation} close={close}/> :
      conversations.isPending ? <Spinner label="Loading conversation"/> :
      conversations.isError ? <Notice text={errorText(conversations.error)} retry={() => void conversations.refetch()}/> :
      <Empty>This conversation is unavailable.</Empty>}
  </Dialog>;
}

function ConversationPanel({ guest, conversation, close }: { guest: OwnProfile; conversation: Conversation; close?: () => void }) {
  const chat = useChat(conversation.id, !conversation.blocked);
  const [manage, setManage] = useState(false);
  const [person, setPerson] = useState<Guest | null>(null);
  const [error, setError] = useState('');
  const [leaving, setLeaving] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [muting, setMuting] = useState(false);
  const read = useRef('');
  const navigate = useNavigate();
  const cache = useQueryClient();
  const mark = useCallback((id: string) => {
    if (!chat.connected || id <= read.current || document.visibilityState !== 'visible' || !document.hasFocus()) return;
    read.current = id;
    void authorized('/conversations/' + conversation.id + '/read', 'POST', { messageId: id }).catch(() => {
      if (read.current === id) read.current = '';
    });
  }, [chat.connected, conversation.id]);
  const members = conversation.members.filter(member => member.guestId !== guest.guestId);
  async function leave() {
    setLeaving(true); setError('');
    try {
      await authorized('/conversations/' + conversation.id + '/members', 'PATCH', { action: 'leave' });
      await cache.invalidateQueries({ queryKey: ['conversations', guest.guestId] });
      if (close) close();
      else void navigate('/messages');
    } catch (failure) { setError(errorText(failure)); }
    finally { setLeaving(false); }
  }
  async function toggleMute() {
    setMuting(true); setError('');
    try {
      await authorized('/conversations/' + conversation.id + '/notifications', 'PATCH', { muted: !conversation.muted });
      await cache.invalidateQueries({ queryKey: ['conversations', guest.guestId] });
    } catch (failure) { setError(errorText(failure)); }
    finally { setMuting(false); }
  }
  return <section className="inbox-thread glass-panel">
    <header className="inbox-thread-header">
      {!close && <Link className="button" to="/messages" aria-label="Back to conversations"><ArrowLeft size={18}/></Link>}
      <Avatar avatar={conversation.avatar} photo={conversation.kind === 'direct' ? members[0]?.photo : undefined}/><div><h2>{conversation.name}</h2>
        <small>{conversation.kind === 'group' ? conversation.members.length + ' members' :
          conversation.online === undefined ? 'Private conversation' : conversation.online ? 'Online' : 'Offline'}</small></div>
      {conversation.kind === 'direct' && members[0] && <Button onClick={() => setPerson(members[0])}>Profile</Button>}
      {conversation.kind === 'group' && <Button onClick={() => setManage(true)}>Members</Button>}
      {!conversation.blocked && <Button className="thread-notifications" disabled={muting} onClick={() => void toggleMute()}
        aria-label={conversation.muted ? 'Unmute conversation' : 'Mute conversation'}
        title={conversation.muted ? 'Unmute conversation' : 'Mute conversation'}>
        {conversation.muted ? <BellOff size={17} aria-hidden="true"/> : <Bell size={17} aria-hidden="true"/>}</Button>}
      {!close && <div className="thread-settings"><AccountMenu guest={guest} fail={setError}/></div>}
    </header>
    {error && <Notice text={error}/>}
    {conversation.blocked ? <Notice text="A block prevents you from opening this group. You can leave it from Members."/> :
      chat.removed ? <Notice text="You no longer have access to this conversation."/> : <>
      {!close && conversation.kind === 'direct' && <Suspense fallback={<Spinner label="Loading voice call"/>}>
        <Voice directCall roomId={conversation.id} guest={guest} socket={chat.voiceSocket} openProfile={setPerson}/>
      </Suspense>}
      <ChatPanel chat={chat} roomId={conversation.id} peerRead={conversation.peerRead} groupChat={conversation.kind === 'group'} onRead={mark}/>
    </>}
    {person && <GuestSocialDialog guest={person} roomId={conversation.id} close={() => setPerson(null)}/>}
    {manage && <Dialog title="Group members" close={() => { setManage(false); setConfirm(false); }}>
      {error && <Notice text={error}/>}
      <div className="social-list">{conversation.members.map(member => <div className="social-person" key={member.guestId}>
        <span className="social-name"><Avatar avatar={member.avatar} photo={member.photo}/>{member.nickname}{member.guestId === guest.guestId ? ' (you)' : ''}</span>
        {conversation.owner && member.guestId !== guest.guestId && <Button className="danger" disabled={leaving} onClick={() => {
          setLeaving(true); setError('');
          void authorized('/conversations/' + conversation.id + '/members', 'PATCH', { action: 'remove', guestId: member.guestId })
            .then(() => cache.invalidateQueries({ queryKey: ['conversations', guest.guestId] })).catch(failure => setError(errorText(failure)))
            .finally(() => setLeaving(false));
        }}>Remove {member.nickname}</Button>}
      </div>)}</div>
      {conversation.owner && <FriendPicker own={guest.guestId} exclude={conversation.members.map(member => member.guestId)}
        single submitLabel="Add to group" action={async ids => {
          await authorized('/conversations/' + conversation.id + '/members', 'PATCH', { action: 'add', guestId: ids[0] });
          await cache.invalidateQueries({ queryKey: ['conversations', guest.guestId] });
        }}/>}
      {confirm ? <div className="form-actions"><Button className="danger" disabled={leaving} onClick={() => void leave()}>Confirm leave</Button>
        <Button onClick={() => setConfirm(false)}>Stay in group</Button></div> :
        <Button onClick={() => setConfirm(true)}>Leave group</Button>}
    </Dialog>}
  </section>;
}

function ConversationBuilder({ kind, own, close, complete }: { kind: 'direct' | 'group'; own: string; close: () => void; complete: (roomId?: string) => Promise<void> }) {
  const [name, setName] = useState('');
  const [avatar, setAvatar] = useState<Guest['avatar']>('moon');
  return <Dialog title={kind === 'direct' ? 'New message' : 'New private group'} close={close}>
    {kind === 'group' && <>
      <label>Group name <Input value={name} maxLength={40} onChange={event => setName(event.target.value)}/></label>
      <label>Group avatar <select value={avatar} onChange={event => setAvatar(event.target.value as Guest['avatar'])}>
        {avatars.map(value => <option key={value}>{value}</option>)}</select></label>
    </>}
    <FriendPicker own={own} single={kind === 'direct'} submitLabel={kind === 'direct' ? 'Open conversation' : 'Create group'}
      disabled={kind === 'group' && name.trim().length < 2} action={async ids => {
        const { roomId } = await authorized<{ roomId: string }>('/conversations', 'POST',
          kind === 'direct' ? { kind, guestId: ids[0] } : { kind, name, avatar, members: ids });
        await complete(roomId);
      }}/>
  </Dialog>;
}

function FriendPicker({ own, single, submitLabel, exclude = [], disabled, action }: {
  own: string; single: boolean; submitLabel: string; exclude?: string[]; disabled?: boolean; action: (ids: string[]) => Promise<void>;
}) {
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);
  const friends = useQuery({ queryKey: ['social', own, 'picker'], queryFn: async () => {
    const people: FriendsPage['people'] = [];
    let cursor: string | null = null;
    do {
      const page: FriendsPage = await authorized<FriendsPage>('/friends' + (cursor ? '?before=' + cursor : ''));
      people.push(...page.people);
      cursor = page.cursor;
    } while (cursor && people.length < 120);
    return people;
  } });
  const people = (friends.data ?? []).filter(friend => !exclude.includes(friend.guestId) && friend.nickname.toLowerCase().includes(search.trim().toLowerCase()));
  const eligible = selected.filter(id => !exclude.includes(id));
  return <form onSubmit={event => {
    event.preventDefault();
    if (!eligible.length || disabled || busy) return;
    setBusy(true); setFailure('');
    void action(eligible).then(() => setSelected([])).catch(error => setFailure(errorText(error))).finally(() => setBusy(false));
  }}>
    <label>Search friends <Input value={search} onChange={event => setSearch(event.target.value)}/></label>
    {friends.isPending && <Spinner label="Loading friends"/>}
    {friends.error && <Notice text={errorText(friends.error)}/>}
    {friends.isSuccess && !people.length && <Empty>No eligible friends match your search.</Empty>}
    <div className="friend-picker">{people.map(friend => <label className="social-check" key={friend.guestId}>
      <input type={single ? 'radio' : 'checkbox'} name="selected-friend" checked={selected.includes(friend.guestId)}
        disabled={!single && selected.length >= 19 && !selected.includes(friend.guestId)}
        onChange={event => setSelected(previous => single ? [friend.guestId] : event.target.checked
          ? [...previous, friend.guestId] : previous.filter(id => id !== friend.guestId))}/>
      <Avatar avatar={friend.avatar} photo={friend.photo}/>{friend.nickname}</label>)}</div>
    {failure && <Notice text={failure}/>}
    <Button className="primary" disabled={busy || disabled || !eligible.length}>{busy ? 'Saving…' : submitLabel}</Button>
  </form>;
}
