import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react';
import { ArrowRight, AudioLines, Building2, CircleAlert, Headphones, LoaderCircle, MapPin, Star, Users, X } from 'lucide-react';
import { Link } from 'react-router';
import { avatars, profile, type Guest, type Junction } from '@junction/shared';
import { errorText, identity, profileImageUrl, saveProfile } from './api';
import { junctionArtwork } from './junction-artwork';

const symbols = { comet: '☄', moon: '☾', spark: '✦', flower: '✿', wave: '≈', planet: '◉' };
export function Avatar({ avatar, large = false, photo, preview }: { avatar: Guest['avatar']; large?: boolean; photo?: string; preview?: string }) {
  const src = preview || (photo && profileImageUrl(photo));
  const [failed, setFailed] = useState('');
  return <span aria-hidden="true" className={'avatar avatar-' + avatar + (large ? ' avatar-large' : '')}>
    {src && src !== failed ? <img src={src} alt="" onError={() => setFailed(src)}/> :
      avatar in symbols ? symbols[avatar as keyof typeof symbols] : <span className="avatar-portrait"><i/></span>}
  </span>;
}
export function Button({ className = '', ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button className={'button ' + className} {...props} />;
}
export function Input(props: InputHTMLAttributes<HTMLInputElement>) { return <input {...props} />; }
export function Badge({ children }: { children: ReactNode }) { return <span className="badge">{children}</span>; }
export function Disclosure({ label, icon, children, className = '', closeOnAction = false, indicator }: {
  label: string; icon: ReactNode; children: ReactNode; className?: string; closeOnAction?: boolean; indicator?: ReactNode;
}) {
  const details = useRef<HTMLDetailsElement>(null);
  function close(returnFocus: boolean) {
    if (!details.current?.open) return;
    details.current.open = false;
    if (returnFocus) details.current.querySelector('summary')?.focus();
  }
  useEffect(() => {
    function outside(event: PointerEvent) {
      if (!details.current?.contains(event.target as Node)) close(false);
    }
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, []);
  return <details className={'ui-disclosure ' + className} ref={details} onKeyDown={event => {
    if (event.key === 'Escape' && details.current?.open) { event.stopPropagation(); close(true); }
  }}>
    <summary className="button" aria-label={label} title={label}>{icon}{indicator}</summary>
    <div className="ui-disclosure-content glass-popover" onClick={event => {
      if (closeOnAction && (event.target as Element).closest('button, a')) close(true);
    }}>{children}</div>
  </details>;
}
export function Spinner({ label = 'Loading' }: { label?: string }) {
  return <span className="spinner" role="status"><LoaderCircle size={17} />{label}</span>;
}
export function Notice({ text, retry }: { text: string; retry?: () => void }) {
  return <div className="notice" role="alert"><CircleAlert size={18} /><span>{text}</span>{retry && <Button type="button" onClick={retry}>Retry</Button>}</div>;
}
export function Empty({ children }: { children: ReactNode }) { return <p className="empty">{children}</p>; }
export function Skeleton() { return <div role="status" aria-label="Loading Junctions" className="card-grid">{[1, 2, 3, 4].map(key => <div className="skeleton" key={key} />)}</div>; }
export function Toast({ text, close }: { text: string; close: () => void }) {
  return <div className="toast glass-popover" role="status">{text}<Button aria-label="Dismiss" onClick={close}><X size={16}/></Button></div>;
}
export function Dialog({ title, close, children, className = '', embedded = false }: {
  title: string; close: () => void; children: ReactNode; className?: string; embedded?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => { ref.current?.showModal(); }, [embedded]);
  const header = <div className="dialog-top"><h2 id={titleId}>{title}</h2><Button aria-label="Close" onClick={close}><X size={19}/></Button></div>;
  if (embedded) return <section className={'section-panel glass-panel ' + className} aria-labelledby={titleId}>{header}{children}</section>;
  return <dialog ref={ref} className={'glass-modal ' + className} aria-labelledby={titleId} onCancel={event => { event.preventDefault(); close(); }}>
    {header}
    {children}
  </dialog>;
}
export function ProfileDialog({ close, complete, accountNext }: {
  close: () => void; complete: () => void; accountNext?: string;
}) {
  const guest = identity(state => state.session?.guest);
  const [name, setName] = useState(() => guest?.nickname ?? 'Guest ' + (1000 + crypto.getRandomValues(new Uint16Array(1))[0]));
  const [avatar, setAvatar] = useState<Guest['avatar']>(() => guest?.avatar ?? avatars[crypto.getRandomValues(new Uint8Array(1))[0] % avatars.length]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try { await action(); complete(); } catch (failure) { setError(errorText(failure)); }
    finally { setBusy(false); }
  }
  return <Dialog title="Choose your guest identity" close={() => { if (!busy) close(); }}>
    <form onSubmit={event => {
      event.preventDefault();
      const parsed = profile.safeParse({ nickname: name, avatar });
      if (!parsed.success) { setError(parsed.error.issues[0].message); return; }
      void submit(() => saveProfile(parsed.data));
    }}>
      <label htmlFor="nickname">Nickname</label>
      <Input id="nickname" value={name} onChange={event => setName(event.target.value)} minLength={3} maxLength={24} required disabled={busy}/>
      <fieldset disabled={busy}><legend>Avatar</legend><div className="avatar-picker">{avatars.map(value =>
        <button type="button" aria-label={value} aria-pressed={avatar === value} onClick={() => setAvatar(value)} key={value}><Avatar avatar={value}/></button>)}</div></fieldset>
      {error && <Notice text={error}/>}
      <div className="form-actions"><Button className="primary" disabled={busy}>{busy ? 'Saving…' : 'Continue to Junction'}</Button></div>
    </form>
    {!guest && accountNext && <Link className="button" to={'/account?next=' + encodeURIComponent(accountNext.split('#')[0]) +
      (accountNext.includes('#') ? '#' + accountNext.split('#')[1] : '')}>Log in or create an account</Link>}
  </Dialog>;
}
export function Logo() { return <span className="logo"><span><AudioLines size={20} aria-hidden="true"/></span>junction.</span>; }
export function JunctionCard({ room, join, details, disabled, current, favorite, onFavorite }: {
  room: Junction; join: () => void; details?: () => void; disabled?: boolean; current?: boolean; favorite?: boolean; onFavorite?: () => void;
}) {
  const [failedImage, setFailedImage] = useState('');
  return <article className="junction-card compact-room-card" aria-current={current || undefined}>
    <div className="compact-room-media" aria-hidden="true">
      {room.image && failedImage !== room.image
        ? <img src={junctionArtwork(room.image)} alt="" width={96} height={96} loading="lazy" decoding="async" onError={() => setFailedImage(room.image)}/>
        : <Building2 size={27}/>}
    </div>
    <div className="compact-room-body">
      {room.city && <p className="compact-room-location"><MapPin size={13} aria-hidden="true"/>{room.city}</p>}
      <h3>{details ? <button type="button" className="compact-room-title" onClick={details}
        aria-label={'Details for ' + room.name}>{room.name}</button> : room.name}</h3>
      {room.description && <p className="compact-room-description">{room.description}</p>}
      <div className="compact-room-counts">
        {!!room.onlineAvatars?.length && <span className="compact-room-avatars" aria-hidden="true">
          {room.onlineAvatars.map((avatar, index) => <Avatar key={index} avatar={avatar}/>)}
        </span>}
        {!!room.online && <span><Users size={13} aria-hidden="true"/>{room.online} here</span>}
        <span data-active={!!room.voice}><Headphones size={13} aria-hidden="true"/>{typeof room.voice === 'number' ? room.voice + ' in voice' : 'Voice unavailable'}</span>
      </div>
      {favorite !== undefined && <Button type="button" className="favorite-button" aria-pressed={favorite} disabled={!onFavorite}
        aria-label={(favorite ? 'Remove favorite ' : 'Save favorite ') + room.name} onClick={onFavorite}><Star size={16}/></Button>}
    </div>
    <footer className="compact-room-footer">
      <span className="compact-room-online" data-active={!!room.online}>
        <i className={room.online ? 'live-dot' : 'idle-dot'} aria-hidden="true"/>{room.online} online
      </span>
      <Button className="join-button" onClick={join} disabled={disabled || current || room.full}
        aria-label={current ? 'Current' : room.full ? room.name + ' is full' : 'Join ' + room.name}>
        {current ? 'Current' : room.full ? 'Room full' : <>Join <ArrowRight size={14} aria-hidden="true"/></>}
      </Button>
    </footer>
  </article>;
}
