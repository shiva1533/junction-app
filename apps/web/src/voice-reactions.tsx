import { useEffect, useRef, useState } from 'react';
import { SmilePlus } from 'lucide-react';
import { quickEmojis, type QuickReaction } from '@junction/shared';
import { errorText } from './api';
import { outcome, type ChatSocket } from './chat';
import { Button, Disclosure } from './ui';
import type { MeshState } from './webrtc';

const names = ['Heart', 'Laugh', 'Fire', 'Clap', 'Love', 'Thumbs up', 'Surprised', 'Celebrate', 'Sad', 'Raised hands'];

export function useVoiceReactions(socket: ChatSocket | null, state: MeshState | null) {
  const current = useRef(state);
  current.current = state;
  const peerId = state?.ownPeerId;
  const [active, setActive] = useState<Record<string, QuickReaction>>({});
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const busy = useRef(false);

  useEffect(() => {
    setActive({});
    setError('');
    if (!socket || !peerId) return;
    const timers = new Map<string, number>();
    const seen = new Set<string>();
    function receive(reaction: QuickReaction) {
      const voice = current.current;
      if (seen.has(reaction.id) || !voice || voice.ownPeerId !== peerId ||
        (reaction.peerId !== peerId && !voice.people.some(person => person.peerId === reaction.peerId))) return;
      if (seen.size >= 32) seen.delete(seen.values().next().value!);
      seen.add(reaction.id);
      clearTimeout(timers.get(reaction.peerId));
      setActive(previous => ({ ...previous, [reaction.peerId]: reaction }));
      timers.set(reaction.peerId, window.setTimeout(() => {
        timers.delete(reaction.peerId);
        setActive(previous => {
          const next = { ...previous };
          delete next[reaction.peerId];
          return next;
        });
      }, 2300));
    }
    socket.on('room:quick-reaction', receive);
    return () => {
      socket.off('room:quick-reaction', receive);
      timers.forEach(timer => clearTimeout(timer));
    };
  }, [socket, peerId]);

  async function send(emoji: QuickReaction['emoji']) {
    if (!socket?.connected || !peerId || busy.current) return;
    busy.current = true;
    setSending(true);
    setError('');
    try { outcome(await socket.timeout(5000).emitWithAck('room:quick-reaction', { peerId, emoji, eventId: crypto.randomUUID() })); }
    catch (failure) { if (current.current?.ownPeerId === peerId) setError(errorText(failure)); }
    finally { busy.current = false; setSending(false); }
  }
  return { active, error, send, sending };
}

export function ReactionPicker({ send, sending }: { send: (emoji: QuickReaction['emoji']) => void; sending: boolean }) {
  return <Disclosure label="Reactions" icon={<SmilePlus size={18}/>} className="voice-reactions" closeOnAction
    indicator={<span aria-hidden="true">React</span>}>
    <div className="quick-reactions" role="group" aria-label="Voice emojis">{quickEmojis.map((emoji, index) =>
      <Button type="button" key={emoji} aria-label={names[index]} disabled={sending} onClick={() => send(emoji)}>{emoji}</Button>)}</div>
  </Disclosure>;
}

export function ReactionGlyph({ reaction }: { reaction?: QuickReaction }) {
  return reaction ? <span key={reaction.id} className="voice-reaction-glyph" role="img"
    aria-label={names[quickEmojis.indexOf(reaction.emoji)] + ' reaction'}>{reaction.emoji}</span> : null;
}
