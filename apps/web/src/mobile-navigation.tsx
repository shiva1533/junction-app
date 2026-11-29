import { useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Compass, DoorOpen, MessageCircle, Users } from 'lucide-react';
import { Link, useLocation } from 'react-router';
import type { Conversation, FriendsPage } from '@junction/shared';
import { authorized, identity } from './api';

const mobileQuery = '(max-width: 767px)';
function subscribeMobile(change: () => void) {
  const media = matchMedia(mobileQuery);
  media.addEventListener('change', change);
  return () => media.removeEventListener('change', change);
}
export function useMobileLayout() {
  return useSyncExternalStore(subscribeMobile, () => matchMedia(mobileQuery).matches);
}

export function useNavigationCounts(enabled: boolean) {
  const guestId = identity(state => state.session?.guest.guestId);
  const friends = useQuery({
    queryKey: ['social', guestId, 'pending-count'], enabled: enabled && !!guestId, staleTime: 20_000, retry: false,
    queryFn: () => authorized<FriendsPage>('/friends/requests'),
  });
  const inbox = useQuery({
    queryKey: ['conversations', guestId], enabled: enabled && !!guestId, staleTime: 20_000, retry: false,
    queryFn: () => authorized<Conversation[]>('/conversations'),
  });
  return {
    pending: friends.data?.pendingIncoming,
    unread: inbox.data?.filter(item => item.unread > 0).length,
    unreadMessages: inbox.data?.reduce((total, item) => total + item.unread, 0),
  };
}

export function NavigationCount({ count, description }: { count?: number; description: string }) {
  return count ? <span className="discover-count" aria-label={count + ' ' + description}>{count > 99 ? '99+' : count}</span> : null;
}

const items = [
  { key: 'discover', label: 'Discover', to: '/', Icon: Compass },
  { key: 'messages', label: 'Messages', to: '/messages', Icon: MessageCircle },
  { key: 'friends', label: 'Friends', to: '/?section=friends', Icon: Users },
  { key: 'rooms', label: 'My Rooms', to: '/?section=rooms', Icon: DoorOpen },
] as const;

export function MobileNavigation() {
  const location = useLocation();
  const visible = location.pathname === '/' || location.pathname === '/messages';
  const { pending, unreadMessages } = useNavigationCounts(visible);
  const section = new URLSearchParams(location.search).get('section');
  const active = location.pathname === '/messages' ? 'messages' : section === 'friends' || section === 'rooms' ? section : 'discover';
  if (!visible) return null;

  return <nav className="mobile-navigation glass-navigation" aria-label="Discovery navigation">
    {items.map(({ key, label, to, Icon }) => <Link key={key} className="button" to={to}
      state={key === 'friends' || key === 'rooms' ? { mobileSection: true } : undefined}
      replace={key === active || location.state?.mobileSection === true} aria-current={key === active ? 'page' : undefined}
      aria-label={label}>
      <Icon size={19} aria-hidden="true"/><span>{label}</span>
      {key === 'messages' && <NavigationCount count={unreadMessages} description="unread messages"/>}
      {key === 'friends' && <NavigationCount count={pending} description="pending friend requests"/>}
    </Link>)}
  </nav>;
}
