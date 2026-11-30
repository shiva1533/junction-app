import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { X } from 'lucide-react';
import type { Message, MessageNotice } from '@junction/shared';
import { identity } from './api';
import { Avatar, Button } from './ui';

type AlertMessage = Omit<MessageNotice, 'kind'>;
type Alert = AlertMessage & { count: number; expires: number };
type Scope = { roomId: string; guestId: string };
export const roomMessageNotices = create<{
  scope?: Scope; reading?: string; suppressed: boolean; alerts: Alert[];
}>(() => ({ suppressed: false, alerts: [] }));

export function dismissConversation(roomId: string) {
  roomMessageNotices.setState(state => ({ alerts: state.alerts.filter(item => item.roomId !== roomId) }));
}

export function canReceiveRoomNotice(event: AlertMessage, guestId: string) {
  const { scope, reading, suppressed } = roomMessageNotices.getState();
  return scope?.guestId === guestId && !suppressed && reading !== event.roomId &&
    !!event.sender && event.sender.guestId !== guestId && Date.now() - Date.parse(event.createdAt) < 30_000 &&
    !document.hidden && document.hasFocus();
}

export async function claimRoomNotice(guestId: string, messageId: string) {
  const key = 'junction-message-alerts:' + guestId;
  function claim() {
    try {
      const stored = JSON.parse(localStorage.getItem(key) ?? '[]') as string[];
      if (!Array.isArray(stored)) return false;
      if (stored.includes(messageId)) return false;
      localStorage.setItem(key, JSON.stringify([...stored.slice(-99), messageId]));
    } catch { /* The account socket still deduplicates within this tab. */ }
    return true;
  }
  return navigator.locks?.request ? navigator.locks.request(key, claim).catch(() => claim()) : claim();
}

export function notifyLiveRoomMessage(message: Message, guestId: string) {
  if (message.deleted) return;
  const event = { id: message.id, roomId: message.roomId, sender: message.sender,
    createdAt: message.createdAt, preview: [...message.content].slice(0, 140).join('') };
  const visible = () => {
    const guest = identity.getState().session?.guest;
    return guest?.guestId === guestId && !guest.notifications?.doNotDisturb &&
      roomMessageNotices.getState().scope?.roomId === event.roomId && canReceiveRoomNotice(event, guestId);
  };
  if (visible()) void claimRoomNotice(guestId, event.id).then(claimed => {
    if (claimed && visible()) showRoomNotice(event);
  });
}

export function showRoomNotice(event: AlertMessage) {
  const active = roomMessageNotices.getState().alerts.filter(alert => alert.expires > Date.now());
  const previous = active.find(alert => alert.roomId === event.roomId);
  const latest = previous && Date.parse(previous.createdAt) > Date.parse(event.createdAt) ? previous : event;
  roomMessageNotices.setState({ alerts: [
    { ...latest, count: (previous?.count ?? 0) + 1, expires: Date.now() + 5000 },
    ...active.filter(alert => alert.roomId !== event.roomId),
  ].slice(0, 2) });
  return !previous;
}

export function RoomMessageAlerts({ roomId, guestId, reading, suppressed, previews, open }: {
  roomId: string; guestId: string; reading?: string; suppressed: boolean; previews: boolean; open: (conversationId: string) => void;
}) {
  const alerts = roomMessageNotices(state => state.alerts);
  const [announcement, setAnnouncement] = useState('');
  useEffect(() => {
    const scope = { roomId, guestId };
    roomMessageNotices.setState({ scope, alerts: [] });
    return () => {
      if (roomMessageNotices.getState().scope === scope) roomMessageNotices.setState({ scope: undefined, reading: undefined, alerts: [] });
    };
  }, [roomId, guestId]);
  useEffect(() => {
    roomMessageNotices.setState({ reading, suppressed, ...(suppressed ? { alerts: [] } : {}) });
    if (reading) dismissConversation(reading);
  }, [reading, suppressed]);
  const next = alerts[0]?.roomId;
  useEffect(() => {
    setAnnouncement(next ? (next === roomId ? 'New room chat message' : 'New conversation message') : '');
  }, [next, roomId]);
  useEffect(() => {
    if (!alerts.length) return;
    const expiry = Math.min(...alerts.map(alert => alert.expires));
    const timer = setTimeout(() => roomMessageNotices.setState(state => ({
      alerts: state.alerts.filter(alert => alert.expires > Date.now()),
    })), Math.max(0, expiry - Date.now()));
    return () => clearTimeout(timer);
  }, [alerts]);

  return <aside className="room-message-alerts" aria-label="New messages">
    <span className="sr-only" role="status">{announcement}</span>
    {!suppressed && alerts.map(alert => <div key={alert.roomId} className="room-message-alert glass-popover">
      <Button className="room-message-open" onClick={() => { dismissConversation(alert.roomId); open(alert.roomId); }}>
        <Avatar avatar={alert.sender.avatar} photo={alert.sender.photo}/>
        <span><strong>{alert.groupName ? alert.groupName + ' · ' : ''}{alert.sender.nickname}</strong>
          <small>{previews && alert.preview ? alert.preview : 'New message received'}</small></span>
        {alert.count > 1 && <b aria-label={alert.count + ' new messages'}>{alert.count}</b>}
      </Button>
      <Button className="room-message-dismiss" aria-label="Dismiss message alert" onClick={() => dismissConversation(alert.roomId)}><X size={16}/></Button>
    </div>)}
  </aside>;
}
