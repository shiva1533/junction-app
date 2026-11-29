import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { customRoomInput, roomCategories, roomThemes, type Guest, type Junction } from '@junction/shared';
import { authorized, errorText, identity, request } from './api';
import { Button, Dialog, Input, Notice, Spinner } from './ui';
import { junctionArtwork } from './junction-artwork';

const capacities = [4, 6, 8, 10, 20] as const;
const languages = ['English', 'Hindi', 'Telugu', 'Tamil', 'Kannada', 'Malayalam', 'Bengali', 'Marathi', 'Other'];
const sampleCity = (room: { slug: string }) => '/cities/' + room.slug + '.svg';

export function CreateRoomDialog({ close, created }: { close: () => void; created: (id: string) => void }) {
  const cities = useQuery({ queryKey: ['custom-room-cities'], queryFn: () => request<{ slug: string; city: string }[]>('/custom-rooms/cities') });
  const [cover, setCover] = useState('');
  const [reading, setReading] = useState(false);
  const [draft, setDraft] = useState({ name: '', city: '', description: '', visibility: 'public', capacity: 4,
    category: 'General Talk', language: 'English', theme: 'Moss', password: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const field = (key: keyof typeof draft, value: string | number) => setDraft(previous => ({ ...previous, [key]: value }));
  const currentCity = cities.data?.find(city => city.slug === draft.city) ?? cities.data?.[0];
  const parsed = customRoomInput.safeParse({ ...draft, city: currentCity?.slug, password: draft.password || undefined, coverImage: cover || undefined });
  async function upload(file?: File) {
    setError('');
    if (!file) { setCover(''); return; }
    if (file.size > 96 * 1024 || !['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setCover('');
      setError('Choose a JPG, PNG or WebP under 96 KiB.');
      return;
    }
    setReading(true);
    try {
      const bitmap = await createImageBitmap(file);
      const acceptable = bitmap.width <= 2048 && bitmap.height <= 2048;
      bitmap.close();
      if (!acceptable) throw Error('Cover dimensions must be 2,048 pixels or smaller.');
      const reader = new FileReader();
      const result = await new Promise<string>((resolve, reject) => {
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(Error('The cover could not be read.'));
        reader.readAsDataURL(file);
      });
      setCover(result);
    } catch (failure) { setCover(''); setError(errorText(failure)); }
    finally { setReading(false); }
  }
  async function submit() {
    if (busy || reading || !parsed.success) return;
    setBusy(true); setError('');
    try { created((await authorized<{ roomId: string }>('/custom-rooms', 'POST', parsed.data)).roomId); }
    catch (failure) { setError(errorText(failure)); }
    finally { setBusy(false); }
  }
  return <Dialog title="Create room" close={close} className="room-editor">
    <form className="room-editor-form" onSubmit={event => { event.preventDefault(); void submit(); }}>
      <div className="room-editor-body">
        {cities.isPending && <Spinner label="Loading cities"/>}
        {cities.error && <Notice text={errorText(cities.error)} retry={() => void cities.refetch()}/>}
        <div className="room-preview" data-theme={draft.theme}>
          {!!(cover || currentCity) && <img src={cover || junctionArtwork(sampleCity(currentCity!))} alt=""/>}
          <div><strong>{draft.name.trim() || 'Your room'}</strong><small>{draft.visibility === 'private' ? 'Invite only' : 'Public'} · {draft.capacity} seats · {draft.category}</small></div>
        </div>
        <fieldset className="room-form room-fields">
          <legend>Room details</legend>
          <label>Title <Input required maxLength={25} value={draft.name} onChange={event => field('name', event.target.value)}/></label>
          <label>City <select aria-label="City" value={currentCity?.slug ?? ''} onChange={event => field('city', event.target.value)}>
            {cities.data?.map(city => <option key={city.slug} value={city.slug}>{city.city}</option>)}</select></label>
          <label>Room type <select value={draft.category} onChange={event => field('category', event.target.value)}>{roomCategories.map(value => <option key={value}>{value}</option>)}</select></label>
          <label className="room-form-wide">Description <Input maxLength={200} value={draft.description} onChange={event => field('description', event.target.value)} placeholder="Optional"/></label>
        </fieldset>
        <fieldset className="room-form room-fields">
          <legend>Access</legend>
          <label>Visibility <select value={draft.visibility} onChange={event => field('visibility', event.target.value)}><option value="public">Public</option><option value="private">Private, invite only</option></select></label>
          <label>Capacity <select value={draft.capacity} onChange={event => field('capacity', Number(event.target.value))}>{capacities.map(value => <option key={value}>{value}</option>)}</select></label>
          <label>Room password <Input type="password" autoComplete="new-password" minLength={8} maxLength={128} value={draft.password} placeholder="Optional" onChange={event => field('password', event.target.value)}/></label>
          <small className="room-form-wide">{draft.visibility === 'private' ? 'Private history is kept after the room empties.' : 'Public chat clears after the configured empty-room grace period.'}</small>
        </fieldset>
        <fieldset className="room-form room-fields">
          <legend>Personalization</legend>
          <label>Language <select value={draft.language} onChange={event => field('language', event.target.value)}>{languages.map(value => <option key={value}>{value}</option>)}</select></label>
          <label>Theme <select value={draft.theme} onChange={event => field('theme', event.target.value)}>{roomThemes.map(value => <option key={value}>{value}</option>)}</select></label>
          <label className="room-form-wide">Cover image <Input type="file" accept="image/jpeg,image/png,image/webp" disabled={reading} onChange={event => void upload(event.target.files?.[0])}/></label>
        </fieldset>
      </div>
      <div className="room-editor-actions">
        {error && <Notice text={error}/>}
        {draft.name && !parsed.success && <small role="status">{parsed.error.issues[0]?.message}</small>}
        <Button className="primary" disabled={busy || reading || !parsed.success}>{busy ? 'Creating…' : 'Create room'}</Button>
      </div>
    </form>
  </Dialog>;
}

export function MyRooms({ close, embedded }: { close: () => void; embedded?: boolean }) {
  const own = identity(state => state.session?.guest.guestId);
  const cache = useQueryClient();
  const rooms = useQuery({ queryKey: ['my-rooms', own], queryFn: () => authorized<{
    slug: string; name: string; visibility: string; status: string; owner?: boolean; online?: number; voice?: number; capacity?: number;
  }[]>('/custom-rooms/mine') });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState('');
  const [invite, setInvite] = useState<{ room: string; link: string }>();
  async function run(action: () => Promise<void>) {
    setBusy(true); setError('');
    try { await action(); }
    catch (failure) { setError(errorText(failure)); }
    finally { setBusy(false); }
  }
  return <Dialog title="My rooms" close={close} className="managed-rooms" embedded={embedded}>
    {rooms.isPending && <Spinner label="Loading rooms"/>}
    {rooms.error && <Notice text={errorText(rooms.error)} retry={() => void rooms.refetch()}/>}
    {error && <Notice text={error}/>}
    {rooms.data?.length === 0 && <p>Rooms you own or moderate will appear here.</p>}
    <div className="social-list">{rooms.data?.map(room => <article className="social-person my-room" key={room.slug}>
      <strong>{room.name}</strong><small>{room.owner ? 'Owner' : 'Moderator'} · {room.visibility} · {room.status}</small>
      {room.online !== undefined && <small>{room.online} online · {room.voice ?? 'Unavailable'} in voice{room.capacity && ' · ' + room.capacity + ' seats'}</small>}
      {!['closed', 'expired'].includes(room.status) && <>
        <div className="form-actions">
          <Link className="button" to={'/junction/' + room.slug + '?manage=1'}>Manage room</Link>
          {room.owner && <Button disabled={busy} onClick={() => void run(async () => {
            const { token } = await authorized<{ token: string }>('/custom-rooms/' + room.slug + '/invite', 'POST', { bypass: false });
            setInvite({ room: room.slug, link: location.origin + '/junction/' + room.slug + '#invite=' + token });
          })}>Share invite</Button>}
        </div>
        {room.owner && <div className="my-room-close">
          {confirm === room.slug ? <>
            <Button className="danger" disabled={busy} onClick={() => void run(async () => {
              await authorized('/custom-rooms/' + room.slug, 'DELETE');
              setConfirm(''); setInvite(undefined);
              await Promise.all([rooms.refetch(), cache.invalidateQueries({ queryKey: ['discovery'] })]);
            })}>Confirm close room</Button><Button onClick={() => setConfirm('')}>Cancel</Button>
          </> : <Button className="danger" disabled={busy} onClick={() => setConfirm(room.slug)}>Close room</Button>}
        </div>}
      </>}
      {invite?.room === room.slug && <><label>Invitation link<Input readOnly value={invite.link} onFocus={event => event.currentTarget.select()}/></label>
        <small>Expires after 24 hours. Generating a new link replaces the previous link.</small></>}
    </article>)}</div>
  </Dialog>;
}

export function ManageRoom({ room, people, own, close, closed }: {
  room: Junction; people: Guest[]; own: string; close: () => void; closed: () => void;
}) {
  const cache = useQueryClient();
  const endpoint = '/custom-rooms/' + room.slug;
  const [name, setName] = useState(room.name);
  const [description, setDescription] = useState(room.description);
  const [capacity, setCapacity] = useState(room.capacity ?? 4);
  const [theme, setTheme] = useState(room.theme ?? 'Moss');
  const [slow, setSlow] = useState('');
  const [password, setPassword] = useState('');
  const [clearPassword, setClearPassword] = useState(false);
  const [bypass, setBypass] = useState(false);
  const [link, setLink] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [target, setTarget] = useState('');
  async function action(operation: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setError(''); setNotice('');
    try { await operation(); }
    catch (failure) { setError(errorText(failure)); }
    finally { setBusy(false); }
  }
  return <Dialog title="Manage room" close={close} className="managed-rooms">
    {error && <Notice text={error}/>}
    {notice && <p role="status">{notice}</p>}
    {room.owner && <>
      <h3 className="room-settings-heading">Room settings</h3>
      <form className="room-form" onSubmit={event => { event.preventDefault(); void action(async () => {
        await authorized(endpoint, 'PATCH', { name, description, capacity, theme,
          ...(slow !== '' ? { slowModeSeconds: Number(slow) } : {}), ...(password || clearPassword ? { password: clearPassword ? null : password } : {}) });
        if (password || clearPassword) setLink('');
        setPassword(''); setClearPassword(false); setNotice('Room settings saved.');
        await Promise.all([cache.invalidateQueries({ queryKey: ['room', room.slug] }), cache.invalidateQueries({ queryKey: ['discovery'] })]);
      }); }}>
        <label>Title <Input value={name} maxLength={25} required onChange={event => setName(event.target.value)}/></label>
        <label>Capacity <select value={capacity} onChange={event => setCapacity(Number(event.target.value))}>{capacities.map(value => <option key={value}>{value}</option>)}</select></label>
        <label className="room-form-wide">Description <Input value={description} maxLength={200} onChange={event => setDescription(event.target.value)}/></label>
        <label>Theme <select value={theme} onChange={event => setTheme(event.target.value as typeof theme)}>{roomThemes.map(value => <option key={value}>{value}</option>)}</select></label>
        <label>Slow mode seconds <Input type="number" min={0} max={60} value={slow} placeholder="Keep current" onChange={event => setSlow(event.target.value)}/></label>
        <label>New password <Input type="password" minLength={8} maxLength={128} autoComplete="new-password" value={password} onChange={event => setPassword(event.target.value)} disabled={clearPassword}/></label>
        <label className="social-check"><input type="checkbox" checked={clearPassword} onChange={event => setClearPassword(event.target.checked)}/> Remove password</label>
        <Button className="primary room-form-wide" disabled={busy}>Save settings</Button>
      </form>
      <h3 className="room-settings-heading">Invitations</h3>
      <label className="social-check"><input type="checkbox" checked={bypass} onChange={event => setBypass(event.target.checked)}/> Allow this link to bypass the room password</label>
      <div className="form-actions"><Button disabled={busy} onClick={() => void action(async () => {
        const { token } = await authorized<{ token: string }>(endpoint + '/invite', 'POST', { bypass });
        setLink(location.origin + '/junction/' + room.slug + '#invite=' + token);
        setNotice('Invite generated. It expires after 24 hours.');
      })}>Generate invite</Button>
        <Button disabled={busy} onClick={() => void action(async () => { await authorized(endpoint + '/invite', 'DELETE'); setLink(''); setNotice('Invite revoked.'); })}>Revoke invite</Button></div>
      {link && <div className="form-actions"><Input readOnly aria-label="Invitation link" value={link} onFocus={event => event.currentTarget.select()}/>
        <Button onClick={() => void action(async () => { await navigator.clipboard.writeText(link); setNotice('Invite copied.'); })}>Copy invite</Button></div>}
    </>}
    <h3 className="room-settings-heading">Moderation</h3>
    <label>Participant <select value={target} onChange={event => setTarget(event.target.value)}><option value="">Select a participant</option>
      {people.filter(person => person.guestId !== own).map(person => <option value={person.guestId} key={person.guestId}>{person.nickname}</option>)}</select></label>
    <div className="form-actions">{(room.owner ? ['kick', 'ban', 'moderator', 'unmoderator'] : ['kick', 'ban']).map(value => <Button key={value}
      disabled={busy || !target} onClick={() => void action(async () => {
        await authorized(endpoint + '/members/' + target, 'POST', { action: value }); setNotice('Participant settings updated.');
      })}>{({ kick: 'Kick', ban: 'Ban for one hour', moderator: 'Make moderator', unmoderator: 'Remove moderator' } as Record<string, string>)[value]}</Button>)}</div>
    {room.owner && <section className="room-danger-zone" aria-label="Close this room">{confirm ? <div className="form-actions"><Button className="danger" disabled={busy} onClick={() => void action(async () => {
      await authorized(endpoint, 'DELETE'); closed();
    })}>Confirm close room</Button><Button onClick={() => setConfirm(false)}>Cancel</Button></div> : <Button className="danger" onClick={() => setConfirm(true)}>Close room</Button>}</section>}
  </Dialog>;
}
