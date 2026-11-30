import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { io, type Socket } from 'socket.io-client';
import { defaultNotifications, type Ack, type ClientEvents, type Guest, type History, type Message, type OwnProfile, type ServerEvents } from '@junction/shared';
import { applyOwnProfile, authorized, errorText, identity, refresh, socketUrl } from './api';
import { clearFriendNotice, notificationsAllowed, notify, useFriendNotice } from './account-preferences';
import { notifyLiveRoomMessage } from './room-message-alerts';

export type ChatSocket = Socket<ServerEvents, ClientEvents>;
export type Draft = { roomId: string; clientMessageId: string; content: string; replyTo?: string };
type Pending = Draft & { failed: boolean };
export function outcome<T>(ack: Ack<T>) {
  if (!ack.ok) throw new Error(ack.error.message);
  return ack.data;
}

export function useChat(roomId: string, eligible: boolean, roomAlerts = false) {
  const cache = useQueryClient();
  const guestId = identity(state => state.session?.guest.guestId);
  const token = identity(state => state.session?.accessToken);
  const expiresAt = identity(state => state.session?.expiresAt);
  const [messages, setMessages] = useState<Message[]>([]);
  const [participants, setParticipants] = useState<Guest[]>([]);
  const [voiceGuestIds, setVoiceGuestIds] = useState<string[]>([]);
  const [voiceSocket, setVoiceSocket] = useState<ChatSocket | null>(null);
  const [pending, setPending] = useState<Pending[]>([]);
  const [typing, setTyping] = useState<Guest[]>([]);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState('');
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [revision, retry] = useState(0);
  const current = useRef<ChatSocket | null>(null);
  const oldest = useRef<string | null>(null);
  const chatGeneration = useRef<number | null>(null);
  const [roomReset, setRoomReset] = useState(0);
  const socialUnread = useFriendNotice();
  const [profiles, setProfiles] = useState(() => new Map<string, Guest>());
  const [removed, setRemoved] = useState(false);
  const preferences = identity(state => state.session?.guest.notifications ?? defaultNotifications);
  const activityEnabled = preferences.junctionActivity;
  const [activity, setActivity] = useState<Guest | null>(null);
  const [savingActivity, setSavingActivity] = useState(false);
  const endpoint = '/junctions/' + roomId + '/messages';
  useEffect(() => { if (!activityEnabled || preferences.doNotDisturb) setActivity(null); }, [activityEnabled, preferences.doNotDisturb]);

  const setGeneration = useCallback((next: number) => {
    const previous = chatGeneration.current;
    if (previous !== null && next < previous) return false;
    if (previous !== null && next > previous) {
      oldest.current = null;
      setMessages([]);
      setPending([]);
      setCursor(null);
      setRoomReset(value => value + 1);
    }
    chatGeneration.current = next;
    return true;
  }, []);
  const merge = useCallback((incoming: Message[]) => {
    if (!incoming.length) return;
    const next = incoming[0].generation ?? 0;
    if (!setGeneration(next)) return;
    setMessages(previous => {
      const records = new Map(previous.map(message => [message.id, message]));
      for (const message of incoming) {
        if ((records.get(message.id)?.version ?? -1) <= message.version) records.set(message.id, message);
      }
      return [...records.values()].sort((a, b) => a.id.localeCompare(b.id));
    });
    for (const message of incoming) {
      if (!oldest.current || oldest.current > message.id) oldest.current = message.id;
    }
    const own = identity.getState().session?.guest.guestId;
    const received = new Set(incoming.filter(message => message.sender.guestId === own).map(message => message.clientMessageId));
    setPending(previous => previous.filter(message => !received.has(message.clientMessageId)));
  }, [setGeneration]);

  useEffect(() => {
    if (!eligible || !token || !expiresAt) return;
    const timer = window.setTimeout(() => { void refresh().catch(failure => setError(errorText(failure))); },
      Math.max(0, expiresAt - Date.now() - 30_000));
    return () => window.clearTimeout(timer);
  }, [eligible, token, expiresAt]);

  useEffect(() => {
    if (!eligible || !guestId) return;
    const sessionToken = () => {
      const session = identity.getState().session;
      return session?.guest.guestId === guestId ? session.accessToken : undefined;
    };
    let socketToken = sessionToken();
    const socket: ChatSocket = io(socketUrl, { auth: ack => {
      socketToken = sessionToken();
      ack({ token: socketToken });
    }, timeout: 8000, reconnectionDelayMax: 5000 });
    const typingTimers = new Map<string, number>();
    let disposed = false;
    let generation = 0;
    current.current = socket;
    let renewing = false;
    function renewSocket() {
      const next = sessionToken();
      if (disposed || !socket.connected || renewing || !next || next === socketToken) return;
      renewing = true;
      const run = generation;
      void socket.timeout(5000).emitWithAck('session:renew', { token: next }).then(ack => {
        outcome(ack);
        if (run === generation) socketToken = next;
      }).catch(() => {
        // An older server or a revoked session still needs a full handshake.
        if (!disposed && run === generation && socket.connected && sessionToken()) socket.disconnect().connect();
      }).finally(() => {
        renewing = false;
        renewSocket();
      });
    }
    const unsubscribe = identity.subscribe((state, previous) => {
      if (state.session?.accessToken !== previous.session?.accessToken) renewSocket();
    });
    const refreshSocial = () => { void cache.invalidateQueries({ queryKey: ['social', guestId] }); };
    socket.on('social:updated', refreshSocial);
    socket.on('profile:updated', person => {
      setProfiles(previous => {
        if ((previous.get(person.guestId)?.settingsVersion ?? 0) > (person.settingsVersion ?? 0)) return previous;
        const next = new Map(previous);
        next.delete(person.guestId);
        if (next.size >= 256) next.delete(next.keys().next().value!);
        return next.set(person.guestId, person);
      });
      refreshSocial();
    });
    socket.on('conversation:changed', () => { void cache.invalidateQueries({ queryKey: ['conversations', guestId] }); });
    socket.on('room:removed', event => {
      if (event.roomId !== roomId) return;
      generation++;
      setConnected(false); setParticipants([]); setVoiceGuestIds([]); setVoiceSocket(null); setMessages([]); setPending([]); setCursor(null); setRemoved(true);
      socket.disconnect();
      setError('You no longer have access to this room.');
    });
    socket.on('room:user-joined', event => {
      if (event.roomId === roomId && event.guest.guestId !== guestId && notificationsAllowed('junctionActivity')) {
        setActivity(event.guest);
        notify('junctionActivity', roomId + '-' + event.guest.guestId, false);
      }
    });
    function offline() {
      generation++;
      setConnected(false);
      setParticipants([]);
      setVoiceGuestIds([]);
      setVoiceSocket(null);
      setTyping([]);
      setActivity(null);
      for (const timer of typingTimers.values()) clearTimeout(timer);
      typingTimers.clear();
    }
    socket.on('connect', async () => {
      setRemoved(false);
      refreshSocial();
      const run = ++generation;
      renewSocket();
      const earliestKnown = oldest.current;
      try {
        const peers = outcome<Guest[]>(await socket.timeout(8000).emitWithAck('room:join', { roomId }));
        if (disposed || run !== generation) return;
        setParticipants(peers);
        setProfiles(new Map(peers.map(peer => [peer.guestId, peer])));
        setConnected(true);
        setVoiceSocket(socket);
        setError('');
        let before: string | null = null;
        do {
          const page: History = await authorized<History>(endpoint + (before ? '?before=' + before : ''));
          if (disposed || run !== generation) return;
          if (!setGeneration(page.generation ?? 0)) return;
          merge(page.messages);
          before = page.nextCursor;
          if (!earliestKnown || !before || before <= earliestKnown) break;
        } while (before);
        setCursor(before);
      } catch (failure) { if (!disposed && run === generation) setError(errorText(failure)); }
    });
    socket.on('disconnect', reason => {
      offline();
      if (!disposed) {
        setError('Chat disconnected. Reconnecting…');
        if (reason === 'io server disconnect') {
          void refresh().then(session => {
            if (!disposed && session?.guest.guestId === guestId) socket.connect();
          }).catch(failure => setError(errorText(failure)));
        }
      }
    });
    socket.on('connect_error', failure => {
      setError('Chat connection failed. ' + (failure.message === 'SESSION_REQUIRED' ? 'Recovering your guest session…' : 'Retry or check your connection.'));
      if (failure.message === 'SESSION_REQUIRED') void refresh().then(() => {
        if (!disposed && !socket.active && sessionToken() && sessionToken() !== socketToken) socket.connect();
      }).catch(problem => setError(errorText(problem)));
    });
    socket.on('room:participants', event => {
      if (event.roomId !== roomId) return;
      setParticipants(event.participants);
      setVoiceGuestIds(event.voiceGuestIds ?? []);
    });
    socket.on('message:new', message => {
      if (message.roomId !== roomId || (message.generation ?? 0) < (chatGeneration.current ?? 0)) return;
      merge([message]);
      if (roomAlerts && guestId) notifyLiveRoomMessage(message, guestId);
    });
    socket.on('message:reaction', message => { if (message.roomId === roomId) merge([message]); });
    socket.on('message:updated', message => { if (message.roomId === roomId) merge([message]); });
    socket.on('room:reset', event => { if (event.roomId === roomId) setGeneration(event.generation); });
    socket.on('chat:typing', event => {
      if (event.roomId !== roomId) return;
      const id = event.guest.guestId;
      clearTimeout(typingTimers.get(id));
      const remove = () => { typingTimers.delete(id); setTyping(previous => previous.filter(guest => guest.guestId !== id)); };
      remove();
      if (event.typing) {
        setTyping(previous => [...previous, event.guest]);
        typingTimers.set(id, window.setTimeout(remove, 4000));
      }
    });
    return () => {
      disposed = true;
      unsubscribe();
      socket.disconnect();
      socket.removeAllListeners();
      if (current.current === socket) current.current = null;
      offline();
    };
  }, [eligible, endpoint, roomId, revision, merge, setGeneration, guestId, cache, roomAlerts]);

  async function transmit(message: Draft) {
    setPending(previous => [...previous.filter(value => value.clientMessageId !== message.clientMessageId), { ...message, failed: false }]);
    try {
      const socket = current.current;
      if (!socket?.connected || !connected) throw new Error('Reconnect to chat before sending.');
      const event = message.replyTo ? 'message:reply' : 'message:send';
      merge([outcome(await socket.timeout(8000).emitWithAck(event, message))]);
    } catch (failure) {
      setPending(previous => previous.map(value => value.clientMessageId === message.clientMessageId ? { ...value, failed: true } : value));
      setError(errorText(failure));
    }
  }
  return {
    messages, profiles, pending, participants, voiceGuestIds, voiceSocket, connected, typing, error, cursor, loading, transmit, roomReset, socialUnread, removed,
    readSocial: clearFriendNotice,
    activity: activityEnabled && !preferences.doNotDisturb ? activity : null, activityEnabled, savingActivity, dismissActivity: () => setActivity(null),
    toggleActivity: async () => {
      if (savingActivity) return;
      setSavingActivity(true);
      try {
        applyOwnProfile(await authorized<OwnProfile>('/account/notifications', 'PATCH', { junctionActivity: !activityEnabled }));
        if (activityEnabled) setActivity(null);
      } catch (failure) { setError(errorText(failure)); }
      finally { setSavingActivity(false); }
    },
    change: async (id: string, content?: string) => {
      const endpoint = '/messages/' + id;
      const updated = content === undefined
        ? await authorized<Message>(endpoint + '?roomId=' + roomId, 'DELETE')
        : await authorized<Message>(endpoint, 'PATCH', { roomId, content });
      merge([updated]);
    },
    retry: () => retry(value => value + 1),
    typingEvent: (value: boolean) => {
      const socket = current.current;
      if (socket?.connected && connected) socket.volatile.emit('chat:typing', { roomId, typing: value }, () => {});
    },
    react: async (messageId: string, emoji: keyof Message['reactions']) => {
      try {
        const socket = current.current;
        if (!socket?.connected || !connected) throw new Error('Reconnect before reacting.');
        merge([outcome(await socket.timeout(8000).emitWithAck('message:reaction', { roomId, messageId, emoji }))]);
      } catch (failure) { setError(errorText(failure)); }
    },
    older: async () => {
      if (!cursor || loading) return;
      setLoading(true);
      try {
        const page = await authorized<History>(endpoint + '?before=' + cursor);
        if (!setGeneration(page.generation ?? 0)) return;
        merge(page.messages);
        setCursor(page.nextCursor);
      } catch (failure) { setError(errorText(failure)); }
      finally { setLoading(false); }
    },
  };
}
