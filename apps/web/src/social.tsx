import { useEffect, useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { Ellipsis, MessageCircle, UserRound } from 'lucide-react';
import type { FriendsPage, Guest, SocialPerson } from '@junction/shared';
import { authorized, errorText, identity } from './api';
import { Avatar, Button, Dialog, Disclosure, Empty, Input, Notice, Spinner } from './ui';
import { ProfileCard } from './profile-card';

const lists = { Friends: '/friends', Requests: '/friends/requests', Blocked: '/users/blocks' } as const;
type List = keyof typeof lists;
type Change = { path: string; method: 'POST' | 'DELETE'; body?: unknown };

function Actions({ person }: { person: SocialPerson }) {
  const guestId = identity(state => state.session?.guest.guestId);
  const cache = useQueryClient();
  const [confirmBlock, setConfirmBlock] = useState(false);
  const mutation = useMutation({
    mutationFn: ({ path, method, body }: Change) => authorized<SocialPerson>(path, method, body),
    onSuccess: async saved => {
      cache.setQueryData(['social', guestId, 'profile', saved.guestId], saved);
      setConfirmBlock(false);
      await cache.invalidateQueries({ queryKey: ['social', guestId] });
    },
  });
  const friendship = person.friendship;
  const path = '/friends/requests/' + friendship?.id;
  const blockPath = '/users/' + person.guestId + '/block';
  const run = (path: string, method: Change['method'], body?: unknown) => mutation.mutate({ path, method, body });
  return <>
    {mutation.error && <Notice text={errorText(mutation.error)}/>}
    {confirmBlock && <p role="status">Blocking removes the friendship or request and prevents direct voice connections, private matching, and new requests between you.</p>}
    <div className="social-actions">
      {person.blocked ? <Button disabled={mutation.isPending} onClick={() => run(blockPath, 'DELETE')}>Unblock</Button> :
        confirmBlock ? <>
          <Button className="danger" disabled={mutation.isPending} onClick={() => run(blockPath, 'POST')}>Confirm block</Button>
          <Button disabled={mutation.isPending} onClick={() => setConfirmBlock(false)}>Keep unblocked</Button>
        </> : <>
          {!friendship && <Button className="primary" disabled={mutation.isPending}
            onClick={() => run('/friends/requests', 'POST', { recipientId: person.guestId })}>Add friend</Button>}
          {friendship?.status === 'pending' && (friendship.incoming ? <>
            <Button className="primary" disabled={mutation.isPending} onClick={() => run(path + '/accept', 'POST')}>Accept</Button>
            <Button disabled={mutation.isPending} onClick={() => run(path + '/reject', 'POST')}>Reject</Button>
          </> : <Button disabled={mutation.isPending} onClick={() => run(path, 'DELETE')}>Cancel request</Button>)}
          {friendship?.status === 'accepted' && <Button disabled={mutation.isPending}
            onClick={() => run('/friends/' + friendship.id, 'DELETE')}>Remove friend</Button>}
          <Button disabled={mutation.isPending} onClick={() => setConfirmBlock(true)}>Block</Button>
        </>}
    </div>
  </>;
}

function Presence({ online }: { online?: boolean }) {
  return online === undefined ? null : <small className="social-status">
    <i className={online ? 'live-dot' : 'idle-dot'} aria-hidden="true"/>{online ? 'Online' : 'Offline'}
  </small>;
}

function Person({ person }: { person: SocialPerson }) {
  return <article className="social-person">
    <ProfileCard person={person}/>
    {person.accountType && <small>{person.accountType}</small>}
    <Presence online={person.online}/>
    {person.language && <p>Language · {person.language}</p>}
    {!!person.favoriteRooms.length && <p>Favorite Junctions · {person.favoriteRooms.join(', ')}</p>}
    {person.friendship?.status === 'pending' && <p>{person.friendship.incoming ? 'Received request' : 'Request sent'}</p>}
    <Actions person={person}/>
  </article>;
}

export function GuestSocialDialog({ guest, close, roomId }: { guest: Guest; close: () => void; roomId?: string }) {
  const guestId = identity(state => state.session?.guest.guestId);
  const query = useQuery({
    queryKey: ['social', guestId, 'profile', guest.guestId],
    queryFn: () => authorized<SocialPerson>('/users/' + guest.guestId + '/profile'),
    retry: false,
  });
  return <Dialog title={query.data?.nickname ?? guest.nickname} close={close}>
    {query.isPending && <Spinner label="Loading guest profile"/>}
    {query.isError && <Notice text={errorText(query.error)} retry={() => void query.refetch()}/>}
    {query.isSuccess && <Person person={query.data}/>}
    {roomId && <ReportGuest guest={guest} roomId={roomId}/>}
  </Dialog>;
}

export function ReportGuest({ guest, roomId, messageId }: { guest: Guest; roomId: string; messageId?: string }) {
  const [open, setOpen] = useState(!!messageId);
  const [reason, setReason] = useState('');
  const report = useMutation({ mutationFn: () => authorized('/junctions/' + roomId + '/reports', 'POST', {
    targetId: guest.guestId, reason, messageId,
  }) });
  if (report.isSuccess) return <p role="status">Report submitted.</p>;
  if (!open) return <Button onClick={() => setOpen(true)}>Report guest</Button>;
  return <form onSubmit={event => { event.preventDefault(); report.mutate(); }}>
    <label>Reason for report <Input value={reason} maxLength={500} onChange={event => setReason(event.target.value)}/></label>
    {report.error && <Notice text={errorText(report.error)}/>}
    <Button className="danger" disabled={reason.trim().length < 5 || report.isPending}>Submit report</Button>
    {!messageId && <Button type="button" onClick={() => setOpen(false)}>Cancel report</Button>}
  </form>;
}

export function FriendsDialog({ close, embedded }: { close: () => void; embedded?: boolean }) {
  const navigate = useNavigate();
  const cache = useQueryClient();
  const guestId = identity(state => state.session?.guest.guestId);
  const [list, setList] = useState<List>('Friends');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Guest | null>(null);
  const message = useMutation({ mutationFn: (target: string) => authorized<{ roomId: string }>('/conversations', 'POST',
    { kind: 'direct', guestId: target }), onSuccess: async value => {
    await cache.invalidateQueries({ queryKey: ['conversations', guestId] });
    close(); void navigate('/messages/' + value.roomId);
  } });
  const query = useInfiniteQuery({
    queryKey: ['social', guestId, list],
    queryFn: ({ pageParam }) => authorized<FriendsPage>(lists[list] + (pageParam ? '?before=' + pageParam : '')),
    initialPageParam: null as string | null, getNextPageParam: last => last.cursor,
    retry: false, staleTime: 0, refetchInterval: list === 'Friends' ? 30_000 : false,
  });
  const people = query.data?.pages.flatMap(page => page.people) ?? [];
  const filtered = people.filter(person => person.nickname.toLowerCase().includes(search.trim().toLowerCase()));
  if (selected) return <GuestSocialDialog guest={selected} close={() => setSelected(null)}/>;
  return <Dialog title="Friends" close={close} className="friends-dialog" embedded={embedded}>
    <div className="tabs" aria-label="Social lists">{(Object.keys(lists) as List[]).map(tab =>
      <Button key={tab} className={list === tab ? 'selected' : ''} aria-pressed={list === tab}
        onClick={() => { setList(tab); setSearch(''); }}>{tab}</Button>)}</div>
    <Input aria-label="Search people" placeholder="Search by nickname" value={search} onChange={event => setSearch(event.target.value)}/>
    {query.isPending && <Spinner label="Loading people"/>}
    {query.isError && <Notice text={errorText(query.error)} retry={() => void query.refetch()}/>}
    {query.isSuccess && !filtered.length && <Empty>{search.trim() ? 'No matching people in the loaded results.' :
      list === 'Friends' ? 'Open a guest’s profile in a Junction to add them.' :
      list === 'Requests' ? 'No pending requests.' : 'No blocked guests.'}</Empty>}
    {message.error && <Notice text={errorText(message.error)}/>}
    <div className="social-list">{filtered.map(person => <article className="social-row" key={person.guestId}>
      <div className="social-name"><Avatar avatar={person.avatar} photo={person.photo}/><div>
        <strong>{person.nickname}</strong><Presence online={person.online}/>
        {list === 'Requests' && person.friendship?.status === 'pending' && <small>{person.friendship.incoming ? 'Received request' : 'Request sent'}</small>}
      </div></div>
      <Disclosure label={'Actions for ' + person.nickname} icon={<Ellipsis size={18}/>} closeOnAction>
        <Button onClick={() => setSelected(person)}><UserRound size={16}/> View profile</Button>
        {person.friendship?.status === 'accepted' && <Button disabled={message.isPending} onClick={() => message.mutate(person.guestId)}>
          <MessageCircle size={16}/> Message</Button>}
      </Disclosure>
      {list !== 'Friends' && <div className="inline-social-actions"><Actions person={person}/></div>}
    </article>)}</div>
    {query.hasNextPage && <Button disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
      {query.isFetchingNextPage ? 'Loading…' : 'Load more'}
    </Button>}
  </Dialog>;
}

type VoiceReport = { _id: string; targetId: string; reason: string; messageId?: string; evidence?: string };
export function ModerationDialog({ roomId, close }: { roomId: string; close: () => void }) {
  const cache = useQueryClient();
  const [done, setDone] = useState('');
  const [topic, setTopic] = useState('');
  const [slowMode, setSlowMode] = useState('0');
  const path = '/moderation/junctions/' + roomId;
  const current = useQuery({ queryKey: ['moderation-settings', roomId],
    queryFn: () => authorized<{ topic: string; slowModeSeconds: number }>(path + '/settings'), retry: false });
  useEffect(() => {
    if (current.data) { setTopic(current.data.topic); setSlowMode(String(current.data.slowModeSeconds)); }
  }, [current.data]);
  const reports = useQuery({ queryKey: ['moderation-reports', roomId],
    queryFn: () => authorized<VoiceReport[]>(path + '/reports'), retry: false });
  const restriction = useMutation({
    mutationFn: ({ guestId, action }: { guestId: string; action: 'kick' | 'ban' }) =>
      authorized(path + '/restrictions', 'POST', { guestId, action }),
    onSuccess: () => setDone('Voice restriction applied.'),
  });
  const remove = useMutation({ mutationFn: (id: string) => authorized(path + '/messages/' + id, 'DELETE'),
    onSuccess: () => setDone('Message deleted.') });
  const settings = useMutation({ mutationFn: () => authorized(path + '/settings', 'PATCH', { topic, slowModeSeconds: Number(slowMode) }),
    onSuccess: () => { setDone('Room settings saved.'); void cache.invalidateQueries({ queryKey: ['room', roomId] }); } });
  return <Dialog title="Voice moderation" close={close} className="managed-rooms">
    {done && <p role="status">{done}</p>}
    {reports.isPending && <Spinner label="Loading reports"/>}
    {reports.error && <Notice text={errorText(reports.error)}/>}
    {restriction.error && <Notice text={errorText(restriction.error)}/>}
    {remove.error && <Notice text={errorText(remove.error)}/>}
    {settings.error && <Notice text={errorText(settings.error)}/>}
    {current.error && <Notice text={errorText(current.error)}/>}
    {current.isSuccess && <form onSubmit={event => { event.preventDefault(); settings.mutate(); }}>
      <label>Conversation topic<Input value={topic} maxLength={100} onChange={event => setTopic(event.target.value)}/></label>
      <label>Slow mode seconds<Input type="number" min={0} max={60} required value={slowMode} onChange={event => setSlowMode(event.target.value)}/></label>
      <Button disabled={settings.isPending}>Save room settings</Button>
    </form>}
    {reports.data?.length === 0 && <Empty>No reports for this Junction.</Empty>}
    <div className="social-list">{reports.data?.map(row => <article className="social-person" key={row._id}>
      <p>{row.reason}</p>
      {row.evidence && <blockquote>{row.evidence}</blockquote>}
      <div className="social-actions">
        {row.messageId && <Button disabled={remove.isPending} onClick={() => remove.mutate(row.messageId!)}>Delete reported message</Button>}
        <Button disabled={restriction.isPending} onClick={() => restriction.mutate({ guestId: row.targetId, action: 'kick' })}>Kick for 5 minutes</Button>
        <Button className="danger" disabled={restriction.isPending}
          onClick={() => restriction.mutate({ guestId: row.targetId, action: 'ban' })}>Ban from voice</Button>
      </div>
    </article>)}</div>
  </Dialog>;
}
