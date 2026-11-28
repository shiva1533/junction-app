import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { io, type Socket } from 'socket.io-client';
import type { Ack, ClientEvents, Guest, History, Message, ServerEvents } from '@junction/shared';
import { authorized, errorText, identity, refresh, socketUrl } from './api';

export type ChatSocket = Socket<ServerEvents, ClientEvents>;
export type Draft = { roomId: string; clientMessageId: string; content: string; replyTo?: string };
type Pending = Draft & { failed: boolean };
export function outcome<T>(ack: Ack<T>) {
  if (!ack.ok) throw new Error(ack.error.message);
  return ack.data;
}

export function useChat(roomId: string, eligible: boolean) {
  const cache = useQueryClient();
  const guestId = identity(state => state.session?.guest.guestId);
  const token = identity(state => state.session?.accessToken);
  const expiresAt = identity(state => state.session?.expiresAt);
  const [messages, setMessages] = useState<Message[]>([]);
  const [participants, setParticipants] = useState<Guest[]>([]);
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
  const endpoint = '/junctions/' + roomId + '/messages';

  const merge = useCallback((incoming: Message[]) => {
    if (!incoming.length) return;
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
  }, []);

  useEffect(() => {
    if (!eligible || !token || !expiresAt) return;
    const timer = window.setTimeout(() => { void refresh().catch(failure => setError(errorText(failure))); },
      Math.max(0, expiresAt - Date.now() - 30_000));
    return () => window.clearTimeout(timer);
  }, [eligible, token, expiresAt]);

  useEffect(() => {
    if (!eligible || !token) return;
    const socket: ChatSocket = io(socketUrl, { auth: { token }, timeout: 8000, reconnectionDelayMax: 5000 });
    const typingTimers = new Map<string, number>();
    let disposed = false;
    let generation = 0;
    current.current = socket;
    const refreshSocial = () => { void cache.invalidateQueries({ queryKey: ['social', guestId] }); };
    socket.on('social:updated', refreshSocial);
    function offline() {
      generation++;
      setConnected(false);
      setParticipants([]);
      setVoiceSocket(null);
      setTyping([]);
      for (const timer of typingTimers.values()) clearTimeout(timer);
      typingTimers.clear();
    }
    socket.on('connect', async () => {
      refreshSocial();
      const run = ++generation;
      const earliestKnown = oldest.current;
      try {
        const peers = outcome<Guest[]>(await socket.timeout(8000).emitWithAck('room:join', { roomId }));
        if (disposed || run !== generation) return;
        setParticipants(peers);
        setConnected(true);
        setVoiceSocket(socket);
        setError('');
        let before: string | null = null;
        do {
          const page: History = await authorized<History>(endpoint + (before ? '?before=' + before : ''));
          if (disposed || run !== generation) return;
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
            if (!disposed && session?.accessToken === token) socket.connect();
          }).catch(failure => setError(errorText(failure)));
        }
      }
    });
    socket.on('connect_error', failure => {
      setError('Chat connection failed. ' + (failure.message === 'SESSION_REQUIRED' ? 'Recovering your guest session…' : 'Retry or check your connection.'));
      if (failure.message === 'SESSION_REQUIRED') void refresh().catch(problem => setError(errorText(problem)));
    });
    socket.on('room:participants', event => { if (event.roomId === roomId) setParticipants(event.participants); });
    socket.on('message:new', message => { if (message.roomId === roomId) merge([message]); });
    socket.on('message:reaction', message => { if (message.roomId === roomId) merge([message]); });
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
      socket.disconnect();
      socket.removeAllListeners();
      if (current.current === socket) current.current = null;
      offline();
    };
  }, [eligible, token, endpoint, roomId, revision, merge, guestId, cache]);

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
    messages, pending, participants, voiceSocket, connected, typing, error, cursor, loading, transmit,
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
        merge(page.messages);
        setCursor(page.nextCursor);
      } catch (failure) { setError(errorText(failure)); }
      finally { setLoading(false); }
    },
  };
}
