import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { io } from 'socket.io-client';
import { create } from 'zustand';
import { defaultAppearance, defaultNotifications, type Conversation, type NotificationKind, type OwnProfile } from '@junction/shared';
import { applyOwnProfile, authorized, identity, refresh, socketUrl } from './api';
import type { ChatSocket } from './chat';
import { Toast } from './ui';
import { canReceiveRoomNotice, claimRoomNotice, showRoomNotice } from './room-message-alerts';

const notices = create<{ current: string; friendUnread: boolean }>(() => ({ current: '', friendUnread: false }));
export type SettingsSection = 'Profile' | 'Appearance' | 'Notifications' | 'Recovery';
const settingsDialog = create<{ open: SettingsSection | null }>(() => ({ open: null }));
export const useSettingsOpen = () => settingsDialog(state => state.open);
export function openSettings(section: SettingsSection = 'Profile') {
  settingsDialog.setState({ open: section });
}
export const closeSettings = () => settingsDialog.setState({ open: null });
const labels: Record<NotificationKind, string> = {
  friendRequests: 'New friend request', privateMessages: 'New private message',
  groupMessages: 'New group message', junctionActivity: 'Junction activity',
};
let audio: AudioContext | undefined;
let lastSound = 0;

export function enableNotificationSound() {
  if (!window.AudioContext) return;
  try {
    audio ??= new AudioContext();
    void audio.resume().catch(() => {});
  } catch { /* Some browser policies suppress audio. */ }
}

export function notificationsAllowed(kind: NotificationKind) {
  const preferences = identity.getState().session?.guest.notifications ?? defaultNotifications;
  return !preferences.doNotDisturb && preferences[kind];
}

export function notify(kind: NotificationKind, id: string, inApp = true) {
  if (!notificationsAllowed(kind)) return;
  const { sound, desktop } = identity.getState().session?.guest.notifications ?? defaultNotifications;
  if (inApp) notices.setState({ current: labels[kind] });
  if (kind === 'friendRequests') notices.setState({ friendUnread: true });
  if (!document.hidden && sound && audio?.state === 'running' && Date.now() - lastSound >= 5000) {
    lastSound = Date.now();
    const tone = audio.createOscillator();
    const envelope = audio.createGain();
    const now = audio.currentTime;
    tone.frequency.value = 660;
    envelope.gain.setValueAtTime(.035, now);
    envelope.gain.exponentialRampToValueAtTime(.001, now + .18);
    tone.connect(envelope).connect(audio.destination);
    tone.start(now);
    tone.stop(now + .2);
    tone.onended = () => { tone.disconnect(); envelope.disconnect(); };
  }
  if (document.hidden && desktop && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
    try { new Notification('Junction', { body: labels[kind], tag: kind + '-' + id, silent: !sound }); }
    catch { /* Desktop notifications can be unavailable in this browser context. */ }
  }
}

export function clearFriendNotice() { notices.setState({ friendUnread: false }); }
export function useFriendNotice() {
  const enabled = identity(state => {
    const preferences = state.session?.guest.notifications ?? defaultNotifications;
    return preferences.friendRequests && !preferences.doNotDisturb;
  });
  const unread = notices(state => state.friendUnread);
  return enabled && unread;
}

