import { Component, Fragment, Suspense, lazy, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, matchPath, useLocation, useNavigate, useNavigationType } from 'react-router';
import { ChevronLeft, Compass, Ellipsis, Info, LogOut, Menu, MessageCircle, Reply, Send, Shuffle, Users, X } from 'lucide-react';
import { emojis, sendInput, type Guest, type Junction, type Message } from '@junction/shared';
import { authorized, errorText, identity, refresh, request } from './api';
import { useChat } from './chat';
import { AccountMenu } from './discovery';
import { FriendsDialog, GuestSocialDialog, ModerationDialog, ReportGuest } from './social';
import { ManageRoom } from './custom-rooms';
import { JunctionExplorer, catalogKey, loadCatalog } from './junction-explorer';
import { dismissConversation, RoomMessageAlerts } from './room-message-alerts';
import { useSettingsOpen } from './account-preferences';
import { forgetExit, queueRoomLeave, rememberExit, trackRoomLeave, wasExited } from './room-exits';
import { Avatar, Button, Dialog, Disclosure, Input, Logo, Notice, ProfileDialog, Spinner, Toast } from './ui';
import { junctionArtwork } from './junction-artwork';

const RoomVoice = lazy(() => import('./room-voice'));
const ConversationOverlay = lazy(() => import('./messages').then(module => ({ default: module.ConversationOverlay })));
let switchedAdmission: { roomId: string; guestId: string } | undefined;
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
function ChatBubble({ message, own, chat, reply, parent, grouped }: {
  message: Message; own?: string; chat: Chat; reply: () => void; parent?: Message; grouped: boolean;
}) {
  const [mode, setMode] = useState<'edit' | 'remove' | 'report' | null>(null);
  const [content, setContent] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const actions = useRef<HTMLDetailsElement>(null);
  const activeReactions = emojis.filter(emoji => !!message.reactions[emoji]?.length);
  function closeActions(restoreFocus = true) {
    if (!actions.current) return;
    actions.current.open = false;
    if (restoreFocus) actions.current.querySelector('summary')?.focus();
  }
  async function change(value?: string) {
    setBusy(true);
    setFailure('');
    try { await chat.change(message.id, value); setMode(null); }
    catch (error) { setFailure(errorText(error)); }
    finally { setBusy(false); }
  }
  return <article className={'message' + (grouped ? ' message-grouped' : '')} data-own={own === message.sender.guestId}>
    {!grouped && <Avatar avatar={message.sender.avatar} photo={message.sender.photo}/>}
    <div className="message-body">
      <div className="message-meta">{!grouped && <><strong>{message.sender.nickname}</strong><time dateTime={message.createdAt}>{new Date(message.createdAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</time></>}
        {message.editedAt && !message.deleted && <span className="edited">Edited</span>}</div>
      {message.replyTo && <blockquote><strong>{message.replyTo.nickname}</strong> {parent ? parent.deleted ? 'Message deleted' : parent.content.slice(0, 160) : message.replyTo.content}</blockquote>}
      <p className={message.deleted ? 'message-deleted' : 'message-text'}>{message.deleted ? 'Message deleted' : message.content}</p>
      {!message.deleted && <>
      {failure && <Notice text={failure}/>}
      {!!activeReactions.length && <div className="message-reactions" aria-label="Reactions">{activeReactions.map(emoji => {
          const reacted = !!own && (message.reactions[emoji]?.includes(own) ?? false);
          return <button type="button" key={emoji} disabled={!chat.connected} aria-label={'React ' + emoji} aria-pressed={reacted}
            onClick={() => void chat.react(message.id, emoji)}>{emoji} {message.reactions[emoji]?.length}</button>;
      })}</div>}
      <details ref={actions} name="chat-message-actions" className="message-menu" onKeyDown={event => {
        if (event.key === 'Escape' && actions.current?.open) { event.stopPropagation(); closeActions(); }
      }}>
        <summary aria-label="Message actions" title="Message actions"><Ellipsis size={17}/></summary>
        <div className="message-action-group">
          <div className="message-actions" aria-label="Add reaction">{emojis.map(emoji => <button type="button" key={emoji}
            disabled={!chat.connected} aria-label={'Choose reaction ' + emoji} aria-pressed={!!own && !!message.reactions[emoji]?.includes(own)}
            onClick={() => { void chat.react(message.id, emoji); closeActions(); }}>{emoji}</button>)}</div>
          <Button type="button" disabled={!chat.connected} onClick={() => { closeActions(false); reply(); }}
            aria-label={'Reply to ' + message.sender.nickname}><Reply size={15}/> Reply</Button>
          {own === message.sender.guestId ? <>
            {Date.now() - Date.parse(message.createdAt) < 900_000 && <Button onClick={() => { closeActions(false); setContent(message.content); setMode('edit'); }}>Edit</Button>}
            <Button onClick={() => { closeActions(false); setMode('remove'); }}>Delete</Button>
          </> : <Button onClick={() => { closeActions(); setMode('report'); }}>Report message</Button>}
        </div>
      </details>
      {mode === 'edit' && <form className="message-edit" onSubmit={event => { event.preventDefault(); if (!busy && content.trim()) void change(content); }}>
        <Input autoFocus aria-label="Edit message" value={content} maxLength={1000} onChange={event => setContent(event.target.value)}/>
        <Button className="primary" disabled={busy || !content.trim()}>Save edit</Button>
        <Button type="button" disabled={busy} onClick={() => setMode(null)}>Cancel</Button></form>}
      {mode === 'remove' && <div className="message-edit"><Button autoFocus className="danger" disabled={busy} onClick={() => void change()}>Delete message</Button>
        <Button disabled={busy} onClick={() => setMode(null)}>Cancel</Button></div>}
      {mode === 'report' && <Dialog title="Report message" close={() => setMode(null)}>
        <ReportGuest guest={message.sender} roomId={message.roomId} messageId={message.id}/>
      </Dialog>}
      </>}
    </div>
  </article>;
}
export function ChatPanel({ chat, roomId, peerRead, groupChat = false, onRead, closeChat }: {
  chat: Chat; roomId: string; peerRead?: string; groupChat?: boolean; onRead?: (messageId: string) => void;
  closeChat?: () => void;
}) {
  const [content, setContent] = useState('');
  const [reply, setReply] = useState<Message | null>(null);
  const [unread, setUnread] = useState(0);
  const own = identity(state => state.session?.guest.guestId);
  const list = useRef<HTMLDivElement>(null);
  const lastTyping = useRef(0);
  const input = useRef<HTMLInputElement>(null);
  const follow = useRef(true);
  const latest = chat.messages.at(-1)?.id;
  const previousLatest = useRef<string | undefined>(undefined);
  const byId = new Map(chat.messages.map(message => [message.id, message]));
  const lastSeen = peerRead ? chat.messages.filter(message => message.sender.guestId === own && message.id <= peerRead).at(-1)?.id : undefined;
  const prompts = ['What are you learning right now?', 'What is your favorite weekend activity?', 'Which city would you love to visit?'];
  const starter = prompts[roomId.length % prompts.length];
  const day = (value: string) => new Date(value).toLocaleDateString();
  const dayLabel = (value: string) => day(value) === day(new Date().toISOString()) ? 'Today' :
    new Date(value).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
  useEffect(() => {
    if (list.current && follow.current) {
      list.current.scrollTop = list.current.scrollHeight;
      if (latest) onRead?.(latest);
    }
    else if (latest && previousLatest.current && latest > previousLatest.current) {
      const unseen = chat.messages.filter(message => message.id > previousLatest.current! && message.sender.guestId !== own).length;
      setUnread(value => value + unseen);
    }
    previousLatest.current = latest;
  }, [latest, chat.pending.length, own, onRead]);
  useEffect(() => {
    if (!latest || !onRead) return;
    const markVisible = () => { if (follow.current) onRead(latest); };
    window.addEventListener('focus', markVisible);
    document.addEventListener('visibilitychange', markVisible);
    return () => { window.removeEventListener('focus', markVisible); document.removeEventListener('visibilitychange', markVisible); };
  }, [latest, onRead]);
  useEffect(() => { setReply(null); setUnread(0); follow.current = true; }, [chat.roomReset]);
  const liveReply = reply ? byId.get(reply.id) : null;
  return <section className="chat-panel">
    <div className="panel-heading"><h2><MessageCircle size={18}/> Live chat</h2><span className="chat-connection"><i className={chat.connected ? 'live-dot' : 'idle-dot'} aria-hidden="true"/>{chat.connected ? 'Connected' : 'Offline'}</span>
      {closeChat && <Button type="button" className="room-chat-close" aria-label="Close chat" onClick={closeChat}><X size={18}/></Button>}
    </div>
    {chat.error && <Notice text={chat.error} retry={chat.retry}/>}
    <div className="message-list" ref={list} aria-label="Messages" onScroll={() => {
      const node = list.current;
      if (node) {
        follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 120;
        if (follow.current) { setUnread(0); if (latest) onRead?.(latest); }
      }
    }}>
      {chat.cursor && <Button disabled={chat.loading} onClick={() => void chat.older()}>{chat.loading ? 'Loading…' : 'Load older messages'}</Button>}
      {!chat.messages.length && !chat.pending.length && <div className="chat-empty">
        <MessageCircle size={24} aria-hidden="true"/>
        <p>{chat.connected ? 'No messages yet' : 'Chat is offline'}</p>
        <small>{chat.connected ? 'Say hello to start the conversation.' : 'Messages will appear once you connect.'}</small>
        {chat.connected && chat.participants.length <= 2 && <Button className="starter" onClick={() => { setContent(starter); input.current?.focus(); }}>{starter}</Button>}
      </div>}
      {chat.messages.map((message, index) => {
        const previous = chat.messages[index - 1];
        const separate = !previous || day(previous.createdAt) !== day(message.createdAt);
        const grouped = !separate && previous.sender.guestId === message.sender.guestId &&
          Date.parse(message.createdAt) - Date.parse(previous.createdAt) < 120_000;
        const currentProfile = chat.profiles?.get(message.sender.guestId);
        const sender = currentProfile && (currentProfile.settingsVersion ?? 0) >= (message.sender.settingsVersion ?? 0)
          ? currentProfile : message.sender;
        return <Fragment key={message.id}>{separate && <p className="chat-date"><time dateTime={message.createdAt}>{dayLabel(message.createdAt)}</time></p>}
          <ChatBubble message={{ ...message, sender }}
            own={own} chat={chat} grouped={grouped} parent={byId.get(message.replyTo?.id ?? '')}
            reply={() => { setReply(message); input.current?.focus(); }}/>
          {message.id === lastSeen && <small className="read-receipt">{groupChat ? 'Seen by all current members' : 'Seen'}</small>}</Fragment>;
      })}
      {chat.pending.map(message => <article className="pending-message" key={message.clientMessageId}><p>{message.content}</p>
        <span>{message.failed ? 'Send failed' : 'Sending…'}</span>{message.failed && <Button disabled={!chat.connected} onClick={() => {
          const { failed: _failed, ...draft } = message;
          void chat.transmit(draft);
        }}>Retry</Button>}</article>)}
    </div>
    {unread > 0 && <Button className="jump-chat" onClick={() => {
      if (list.current) list.current.scrollTop = list.current.scrollHeight;
      follow.current = true;
      setUnread(0);
      if (latest) onRead?.(latest);
    }}>{unread} new {unread === 1 ? 'message' : 'messages'} · Jump to latest</Button>}
    <div className="chat-typing" role="status">{chat.typing.some(person => person.guestId !== own) &&
      <p className="typing">{chat.typing.filter(person => person.guestId !== own).map(person => person.nickname).join(', ')} typing…</p>}</div>
    <form className="composer" onSubmit={event => {
      event.preventDefault();
      const draft = sendInput.safeParse({ roomId, content, replyTo: liveReply && !liveReply.deleted ? liveReply.id : undefined, clientMessageId: crypto.randomUUID() });
      if (!draft.success || !chat.connected) return;
      follow.current = true;
      void chat.transmit(draft.data);
      setContent('');
      setReply(null);
      chat.typingEvent(false);
    }}>
      {liveReply && !liveReply.deleted && <div className="reply-preview"><span>Replying to {liveReply.sender.nickname} · {liveReply.content.slice(0, 65)}</span><Button type="button" aria-label="Cancel reply" onClick={() => setReply(null)}><X size={16}/></Button></div>}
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
type Recovery = { recovering: boolean; recoveryError: string; retry: () => void };
type RoomVisit = { roomId: string; pathname: string; search: string; hash: string; fromHistory: boolean };
type HeldRoom = { visit: RoomVisit; guestId: string };

export function RoomSessionHost(recovery: Recovery) {
  const location = useLocation();
  const navigationType = useNavigationType();
  const navigate = useNavigate();
  const cache = useQueryClient();
  const refreshCatalog = useCallback(() => { void cache.invalidateQueries({ queryKey: catalogKey }); }, [cache]);
  const guestId = identity(state => state.session?.guest.guestId);
  const roomId = matchPath('/junction/:slug', location.pathname)?.params.slug;
  const visit: RoomVisit | undefined = roomId ? { roomId, pathname: location.pathname, search: location.search,
    hash: location.hash, fromHistory: navigationType === 'POP' } : undefined;
  const [held, setHeld] = useState<HeldRoom>();
  const [publishing, setPublishing] = useState(false);
  const [confirmed, setConfirmed] = useState('');
  const previousAdmission = useRef<{ roomId: string; guestId: string } | undefined>(undefined);
  const current = held?.guestId === guestId ? held : undefined;
  useEffect(() => {
    if (held && !current) {
      setHeld(undefined);
      setPublishing(false);
    }
  }, [held, current]);
  const switching = !!current && !!visit && current.visit.roomId !== visit.roomId;
  const needsConfirmation = switching && publishing && confirmed !== location.key;

  function release(id: string) {
    setHeld(previous => previous?.visit.roomId === id ? undefined : previous);
    if (current?.visit.roomId === id) setPublishing(false);
    refreshCatalog();
  }

  async function admit(next: RoomVisit, owner: string) {
    if (current && current.visit.roomId !== next.roomId) {
      const previousId = current.visit.roomId;
      release(previousId);
      rememberExit(owner, previousId);
      await trackRoomLeave(owner, previousId, () => authorized('/junctions/' + previousId + '/leave', 'POST')).catch(() => {});
      refreshCatalog();
    }
    const previous = previousAdmission.current;
    if (previous?.guestId === owner && previous.roomId !== next.roomId &&
        identity.getState().session?.guest.guestId === owner) {
      // Keep an admitted room usable if the refresh endpoint is temporarily unavailable.
      await refresh().catch(() => {});
    }
  }

  // Preserve the admitted room's React key while it is minimized. A second view
  // can request admission, but it opens its socket only after the old room closes.
  const visits = current ? [current.visit, ...(switching && !needsConfirmation && visit ? [visit] : [])] : visit ? [visit] : [];
  return <>
    {visits.map(item => <RoomContent key={item.roomId + ':' + (guestId ?? '')} {...recovery} visit={item}
      visible={item.roomId === roomId} onVoiceChanged={refreshCatalog}
      miniAboveDock={location.pathname === '/' || location.pathname === '/messages'} onRelease={() => release(item.roomId)}
      onPublishing={item.roomId === current?.visit.roomId ? setPublishing : undefined}
      onBeforeJoin={admit} onJoined={(joinedVisit, owner) => {
        previousAdmission.current = { roomId: joinedVisit.roomId, guestId: owner };
        setHeld({ visit: { ...joinedVisit, hash: '' }, guestId: owner });
      }}/>)}
    {needsConfirmation && current && <Dialog title="Switch Junction?" close={() => void navigate(current.visit.pathname, { replace: true })}>
      <p>Switching Junctions will end your current microphone or screen share.</p>
      <div className="form-actions">
        <Button onClick={() => void navigate(current.visit.pathname, { replace: true })}>Stay here</Button>
        <Button className="primary" onClick={() => setConfirmed(location.key)}>Switch Junction</Button>
      </div>
    </Dialog>}
  </>;
}

function RoomContent({ visit, visible, recovering, recoveryError, retry, miniAboveDock, onJoined, onRelease, onVoiceChanged, onPublishing, onBeforeJoin }:
  Recovery & { visit: RoomVisit; visible: boolean; miniAboveDock: boolean; onVoiceChanged: () => void; onJoined: (visit: RoomVisit, guestId: string) => void;
    onRelease: () => void; onPublishing?: (publishing: boolean) => void;
    onBeforeJoin: (visit: RoomVisit, guestId: string) => Promise<void> }) {
  const { roomId } = visit;
  const navigate = useNavigate();
  const guest = identity(state => state.session?.guest);
  const guestId = guest?.guestId;
  const [joined, setJoined] = useState(false);
  const [joinError, setJoinError] = useState('');
  const [attempt, retryJoin] = useState(0);
  const [leaving, setLeaving] = useState(false);
  const [reenter, setReenter] = useState(false);
  const [exitTarget, setExitTarget] = useState<string>();
  const exitLock = useRef(false);
  const joinedIdentity = useRef<string | undefined>(undefined);
  const exited = visit.fromHistory && !reenter && !!guestId && wasExited(guestId, roomId);
  const [toast, setToast] = useState('');
  const [city, setCity] = useState('');
  const [category, setCategory] = useState('');
  const [social, setSocial] = useState<'friends' | Guest | null>(null);
  const [moderationOpen, setModerationOpen] = useState(false);
  const [manage, setManage] = useState(() => new URLSearchParams(visit.search).has('manage'));
  const [shuffling, setShuffling] = useState(false);
  const [exploring, setExploring] = useState(false);
  const explorerTrigger = useRef<HTMLElement | null>(null);
  const [switching, setSwitching] = useState(false);
  const [switchError, setSwitchError] = useState('');
  const [switchTarget, setSwitchTarget] = useState<{ room: Junction; password?: string }>();
  const [publishing, setPublishing] = useState(false);
  const [readingConversation, setReadingConversation] = useState<string>();
  const settingsOpen = useSettingsOpen();
  const switchLock = useRef(false);
  const mounted = useRef(true);
  const visibleRef = useRef(visible);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, [roomId]);
  const [password, setPassword] = useState('');
  const [passwordRequired, setPasswordRequired] = useState(false);
  const [roomInfoOpen, setRoomInfoOpen] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [tabletChatHidden, setTabletChatHidden] = useState(false);
  const [toolbarTarget, setToolbarTarget] = useState<HTMLDivElement | null>(null);
  const [statusTarget, setStatusTarget] = useState<HTMLDivElement | null>(null);
  const [matchTarget, setMatchTarget] = useState<HTMLDivElement | null>(null);
  const shell = useRef<HTMLElement>(null);
  const chatSidebar = useRef<HTMLElement>(null);
  const chatToggle = useRef<HTMLButtonElement>(null);
  const tabletChatToggle = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const resize = () => {
      if (viewport.scale === 1) shell.current?.style.setProperty('--room-height', viewport.height + 'px');
    };
    resize();
    viewport.addEventListener('resize', resize);
    return () => viewport.removeEventListener('resize', resize);
  }, []);

  useEffect(() => {
    if (chatOpen && matchMedia('(max-width: 767px)').matches) {
      chatSidebar.current?.querySelector<HTMLButtonElement>('.room-chat-close')?.focus();
    }
  }, [chatOpen]);

  function closeChat() {
    if (matchMedia('(min-width: 768px)').matches) {
      setTabletChatHidden(true);
      tabletChatToggle.current?.focus();
    } else {
      setChatOpen(false);
      chatToggle.current?.focus();
    }
  }
  const currentLocation = useLocation();
  useEffect(() => {
    if (visible && new URLSearchParams(currentLocation.search).has('manage')) setManage(true);
  }, [visible, currentLocation.key, currentLocation.search]);
  function openChat() {
    dismissConversation(roomId);
    if (matchMedia('(max-width: 767px)').matches) {
      if (!chatOpen) { setChatOpen(true); return; }
    } else if (tabletChatHidden) {
      setTabletChatHidden(false);
      requestAnimationFrame(() => chatSidebar.current?.querySelector('input')?.focus());
      return;
    }
    chatSidebar.current?.querySelector('input')?.focus();
  }
  const [invite] = useState(() => new URLSearchParams(visit.hash.slice(1)).get('invite') ?? undefined);
  const custom = roomId.startsWith('r-');
  const moderation = useQuery({ queryKey: ['moderation-access', guestId], enabled: !!guestId,
    queryFn: () => authorized<{ allowed: boolean }>('/moderation/access'), retry: false });
  const room = useQuery({ queryKey: ['room', roomId, guestId], queryFn: () => guestId
    ? authorized<Junction>('/junctions/' + roomId) : request<Junction>('/junctions/' + roomId), retry: false, enabled: !recovering });
  const discovery = useQuery({ queryKey: catalogKey, queryFn: loadCatalog, staleTime: 15_000, retry: false });
  const chat = useChat(roomId, joined && !!guestId && !leaving, true);
  const canJoin = custom || room.isSuccess;
  useEffect(() => { if (chat.removed && !visible) onRelease(); }, [chat.removed, visible, onRelease]);
  useEffect(() => {
    if (!guestId || !canJoin || exited || exitLock.current) return;
    let disposed = false;
    setJoinError('');
    const admitted = switchedAdmission?.roomId === roomId && switchedAdmission.guestId === guestId;
    if (admitted) switchedAdmission = undefined;
    const admission = admitted ? Promise.resolve() :
      authorized('/junctions/' + roomId + '/join', 'POST', custom ? { password: password || undefined, invite } : {});
    void admission.then(async () => {
      if (!disposed && !exitLock.current) await onBeforeJoin(visit, guestId);
      if (!disposed && !exitLock.current) {
        joinedIdentity.current = guestId;
        forgetExit(guestId, roomId);
        setPasswordRequired(false);
        if (custom) void room.refetch();
        if (invite && window.location.pathname === visit.pathname) history.replaceState(history.state, '', visit.pathname + visit.search);
        const session = identity.getState().session;
        if (session?.guest.guestId === guestId) identity.setState({ session: { ...session, guest: { ...session.guest,
          recentRooms: [roomId, ...(session.guest.recentRooms ?? []).filter(value => value !== roomId)].slice(0, 8),
        } } });
        setJoined(true);
        onJoined(visit, guestId);
      } else if (identity.getState().session?.guest.guestId === guestId) {
        queueRoomLeave(guestId, roomId);
      }
    }).catch(failure => {
      if (!disposed) {
        setPasswordRequired(failure?.code === 'ROOM_PASSWORD_REQUIRED');
        setJoinError(errorText(failure));
      }
    });
    return () => { disposed = true; setJoined(false); };
  }, [guestId, roomId, canJoin, attempt, exited]);

  useLayoutEffect(() => {
    visibleRef.current = visible;
    if (!visible) {
      setExploring(false);
      setRoomInfoOpen(false);
      setInviteOpen(false);
      setManage(false);
      setSocial(null);
      setModerationOpen(false);
      setReadingConversation(undefined);
      setExitTarget(undefined);
      setSwitchTarget(undefined);
      setNavOpen(false);
    }
  }, [visible]);

  useEffect(() => { onPublishing?.(publishing); }, [publishing, onPublishing]);

  async function leave(destination = '/') {
    if (exitLock.current) return false;
    exitLock.current = true;
    setLeaving(true);
    setJoined(false);
    if (guestId) rememberExit(guestId, roomId);
    try {
      if (joinedIdentity.current && guestId) {
        await trackRoomLeave(guestId, roomId, () => authorized('/junctions/' + roomId + '/leave', 'POST'));
      }
      if (mounted.current) { onRelease(); void navigate(destination, { replace: true }); }
      return true;
    } catch {
      if (mounted.current) { onRelease(); void navigate('/', { replace: true, state: { exitNotice: true } }); }
      return false;
    }
  }

  function requestExit(destination = '/') {
    if (exitLock.current || switchLock.current) return;
    if (publishing) setExitTarget(destination);
    else void leave(destination);
  }

  async function switchRoom(next: Junction, destinationPassword?: string) {
    if (!guestId || next.slug === roomId || next.full || next.visibility === 'private' || switchLock.current || leaving) return;
    switchLock.current = true;
    setSwitching(true);
    setSwitchError('');
    const endpoint = '/junctions/' + next.slug;
    try {
      await authorized(endpoint + '/join', 'POST', destinationPassword ? { password: destinationPassword } : {});
      if (!mounted.current || !visibleRef.current) {
        void trackRoomLeave(guestId, next.slug, () => authorized(endpoint + '/leave', 'POST')).catch(() => {});
        return;
      }
      switchedAdmission = { roomId: next.slug, guestId };
      if (!await leave('/junction/' + next.slug)) {
        switchedAdmission = undefined;
        void trackRoomLeave(guestId, next.slug, () => authorized(endpoint + '/leave', 'POST')).catch(() => {});
        setSwitchError('Could not leave the current Junction. Try switching again.');
      }
    } catch (failure) {
      setSwitchError(errorText(failure));
      if (!exploring) setToast(errorText(failure));
    } finally {
      switchLock.current = false;
      setSwitching(false);
    }
  }

  function chooseRoom(next: Junction, password?: string) {
    if (publishing) setSwitchTarget({ room: next, password });
    else void switchRoom(next, password);
  }

  async function shuffleRoom() {
    if (shuffling || leaving || switching) return;
    setShuffling(true);
    try { chooseRoom(await authorized<Junction>('/junctions/random?exclude=' + encodeURIComponent(roomId))); }
    catch (failure) { setToast(errorText(failure)); }
    finally { setShuffling(false); }
  }

  const publicRooms = discovery.data?.rooms.filter(entry => entry.visibility !== 'private' && entry.kind !== 'direct' && entry.kind !== 'group') ?? [];
  const roomSearch = city.trim().toLowerCase();
  return <div hidden={!visible} className="room-session-view"><main ref={shell} className="room-shell" data-nav-open={navOpen} data-chat-open={chatOpen} data-tablet-chat-hidden={tabletChatHidden}>
    <aside id="room-navigation" className="room-nav glass-sidebar" aria-label="Junction navigation">
      <Link to="/" aria-label="Junction home"><Logo/></Link>
      <nav aria-label="Room navigation">
        <Link className="button" to="/"><Compass size={17}/> Discover</Link>
        <Link className="button" to="/messages"><MessageCircle size={17}/> Messages</Link>
      </nav>
      <Input value={city} onChange={event => setCity(event.target.value)} placeholder="Find a room or city" aria-label="Find a room or city"/>
      <select aria-label="Room category" value={category} onChange={event => setCategory(event.target.value)}>
        <option value="">All categories</option>{[...new Set(publicRooms.map(entry => entry.category))].map(value => <option key={value}>{value}</option>)}
      </select>
      <nav aria-label="Public Junctions">{publicRooms.filter(entry =>
        (entry.city + ' ' + entry.name).toLowerCase().includes(roomSearch) && (!category || entry.category === category)).map(entry =>
        <Button disabled={leaving || switching || entry.full || entry.slug === roomId} key={entry.slug} onClick={event => {
          if (entry.protected) { explorerTrigger.current = event.currentTarget; setSwitchError(''); setExploring(true); }
          else chooseRoom(entry);
        }}>{entry.kind === 'custom' ? entry.name : entry.city}</Button>)}</nav>
    </aside>
    <div className="room-main">
      <header className="room-header">
        <Button className="room-nav-toggle" aria-label="Toggle Junction navigation" aria-expanded={navOpen} aria-controls="room-navigation"
          onClick={() => setNavOpen(open => !open)}><Menu size={19}/></Button>
        <Link className="button room-icon-button room-minimize" to="/" aria-label="Back to Discover" title="Back to Discover"><ChevronLeft size={19}/></Link>
        <div className="room-heading">
          {room.data?.image && <img className="room-heading-image" src={junctionArtwork(room.data.image)} alt="" width={36} height={36}/>}
          <div className="room-heading-copy"><h1 tabIndex={-1} title={room.data?.name}>{room.data?.name ?? 'Junction'}</h1>
          <div className="room-heading-meta">{room.data && <span>{room.data.city}{room.data.kind === 'custom' && ' · ' + room.data.category}</span>}
            <div className="room-voice-status" ref={setStatusTarget}/></div>
          </div>
        </div>
        <div className="room-header-actions">
          {joined && <Button className="room-icon-button" aria-label="Explore Junctions" title="Explore Junctions" onClick={event => {
            explorerTrigger.current = event.currentTarget;
            setSwitchError(''); setExploring(true);
          }}><Compass size={18}/></Button>}
          {room.data && <Button className="room-icon-button" aria-label="Room information" title="Room information" onClick={() => setRoomInfoOpen(true)}><Info size={18}/></Button>}
          {guestId && <Disclosure label="Room actions" className="room-actions" icon={<Ellipsis size={19}/>} closeOnAction
            indicator={chat.socialUnread && <i className="live-dot" aria-label="Unread social updates"/>}>
            <Button type="button" onClick={() => { chat.readSocial(); setSocial('friends'); }}><Users size={17}/> Friends</Button>
            <div className="room-match-entry" ref={setMatchTarget}/>
            {joined && <Button type="button" disabled={leaving || shuffling} onClick={() => void shuffleRoom()}><Shuffle size={17}/> Shuffle Junction</Button>}
            {moderation.data?.allowed && <Button onClick={() => setModerationOpen(true)}>Moderation</Button>}
            {room.data?.canModerate && joined && <Button onClick={() => setManage(true)}>Manage room</Button>}
          </Disclosure>}
          {visible && guest && <AccountMenu guest={guest} fail={setToast}/>}
          <Button className="leave-room room-icon-button" aria-label={leaving ? 'Leaving Junction' : 'Leave Junction'} title="Leave Junction"
            onClick={() => requestExit()} disabled={leaving}><LogOut size={18}/></Button>
        </div>
      </header>
      <div className="room-workspace">
        {room.isPending && <Spinner label="Loading Junction"/>}
        {room.isError && !custom && <Notice text={errorText(room.error)} retry={() => void room.refetch()}/>}
        {recoveryError && <Notice text={recoveryError} retry={retry}/>}
        {room.isSuccess && recovering && <Spinner label="Recovering guest session"/>}
        {room.isSuccess && guestId && !joined && !joinError && !exited && !leaving && <Spinner label="Joining Junction"/>}
        {leaving && <Spinner label="Leaving Junction"/>}
        {exited && !leaving && <div className="voice-privacy">
          <p>You’ve left this Junction.</p>
          <div className="form-actions"><Button className="primary" onClick={() => setReenter(true)}>Join Junction</Button>
            <Link className="button" to="/">Back to Discover</Link></div>
        </div>}
        {joinError && <Notice text={joinError} retry={passwordRequired ? undefined : () => retryJoin(value => value + 1)}/>}
        {passwordRequired && !joined && <form className="password-entry" onSubmit={event => { event.preventDefault(); retryJoin(value => value + 1); }}>
          <label>Room password <Input type="password" autoComplete="off" maxLength={128} required value={password} onChange={event => setPassword(event.target.value)}/></label>
          <Button className="primary">Join room</Button></form>}
        {canJoin && !recovering && !recoveryError && !guestId && <ProfileDialog close={() => void navigate('/')} complete={() => {}}
          accountNext={'/junction/' + roomId + (invite ? '#invite=' + invite : '')}/>}
        {joined && guest && <>
          {chat.activity && <div className="room-activity" role="status"><span>{chat.activity.nickname} joined the Junction.</span>
            <Button aria-label="Dismiss room activity" onClick={chat.dismissActivity}><X size={15}/></Button></div>}
          <VoiceBoundary><Suspense fallback={<Spinner label="Loading voice controls"/>}>
            <RoomVoice roomId={roomId} leaving={leaving} socket={leaving ? null : chat.voiceSocket} guest={guest} openProfile={setSocial} participants={chat.participants} voiceGuestIds={chat.voiceGuestIds}
              toolbarTarget={toolbarTarget} statusTarget={statusTarget} matchTarget={matchTarget} onPublishing={setPublishing}
              minimized={!visible} roomName={room.data?.name ?? 'Junction'} miniAboveDock={miniAboveDock} onVoiceChanged={onVoiceChanged}
              aloneAction={room.data && room.data.visibility !== 'private' && <Button onClick={() => setInviteOpen(true)}>Invite someone</Button>}/>
          </Suspense></VoiceBoundary>
        </>}
      </div>
      {joined && guest && <footer className="room-toolbar">
        <div className="room-voice-toolbar" ref={setToolbarTarget}/>
        <button ref={chatToggle} type="button" className="button room-chat-toggle mobile-chat-toggle" aria-expanded={chatOpen} aria-controls="room-live-chat"
          onClick={() => chatOpen ? closeChat() : openChat()}><MessageCircle size={17}/> <span>Chat</span></button>
        <button ref={tabletChatToggle} type="button" className="button room-chat-toggle tablet-chat-toggle" aria-expanded={!tabletChatHidden}
          aria-controls="room-live-chat" onClick={() => tabletChatHidden ? openChat() : closeChat()}><MessageCircle size={17}/> Chat</button>
      </footer>}
    </div>
    {joined && guest && <aside ref={chatSidebar} id="room-live-chat" className="room-chat" aria-label="Room chat" onKeyDown={event => {
      if (event.key === 'Escape' && chatOpen && matchMedia('(max-width: 767px)').matches &&
        !(event.target as HTMLElement).closest('dialog')) closeChat();
    }}>
      <ChatPanel chat={chat} roomId={roomId} closeChat={closeChat}/>
    </aside>}
    {visible && joined && !leaving && guest && <RoomMessageAlerts roomId={roomId} guestId={guest.guestId} reading={readingConversation}
      suppressed={!!settingsOpen || !!guest.notifications?.doNotDisturb} previews={guest.notifications?.messagePreviews !== false}
      open={id => id === roomId ? openChat() : setReadingConversation(id)}/>}
    {joined && !leaving && guest && readingConversation && <Suspense fallback={<Spinner label="Loading conversation"/>}>
      <ConversationOverlay guest={guest} id={readingConversation} close={() => {
        setReadingConversation(undefined);
        requestAnimationFrame(() => shell.current?.querySelector<HTMLHeadingElement>('.room-heading h1')?.focus());
      }}/>
    </Suspense>}
    {exploring && <JunctionExplorer roomId={roomId} recent={guest?.recentRooms ?? []} working={switching} error={switchError}
      close={() => {
        if (switchLock.current) return;
        setExploring(false);
        requestAnimationFrame(() => explorerTrigger.current?.focus());
      }} choose={chooseRoom}/>}
    {exitTarget && <Dialog title="Leave Junction?" close={() => setExitTarget(undefined)}>
      <p>Your microphone or screen share will stop and you’ll leave this Junction.</p>
      <div className="form-actions"><Button onClick={() => setExitTarget(undefined)}>Stay here</Button>
        <Button className="danger" onClick={() => { setExitTarget(undefined); void leave(exitTarget); }}>Leave Junction</Button>
      </div>
    </Dialog>}
    {switchTarget && <Dialog title="Switch Junction?" close={() => setSwitchTarget(undefined)}>
      <p>Switching to {switchTarget.room.name} will end your current microphone or screen share.</p>
      <div className="form-actions"><Button onClick={() => setSwitchTarget(undefined)}>Stay here</Button>
        <Button className="primary" onClick={() => { setSwitchTarget(undefined); void switchRoom(switchTarget.room, switchTarget.password); }}>Switch Junction</Button>
      </div>
    </Dialog>}
    {inviteOpen && room.data?.visibility !== 'private' && <Dialog title="Invite someone" close={() => setInviteOpen(false)}>
      <label>Room link <Input readOnly value={new URL('/junction/' + roomId, location.origin).href} onFocus={event => event.currentTarget.select()}/></label>
    </Dialog>}
    {roomInfoOpen && room.data && <Dialog title="Room information" close={() => setRoomInfoOpen(false)}>
      {room.data.kind === 'custom' && <img className="room-cover" src={junctionArtwork(room.data.image)} alt=""/>}
      <h3 className="room-info-name">{room.data.name}</h3>
      <p className="room-info-meta">{room.data.city} · {room.data.category}
        {room.data.kind === 'custom' && ` · ${room.data.language} · ${room.data.capacity} seats · ${room.data.visibility === 'private' ? 'Invite only' : 'Public'}`}</p>
      <p>{room.data.description}</p>
      {room.data.topic && <p className="room-info-topic" data-theme={room.data.theme}>{room.data.topic}</p>}
      <div className="room-info-roster"><p className="room-status"><i className={chat.connected ? 'live-dot' : 'idle-dot'} aria-hidden="true"/>
        {chat.connected ? chat.participants.length + ' online' : 'Presence unavailable'}</p>
        <ParticipantList guests={chat.participants} own={guestId} open={person => { setRoomInfoOpen(false); setSocial(person); }}/>
        {joined && <Button aria-pressed={chat.activityEnabled} disabled={chat.savingActivity}
          onClick={() => void chat.toggleActivity()}>Junction activity alerts</Button>}
      </div>
    </Dialog>}
    {moderationOpen && moderation.data?.allowed && <ModerationDialog roomId={roomId} close={() => setModerationOpen(false)}/>}
    {manage && room.data && guestId && <ManageRoom room={room.data} people={chat.participants} own={guestId} close={() => setManage(false)} closed={() => { onRelease(); void navigate('/'); }}/>}
    {guestId && social === 'friends' && <FriendsDialog close={() => setSocial(null)}/>}
    {guestId && social && social !== 'friends' && <GuestSocialDialog key={social.guestId} guest={social} roomId={roomId} close={() => setSocial(null)}/>}
    {toast && <Toast text={toast} close={() => setToast('')}/>}
  </main></div>;
}
function ParticipantList({ guests, own, open }: { guests: Guest[]; own?: string; open: (guest: Guest) => void }) {
  return <ul className="participant-list">{guests.map(guest => <li key={guest.guestId}>
    {guest.guestId === own ? <><Avatar avatar={guest.avatar} photo={guest.photo}/>{guest.nickname}</> :
      <button className="participant-profile" aria-label={'View profile for ' + guest.nickname} onClick={() => open(guest)}>
        <Avatar avatar={guest.avatar} photo={guest.photo}/>{guest.nickname}
      </button>}
  </li>)}</ul>;
}
