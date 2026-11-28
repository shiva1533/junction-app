import { useEffect, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react';
import { ArrowRight, AudioLines, CircleAlert, Headphones, LoaderCircle, Users, X } from 'lucide-react';
import { avatars, profileUpdate, type Guest, type Junction } from '@junction/shared';
import { errorText, identity, logout, saveProfile } from './api';

const symbols = { comet: '☄', moon: '☾', spark: '✦', flower: '✿', wave: '≈', planet: '◉' };
export function Avatar({ avatar, large = false }: { avatar: Guest['avatar']; large?: boolean }) {
  return <span aria-hidden="true" className={'avatar avatar-' + avatar + (large ? ' avatar-large' : '')}>{symbols[avatar]}</span>;
}
export function Button({ className = '', ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button className={'button ' + className} {...props} />;
}
export function Input(props: InputHTMLAttributes<HTMLInputElement>) { return <input {...props} />; }
export function Badge({ children }: { children: ReactNode }) { return <span className="badge">{children}</span>; }
export function Spinner({ label = 'Loading' }: { label?: string }) {
  return <span className="spinner" role="status"><LoaderCircle size={17} />{label}</span>;
}
export function Notice({ text, retry }: { text: string; retry?: () => void }) {
  return <div className="notice" role="alert"><CircleAlert size={18} /><span>{text}</span>{retry && <Button onClick={retry}>Retry</Button>}</div>;
}
export function Empty({ children }: { children: ReactNode }) { return <p className="empty">{children}</p>; }
export function Skeleton() { return <div role="status" aria-label="Loading Junctions" className="card-grid">{[1, 2, 3, 4].map(key => <div className="skeleton" key={key} />)}</div>; }
export function Toast({ text, close }: { text: string; close: () => void }) {
  return <div className="toast" role="status">{text}<Button aria-label="Dismiss" onClick={close}><X size={16}/></Button></div>;
}
export function Dialog({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog ref={ref} aria-labelledby="dialog-title" onCancel={event => { event.preventDefault(); close(); }}>
    <div className="dialog-top"><h2 id="dialog-title">{title}</h2><Button aria-label="Close" onClick={close}><X size={19}/></Button></div>
    {children}
  </dialog>;
}
export function ProfileDialog({ close, complete, canReset = false, rooms = [] }: {
  close: () => void; complete: () => void; canReset?: boolean; rooms?: Junction[];
}) {
  const guest = identity(state => state.session?.guest);
  const [name, setName] = useState(() => guest?.nickname ?? 'Guest ' + (1000 + crypto.getRandomValues(new Uint16Array(1))[0]));
  const [avatar, setAvatar] = useState<Guest['avatar']>(() => guest?.avatar ?? avatars[crypto.getRandomValues(new Uint8Array(1))[0] % avatars.length]);
  const [bio, setBio] = useState(guest?.bio ?? '');
  const [language, setLanguage] = useState(guest?.language ?? '');
  const [favorites, setFavorites] = useState(guest?.favoriteRooms ?? []);
  const [sharePresence, setSharePresence] = useState(guest?.sharePresence ?? false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try { await action(); complete(); } catch (failure) { setError(errorText(failure)); }
    finally { setBusy(false); }
  }
  return <Dialog title={guest && canReset ? 'Guest profile' : 'Choose your guest identity'} close={() => { if (!busy) close(); }}>
    <form onSubmit={event => {
      event.preventDefault();
      const parsed = profileUpdate.safeParse({ nickname: name, avatar,
        ...(guest && canReset ? { bio, language, favoriteRooms: favorites, sharePresence } : {}) });
      if (!parsed.success) { setError(parsed.error.issues[0].message); return; }
      void submit(() => saveProfile(parsed.data));
    }}>
      <label htmlFor="nickname">Nickname</label>
      <Input id="nickname" value={name} onChange={event => setName(event.target.value)} minLength={3} maxLength={24} required disabled={busy}/>
      <fieldset disabled={busy}><legend>Avatar</legend><div className="avatar-picker">{avatars.map(value =>
        <button type="button" aria-label={value} aria-pressed={avatar === value} onClick={() => setAvatar(value)} key={value}><Avatar avatar={value}/></button>)}</div></fieldset>
      {guest && canReset && <fieldset disabled={busy}>
        <label htmlFor="guest-bio">Bio</label>
        <Input id="guest-bio" maxLength={160} value={bio} onChange={event => setBio(event.target.value)}/>
        <label htmlFor="guest-language">Preferred language</label>
        <Input id="guest-language" maxLength={24} value={language} onChange={event => setLanguage(event.target.value)}/>
        {!!rooms.length && <fieldset className="social-favorites"><legend>Favorite Junctions · Up to 5</legend>{rooms.map(room =>
          <label key={room.slug}><input type="checkbox" checked={favorites.includes(room.slug)}
            disabled={favorites.length >= 5 && !favorites.includes(room.slug)}
            onChange={event => setFavorites(previous => event.target.checked ? [...previous, room.slug] : previous.filter(value => value !== room.slug))}/>
            {room.city}</label>)}</fieldset>}
        <label className="social-check"><input type="checkbox" checked={sharePresence} onChange={event => setSharePresence(event.target.checked)}/>
          Share online status with friends</label>
      </fieldset>}
      {error && <Notice text={error}/>}
      <div className="form-actions"><Button className="primary" disabled={busy}>{busy ? 'Saving…' : canReset ? 'Save profile' : 'Continue to Junction'}</Button>
      {guest && canReset && <Button type="button" disabled={busy} onClick={() => void submit(logout)}>Reset identity</Button>}</div>
    </form>
  </Dialog>;
}
export function Logo() { return <span className="logo"><span><AudioLines size={21}/></span>Junction</span>; }
export function JunctionCard({ room, join, disabled }: { room: Junction; join: () => void; disabled?: boolean }) {
  return <article className="junction-card">
    <div className="city-art"><img src={room.image} alt="" loading="lazy"/><Badge>{room.category}</Badge></div>
    <div className="card-body">
      <div className="counts"><span><i className={room.online ? 'live-dot' : 'idle-dot'}/>{room.online ? 'Active now' : 'Quiet now'}</span></div>
      <h3>{room.name}</h3><p>{room.description}</p>
      <div className="card-footer">
        <div className="counts"><span title="Online guests"><Users size={15}/>{room.online}</span><span title="Voice participants"><Headphones size={15}/>{room.voice ?? 'Unavailable'}</span></div>
        <Button className="join-button" onClick={join} disabled={disabled} aria-label={'Join ' + room.name}>Join <ArrowRight size={15}/></Button>
      </div>
    </div>
  </article>;
}
