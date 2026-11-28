import { useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { FriendsPage, Guest, SocialPerson } from '@junction/shared';
import { authorized, errorText, identity } from './api';
import { Avatar, Button, Dialog, Empty, Input, Notice, Spinner } from './ui';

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

function Person({ person }: { person: SocialPerson }) {
  return <article className="social-person">
    <div className="social-name"><Avatar avatar={person.avatar}/><strong>{person.nickname}</strong>
      {person.online !== undefined && <span>{person.online ? 'Online' : 'Offline'}</span>}
    </div>
    {person.bio && <p>{person.bio}</p>}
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
  return <Dialog title={guest.nickname} close={close}>
    {query.isPending && <Spinner label="Loading guest profile"/>}
    {query.isError && <Notice text={errorText(query.error)} retry={() => void query.refetch()}/>}
    {query.isSuccess && <Person person={query.data}/>}
    {roomId && <ReportGuest guest={guest} roomId={roomId}/>}
  </Dialog>;
}

function ReportGuest({ guest, roomId }: { guest: Guest; roomId: string }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const report = useMutation({ mutationFn: () => authorized('/junctions/' + roomId + '/reports', 'POST', {
    targetId: guest.guestId, reason,
  }) });
  if (report.isSuccess) return <p role="status">Report submitted.</p>;
  if (!open) return <Button onClick={() => setOpen(true)}>Report guest</Button>;
  return <form onSubmit={event => { event.preventDefault(); report.mutate(); }}>
    <label>Reason for report <Input value={reason} maxLength={500} onChange={event => setReason(event.target.value)}/></label>
    {report.error && <Notice text={errorText(report.error)}/>}
    <Button className="danger" disabled={reason.trim().length < 5 || report.isPending}>Submit report</Button>
    <Button type="button" onClick={() => setOpen(false)}>Cancel report</Button>
  </form>;
}

export function FriendsDialog({ close }: { close: () => void }) {
  const guestId = identity(state => state.session?.guest.guestId);
  const [list, setList] = useState<List>('Friends');
  const [search, setSearch] = useState('');
  const query = useInfiniteQuery({
    queryKey: ['social', guestId, list],
    queryFn: ({ pageParam }) => authorized<FriendsPage>(lists[list] + (pageParam ? '?before=' + pageParam : '')),
    initialPageParam: null as string | null, getNextPageParam: last => last.cursor,
    retry: false, staleTime: 0, refetchInterval: list === 'Friends' ? 30_000 : false,
  });
  const people = query.data?.pages.flatMap(page => page.people) ?? [];
  const filtered = people.filter(person => person.nickname.toLowerCase().includes(search.trim().toLowerCase()));
  return <Dialog title="Friends" close={close}>
    <div className="tabs" aria-label="Social lists">{(Object.keys(lists) as List[]).map(tab =>
      <Button key={tab} className={list === tab ? 'selected' : ''} aria-pressed={list === tab}
        onClick={() => { setList(tab); setSearch(''); }}>{tab}</Button>)}</div>
    <Input aria-label="Search people" placeholder="Search by nickname" value={search} onChange={event => setSearch(event.target.value)}/>
    {query.isPending && <Spinner label="Loading people"/>}
    {query.isError && <Notice text={errorText(query.error)} retry={() => void query.refetch()}/>}
    {query.isSuccess && !filtered.length && <Empty>{search.trim() ? 'No matching people in the loaded results.' :
      list === 'Friends' ? 'Open a guest’s profile in a Junction to add them.' :
      list === 'Requests' ? 'No pending requests.' : 'No blocked guests.'}</Empty>}
    <div className="social-list">{filtered.map(person => <Person key={person.guestId} person={person}/>)}</div>
    {query.hasNextPage && <Button disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
      {query.isFetchingNextPage ? 'Loading…' : 'Load more'}
    </Button>}
  </Dialog>;
}

type VoiceReport = { _id: string; targetId: string; reason: string };
export function ModerationDialog({ roomId, close }: { roomId: string; close: () => void }) {
  const [done, setDone] = useState('');
  const path = '/moderation/junctions/' + roomId;
  const reports = useQuery({ queryKey: ['moderation-reports', roomId],
    queryFn: () => authorized<VoiceReport[]>(path + '/reports'), retry: false });
  const restriction = useMutation({
    mutationFn: ({ guestId, action }: { guestId: string; action: 'kick' | 'ban' }) =>
      authorized(path + '/restrictions', 'POST', { guestId, action }),
    onSuccess: () => setDone('Voice restriction applied.'),
  });
  return <Dialog title="Voice moderation" close={close}>
    {done && <p role="status">{done}</p>}
    {reports.isPending && <Spinner label="Loading reports"/>}
    {reports.error && <Notice text={errorText(reports.error)}/>}
    {restriction.error && <Notice text={errorText(restriction.error)}/>}
    {reports.data?.length === 0 && <Empty>No reports for this Junction.</Empty>}
    <div className="social-list">{reports.data?.map(row => <article className="social-person" key={row._id}>
      <p>{row.reason}</p>
      <div className="social-actions">
        <Button disabled={restriction.isPending} onClick={() => restriction.mutate({ guestId: row.targetId, action: 'kick' })}>Kick for 5 minutes</Button>
        <Button className="danger" disabled={restriction.isPending}
          onClick={() => restriction.mutate({ guestId: row.targetId, action: 'ban' })}>Ban from voice</Button>
      </div>
    </article>)}</div>
  </Dialog>;
}
