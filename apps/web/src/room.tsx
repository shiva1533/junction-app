import { Component, Suspense, lazy, useEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router';
import { ArrowLeft, LogOut, MessageCircle, Reply, Send, Users, X } from 'lucide-react';
import { emojis, sendInput, type Guest, type Junction, type Message } from '@junction/shared';
import { authorized, errorText, identity, request } from './api';
import { useChat } from './chat';
import { FriendsDialog, GuestSocialDialog, ModerationDialog } from './social';
import { Avatar, Badge, Button, Empty, Input, Logo, Notice, ProfileDialog, Spinner, Toast } from './ui';

const RoomVoice = lazy(() => import('./room-voice'));
type Chat = ReturnType<typeof useChat>;
class VoiceBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    return this.state.failed
      ? <Notice text="Voice controls could not load. Chat is still available." retry={() => window.location.reload()}/>
      : this.props.children;
  }
}
function ChatBubble({ message, own, chat, reply }: { message: Message; own?: string; chat: Chat; reply: () => void }) {
  return <article className="message">
    <Avatar avatar={message.sender.avatar}/>
    <div className="message-body">
      <div className="message-meta"><strong>{message.sender.nickname}</strong><time dateTime={message.createdAt}>{new Date(message.createdAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</time></div>
      {message.replyTo && <blockquote><strong>{message.replyTo.nickname}</strong> {message.replyTo.content}</blockquote>}
      <p>{message.content}</p>
      <div className="message-actions">
        <button type="button" disabled={!chat.connected} onClick={reply} aria-label={'Reply to ' + message.sender.nickname}><Reply size={15}/></button>
        {emojis.map(emoji => {
          const reacted = !!own && (message.reactions[emoji]?.includes(own) ?? false);
          return <button type="button" key={emoji} disabled={!chat.connected} aria-label={'React ' + emoji} aria-pressed={reacted}
            onClick={() => void chat.react(message.id, emoji)}>{emoji}{message.reactions[emoji]?.length ? ' ' + message.reactions[emoji]!.length : ''}</button>;
        })}
      </div>
    </div>
  </article>;
}
function ChatPanel({ chat, roomId }: { chat: Chat; roomId: string }) {
  const [content, setContent] = useState('');
  const [reply, setReply] = useState<Message | null>(null);
  const own = identity(state => state.session?.guest.guestId);
  const list = useRef<HTMLDivElement>(null);
  const lastTyping = useRef(0);
  const input = useRef<HTMLInputElement>(null);
  const follow = useRef(true);
  const latest = chat.messages.at(-1)?.id;
  useEffect(() => { if (list.current && follow.current) list.current.scrollTop = list.current.scrollHeight; }, [latest, chat.pending.length]);
  return <section className="chat-panel">
    <div className="panel-heading"><h2><MessageCircle size={18}/> Live chat</h2><span>{chat.connected ? 'Connected' : 'Offline'}</span></div>
    {chat.error && <Notice text={chat.error} retry={chat.retry}/>}
    <div className="message-list" ref={list} aria-label="Messages" onScroll={() => {
      const node = list.current;
      if (node) follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 120;
    }}>
      {chat.cursor && <Button disabled={chat.loading} onClick={() => void chat.older()}>{chat.loading ? 'Loading…' : 'Load older messages'}</Button>}
      {!chat.messages.length && !chat.pending.length && <Empty>{chat.connected ? 'No messages yet. Say hello!' : 'Chat messages appear after you connect.'}</Empty>}
      {chat.messages.map(message => <ChatBubble message={message} own={own} chat={chat} key={message.id} reply={() => { setReply(message); input.current?.focus(); }}/>)}
      {chat.pending.map(message => <article className="pending-message" key={message.clientMessageId}><p>{message.content}</p>
        <span>{message.failed ? 'Send failed' : 'Sending…'}</span>{message.failed && <Button disabled={!chat.connected} onClick={() => {
          const { failed: _failed, ...draft } = message;
          void chat.transmit(draft);
        }}>Retry</Button>}</article>)}
    </div>
    {chat.typing.some(person => person.guestId !== own) && <p className="typing">{chat.typing.filter(person => person.guestId !== own).map(person => person.nickname).join(', ')} typing…</p>}
    <form className="composer" onSubmit={event => {
      event.preventDefault();
      const draft = sendInput.safeParse({ roomId, content, replyTo: reply?.id, clientMessageId: crypto.randomUUID() });
      if (!draft.success || !chat.connected) return;
      follow.current = true;
      void chat.transmit(draft.data);
      setContent('');
      setReply(null);
      chat.typingEvent(false);
    }}>
      {reply && <div className="reply-preview"><span>Replying to {reply.sender.nickname}</span><Button type="button" aria-label="Cancel reply" onClick={() => setReply(null)}><X size={16}/></Button></div>}
      <div className="composer-row"><input ref={input} value={content} maxLength={1000} aria-label="Message" placeholder="Say something…" onChange={event => {
        setContent(event.target.value);
        if (Date.now() - lastTyping.current > 1500 || !event.target.value) {
          lastTyping.current = Date.now();
          chat.typingEvent(!!event.target.value);
        }
      }}/><Button className="primary" disabled={!chat.connected || !content.trim()} aria-label="Send message"><Send size={18}/></Button></div>
    </form>
  </section>;
}
export function RoomPage({ recovering, recoveryError, retry }: { recovering: boolean; recoveryError: string; retry: () => void }) {
  const { slug = '' } = useParams();
  return <RoomContent key={slug} roomId={slug} recovering={recovering} recoveryError={recoveryError} retry={retry}/>;
}
function RoomContent({ roomId, recovering, recoveryError, retry }: { roomId: string; recovering: boolean; recoveryError: string; retry: () => void }) {
  const navigate = useNavigate();
  const guest = identity(state => state.session?.guest);
  const guestId = guest?.guestId;
  const [joined, setJoined] = useState(false);
  const [joinError, setJoinError] = useState('');
  const [attempt, retryJoin] = useState(0);
  const [leaving, setLeaving] = useState(false);
  const [toast, setToast] = useState('');
  const [city, setCity] = useState('');
  const [category, setCategory] = useState('');
  const [social, setSocial] = useState<'friends' | Guest | null>(null);
  const [moderationOpen, setModerationOpen] = useState(false);
  const moderation = useQuery({ queryKey: ['moderation-access', guestId], enabled: !!guestId,
    queryFn: () => authorized<{ allowed: boolean }>('/moderation/access'), retry: false });
  const room = useQuery({ queryKey: ['room', roomId], queryFn: () => request<Junction>('/junctions/' + roomId), retry: false });
  const discovery = useQuery({ queryKey: ['discovery'], queryFn: () => request<{ rooms: Junction[] }>('/junctions'), retry: false });
  const chat = useChat(roomId, joined && !!guestId);
  useEffect(() => {
    if (!guestId || !room.isSuccess) return;
    let disposed = false;
    setJoinError('');
    void authorized('/junctions/' + roomId + '/join', 'POST').then(() => {
      if (!disposed) setJoined(true);
    }).catch(failure => {
      if (!disposed) setJoinError(errorText(failure));
    });
    return () => { disposed = true; setJoined(false); };
  }, [guestId, roomId, room.isSuccess, attempt]);

  async function leave(destination = '/') {
    if (leaving) return;
    setLeaving(true);
    try {
      if (joined) await authorized('/junctions/' + roomId + '/leave', 'POST');
      setJoined(false);
      void navigate(destination);
    } catch (failure) { setToast(errorText(failure)); }
    finally { setLeaving(false); }
  }

  return <main className="room-shell">
    <aside className="room-nav">
      <Link to="/" onClick={event => { event.preventDefault(); void leave(); }}><Logo/></Link>
      <Button onClick={() => void leave()} disabled={leaving}><ArrowLeft size={17}/> Back to Junctions</Button>
      <Input value={city} onChange={event => setCity(event.target.value)} placeholder="Find a city" aria-label="Find a city"/>
      <select aria-label="Room category" value={category} onChange={event => setCategory(event.target.value)}>
        <option value="">All categories</option>{[...new Set(discovery.data?.rooms.map(entry => entry.category))].map(value => <option key={value}>{value}</option>)}
      </select>
      <nav aria-label="City Junctions">{discovery.data?.rooms.filter(entry => entry.city.toLowerCase().includes(city.trim().toLowerCase()) && (!category || entry.category === category)).map(entry =>
        <Button disabled={leaving || entry.slug === roomId} key={entry.slug} onClick={() => void leave('/junction/' + entry.slug)}>{entry.city}</Button>)}</nav>
    </aside>
    <div className="room-main">
      <header className="room-header">
        <Button className="mobile-back" aria-label="Back to Junctions" onClick={() => void leave()} disabled={leaving}><ArrowLeft size={20}/></Button>
        <div>{room.data && <Badge>{room.data.category}</Badge>}<h1>{room.data?.name ?? 'Junction'}</h1></div>
        {guestId && <Button type="button" aria-label="Friends" onClick={() => setSocial('friends')}><Users size={17}/></Button>}
        {moderation.data?.allowed && <Button onClick={() => setModerationOpen(true)}>Voice moderation</Button>}
        <Button className="leave-room" onClick={() => void leave()} disabled={leaving}><LogOut size={18}/><span>{leaving ? 'Leaving…' : 'Leave Junction'}</span></Button>
      </header>
      {room.isPending && <Spinner label="Loading Junction"/>}
      {room.isError && <Notice text={errorText(room.error)} retry={() => void room.refetch()}/>}
      {recoveryError && <Notice text={recoveryError} retry={retry}/>}
      {room.isSuccess && recovering && <Spinner label="Recovering guest session"/>}
      {room.isSuccess && guestId && !joined && !joinError && <Spinner label="Joining Junction"/>}
      {joinError && <Notice text={joinError} retry={() => retryJoin(value => value + 1)}/>}
      {room.isSuccess && !recovering && !recoveryError && !guestId && <ProfileDialog close={() => void navigate('/')} complete={() => {}}/>}
      {room.isSuccess && (
        <details className="mobile-participants"><summary><Users size={16}/> {chat.connected ? chat.participants.length + ' online' : 'Presence unavailable'}</summary>
          <ParticipantList guests={chat.participants} own={guestId} open={setSocial}/></details>
      )}
      {joined && guest && <>
        <VoiceBoundary><Suspense fallback={<Spinner label="Loading voice controls"/>}>
          <RoomVoice roomId={roomId} socket={leaving ? null : chat.voiceSocket} guest={guest} openProfile={setSocial}/>
        </Suspense></VoiceBoundary>
        <ChatPanel chat={chat} roomId={roomId}/>
      </>}
    </div>
    <aside className="room-info"><h2>Room information</h2><p>{room.data?.description}</p>
      <h2><Users size={17}/> {chat.connected ? chat.participants.length + ' online' : 'Presence unavailable'}</h2>
      <ParticipantList guests={chat.participants} own={guestId} open={setSocial}/>
      <p className="room-status"><i className={chat.connected ? 'live-dot' : 'idle-dot'}/>{chat.connected ? 'Chat connected' : 'Chat offline'}</p>
    </aside>
    {moderationOpen && moderation.data?.allowed && <ModerationDialog roomId={roomId} close={() => setModerationOpen(false)}/>}
    {guestId && social === 'friends' && <FriendsDialog close={() => setSocial(null)}/>}
    {guestId && social && social !== 'friends' && <GuestSocialDialog key={social.guestId} guest={social} roomId={roomId} close={() => setSocial(null)}/>}
    {toast && <Toast text={toast} close={() => setToast('')}/>}
  </main>;
}
function ParticipantList({ guests, own, open }: { guests: Guest[]; own?: string; open: (guest: Guest) => void }) {
  return <ul className="participant-list">{guests.map(guest => <li key={guest.guestId}>
    {guest.guestId === own ? <><Avatar avatar={guest.avatar}/>{guest.nickname}</> :
      <button className="participant-profile" aria-label={'View profile for ' + guest.nickname} onClick={() => open(guest)}>
        <Avatar avatar={guest.avatar}/>{guest.nickname}
      </button>}
  </li>)}</ul>;
}