export function AccountPreferences({ recovering }: { recovering: boolean }) {
  const cache = useQueryClient();
  const session = identity(state => state.session);
  const token = session?.accessToken;
  const guestId = session?.guest.guestId;
  const appearance = session?.guest.appearance ?? defaultAppearance;
  const settings = session?.guest.notifications ?? defaultNotifications;
  const current = notices(state => state.current);
  const seen = useRef(new Set<string>());
  useEffect(() => {
    if (recovering && !session) return;
    const root = document.documentElement;
    root.dataset.mode = appearance.mode;
    root.dataset.accent = appearance.accent;
    root.dataset.chatBackground = appearance.chatBackground;
    root.dataset.seasonal = String(appearance.seasonal);
    const chrome = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (chrome) chrome.content = getComputedStyle(root).getPropertyValue('--page').trim();
    try {
      if (session) localStorage.setItem('junction-appearance', JSON.stringify(appearance));
      else localStorage.removeItem('junction-appearance');
    } catch { /* Preferences still apply in this visit. */ }
  }, [appearance, recovering, session]);
  useEffect(() => {
    if (!settings.sound) return;
    const begin = () => {
      enableNotificationSound();
      window.removeEventListener('pointerdown', begin);
      window.removeEventListener('keydown', begin);
    };
    window.addEventListener('pointerdown', begin);
    window.addEventListener('keydown', begin);
    return () => {
      window.removeEventListener('pointerdown', begin);
      window.removeEventListener('keydown', begin);
    };
  }, [settings.sound]);
  useEffect(() => {
    if (settings.doNotDisturb) notices.setState({ current: '', friendUnread: false });
    if (!current) return;
    const timer = window.setTimeout(() => notices.setState({ current: '' }), 4800);
    return () => clearTimeout(timer);
  }, [current, settings.doNotDisturb]);
  useEffect(() => {
    seen.current.clear();
    notices.setState({ current: '', friendUnread: false });
  }, [guestId]);
  useEffect(() => {
    if (!token || !guestId) return;
    let revision = 0;
    const socket: ChatSocket = io(socketUrl, { auth: { token }, reconnectionDelayMax: 5000 });
    const reloadInbox = () => { void cache.invalidateQueries({ queryKey: ['conversations', guestId] }); };
    const reloadSocial = () => {
      void cache.invalidateQueries({ queryKey: ['social', guestId] });
      reloadInbox();
    };
    const own = () => {
      const request = ++revision;
      void authorized<OwnProfile>('/auth/session').then(profile => {
        if (revision === request) applyOwnProfile(profile);
      }).catch(() => {});
      void cache.invalidateQueries({ queryKey: ['account-settings', guestId] });
    };
    socket.on('account:updated', own);
    socket.on('connect', reloadSocial);
    socket.io.on('reconnect', own);
    socket.on('social:updated', reloadSocial);
    socket.on('conversation:changed', reloadInbox);
    socket.on('social:friend-request', event => notify('friendRequests', event.guestId));
    socket.on('social:friend-accepted', () => { if (notificationsAllowed('friendRequests')) notices.setState({ friendUnread: true }); });
    socket.on('notification:message', event => {
      if (seen.current.has(event.id)) return;
      if (seen.current.size >= 100) seen.current.delete(seen.current.values().next().value!);
      seen.current.add(event.id);
      if (document.hidden) { notify(event.kind, event.id, false); return; }
      const visible = () => identity.getState().session?.guest.guestId === guestId && notificationsAllowed(event.kind) &&
        canReceiveRoomNotice(event, guestId) && !cache.getQueryData<Conversation[]>(['conversations', guestId])?.some(
          conversation => conversation.id === event.roomId && (conversation.muted || conversation.blocked));
      if (!visible()) return;
      void claimRoomNotice(guestId, event.id).then(claimed => {
        if (claimed && visible() && showRoomNotice(event)) notify(event.kind, event.id, false);
      });
    });
    socket.on('connect_error', error => { if (error.message === 'SESSION_REQUIRED') void refresh().catch(() => {}); });
    socket.on('disconnect', reason => {
      if (reason === 'io server disconnect') void refresh().then(next => {
        if (next?.accessToken === token) socket.connect();
      }).catch(() => {});
    });
    const expiry = window.setTimeout(() => { void refresh().catch(() => {}); }, Math.max(0, session.expiresAt - Date.now() - 30_000));
    return () => {
      revision++;
      clearTimeout(expiry);
      socket.io.off('reconnect', own);
      socket.removeAllListeners();
      socket.disconnect();
    };
  }, [token, guestId, session?.expiresAt, cache]);
  return current && !settings.doNotDisturb ? <Toast text={current} close={() => notices.setState({ current: '' })}/> : null;
}
