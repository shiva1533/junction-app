import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, KeyRound, MessageSquareText, Palette, UserRound, X } from 'lucide-react';
import { Link, useNavigate } from 'react-router';
import {
  accentPalettes, accountProfileUpdate, avatars, availableUsername, chatBackgrounds, defaultAppearance, defaultNotifications,
  nickname, passwordInput, profileCovers, roomThemes, usernameCooldown, type AccountSettings, type AppearanceSettings,
  type Junction, type NotificationSettings, type OwnProfile, type PhotoKind,
} from '@junction/shared';
import { accountAction, applyOwnProfile, authorized, errorText, identity, logout, request } from './api';
import { enableNotificationSound } from './account-preferences';
import { Avatar, Button, Input, Notice, Spinner } from './ui';
import { ProfileCard } from './profile-card';
import { cropPhoto, type CroppedPhoto } from './profile-photo';

const sections = { Profile: UserRound, Appearance: Palette, Notifications: Bell, Recovery: KeyRound };
type Section = keyof typeof sections;
type Dirty = (value: boolean) => void;

function useAction() {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [status, setStatus] = useState('');
  async function run(action: () => Promise<void>, done = '') {
    if (busy) return;
    setBusy(true);
    setFailure('');
    setStatus('');
    try { await action(); setStatus(done); }
    catch (error) { setFailure(errorText(error)); }
    finally { setBusy(false); }
  }
  return { busy, failure, status, run, setFailure };
}

function Result({ action }: { action: ReturnType<typeof useAction> }) {
  return <>{action.failure && <Notice text={action.failure}/>}
    {action.status && <p className="settings-status" role="status">{action.status}</p>}</>;
}

function useDraft<T extends object>(source: T, onDirty: Dirty, extraDirty = false) {
  const [draft, setDraft] = useState<Partial<T>>({});
  const value = { ...source, ...draft };
  const changes = Object.fromEntries((Object.keys(draft) as (keyof T)[]).filter(key =>
    JSON.stringify(source[key]) !== JSON.stringify(value[key])).map(key => [key, value[key]])) as Partial<T>;
  const dirty = Object.keys(changes).length > 0;
  useEffect(() => onDirty(dirty || extraDirty), [dirty, extraDirty, onDirty]);
  return { value, changes, dirty, setDraft, reset: () => setDraft({}),
    set: <K extends keyof T,>(key: K, next: T[K]) => setDraft(current => ({ ...current, [key]: next })),
  };
}

function SettingsActions({ action, dirty, reset, label, disabled = false }: {
  action: ReturnType<typeof useAction>; dirty: boolean; reset: () => void; label: string; disabled?: boolean;
}) {
  return <><Result action={action}/>
    <div className="form-actions">
      <Button className="primary" disabled={!dirty || action.busy || disabled}>{action.busy ? 'Saving…' : label}</Button>
      <Button type="button" disabled={!dirty || action.busy} onClick={reset}>Discard changes</Button>
      {dirty && <small className="settings-unsaved">Unsaved changes</small>}
    </div>
  </>;
}

function UsernameSettings({ user, save }: { user: OwnProfile; save: (value: OwnProfile) => void }) {
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const action = useAction();
  if (!user.username) return <section className="settings-card"><h3>Username</h3>
    <p>Guest identities use a display name. Upgrade in Recovery to claim a username.</p></section>;
  const next = user.usernameChangedAt ? Date.parse(user.usernameChangedAt) + usernameCooldown : 0;
  const locked = Date.now() < next;
  function submit(event: FormEvent) {
    event.preventDefault();
    const parsed = availableUsername.safeParse(name);
    if (!parsed.success) { action.setFailure(parsed.error.issues[0].message); return; }
    void action.run(async () => {
      save(await authorized<OwnProfile>('/account/username', 'PATCH', { username: parsed.data, currentPassword: password }));
      setName(''); setPassword('');
    }, 'Username updated.');
  }
  return <form className="settings-card" onSubmit={submit}>
    <h3>Username <small>@{user.username}</small></h3>
    <p>{locked ? 'You can change your username again on ' + new Date(next).toLocaleString() + '.' : 'You can change your username once every 14 days.'}</p>
    {!locked && <div className="settings-fields">
      <label>New username<Input autoComplete="off" required maxLength={24} value={name} onChange={event => setName(event.target.value)}/></label>
      <label>Current password<Input type="password" autoComplete="current-password" required maxLength={128} value={password}
        onChange={event => setPassword(event.target.value)}/></label>
      <Button disabled={action.busy || !name.trim() || !password}>{action.busy ? 'Saving…' : 'Change username'}</Button>
    </div>}
    <Result action={action}/>
  </form>;
}

function ProfileSettings({ user, onDirty, save }: { user: OwnProfile; onDirty: Dirty; save: (value: OwnProfile) => void }) {
  const profileAction = useAction();
  const mediaAction = useAction();
  const [reading, setReading] = useState(false);
  const [photo, setPhoto] = useState<{ kind: PhotoKind; value: CroppedPhoto }>();
  const rooms = useQuery({ queryKey: ['discovery'], queryFn: () => request<{ rooms: Junction[]; online: number }>('/junctions') });
  const source = { nickname: user.nickname, avatar: user.avatar, bio: user.bio ?? '', language: user.language ?? '',
    favoriteRooms: user.favoriteRooms ?? [], sharePresence: user.sharePresence ?? false, profileTheme: user.profileTheme ?? 'Moss',
    coverPreset: user.coverPhoto ? undefined : user.coverPreset ?? null, useIllustration: undefined as true | undefined };
  const draft = useDraft(source, onDirty, !!photo || reading);
  const value = draft.value;
  const preview = { ...user, ...value, nickname: value.nickname.trim() || 'Your display name', photo: value.useIllustration ? undefined : user.photo,
    coverPreset: value.coverPreset ?? undefined, coverPhoto: 'coverPreset' in draft.changes ? undefined : user.coverPhoto };
  function submit(event: FormEvent) {
    event.preventDefault();
    const parsed = accountProfileUpdate.safeParse(draft.changes);
    const name = !user.username ? nickname.safeParse(value.nickname) : null;
    if (!parsed.success) { profileAction.setFailure(parsed.error.issues[0].message); return; }
    if (name && !name.success) { profileAction.setFailure(name.error.issues[0].message); return; }
    void profileAction.run(async () => {
      save(await authorized<OwnProfile>('/account/profile', 'PATCH', parsed.data));
      draft.reset();
    }, 'Profile saved.');
  }
  async function choose(file: File | undefined, kind: PhotoKind) {
    if (!file) return;
    setReading(true);
    mediaAction.setFailure('');
    try { setPhoto({ kind, value: await cropPhoto(file, kind) }); }
    catch (error) { mediaAction.setFailure(errorText(error)); }
    finally { setReading(false); }
  }
  function upload() {
    if (!photo) return;
    void mediaAction.run(async () => {
      save(await authorized<OwnProfile>('/account/photo/' + photo.kind, 'PUT', photo.value.pixels));
      if (photo.kind === 'cover') draft.set('coverPreset', undefined);
      else draft.set('useIllustration', undefined);
      setPhoto(undefined);
    }, 'Photo saved.');
  }
  function remove(kind: PhotoKind) {
    void mediaAction.run(async () => {
      save(await authorized<OwnProfile>('/account/photo/' + kind, 'DELETE'));
      if (kind === 'cover') draft.set('coverPreset', null);
      if (photo?.kind === kind) setPhoto(undefined);
    }, 'Photo removed.');
  }
  return <>
    <form className="settings-card" onSubmit={submit}>
      <h2>Public profile</h2>
      <p>Your display name, avatar and bio are shown to people you meet in Junction.</p>
      <div className="settings-profile-grid">
        <div className="settings-fields">
          <label>Display name<Input required minLength={3} maxLength={user.username ? 30 : 24} value={value.nickname}
            onChange={event => draft.set('nickname', event.target.value)}/></label>
          <label>About me<textarea value={value.bio} maxLength={160} rows={3} onChange={event => draft.set('bio', event.target.value)}/>
            <small>{value.bio.length}/160</small></label>
        </div>
        <div className="settings-preview"><h3>How others see you</h3>
          <ProfileCard person={preview} avatarPreview={photo?.kind === 'avatar' ? photo.value.preview : undefined}
            coverPreview={photo?.kind === 'cover' ? photo.value.preview : undefined}/></div>
      </div>
      <fieldset><legend>Illustrated avatar</legend><div className="avatar-picker settings-avatars">{avatars.map(avatar =>
        <Button type="button" key={avatar} aria-label={avatar} title={avatar} aria-pressed={value.avatar === avatar && !preview.photo}
          onClick={() => {
            if (user.photo) draft.set('useIllustration', true);
            if (photo?.kind === 'avatar') setPhoto(undefined);
            draft.set('avatar', avatar);
          }}><Avatar avatar={avatar}/></Button>)}</div>
        {user.photo && <p>Save your choice to use an illustration in place of the uploaded photo.</p>}
      </fieldset>
      <fieldset><legend>Personal card theme</legend><div className="settings-options">{roomThemes.map(theme =>
        <Button type="button" key={theme} aria-pressed={value.profileTheme === theme}
          onClick={() => draft.set('profileTheme', theme)}><i className="settings-swatch" data-card-theme={theme}/>{theme}</Button>)}</div></fieldset>
      <fieldset><legend>Cover preset</legend><div className="settings-options">{[null, ...profileCovers].map(cover =>
        <Button type="button" key={cover ?? 'none'} aria-pressed={value.coverPreset === cover && !(cover === null && preview.coverPhoto)}
          onClick={() => {
            if (photo?.kind === 'cover') setPhoto(undefined);
            draft.set('coverPreset', cover);
          }}>{cover ?? 'No cover'}</Button>)}</div></fieldset>
      <details className="settings-extra"><summary>Language, favorites and online status</summary>
        <label>Preferred language<Input maxLength={24} value={value.language} onChange={event => draft.set('language', event.target.value)}/></label>
        {rooms.isPending && <Spinner label="Loading favorite Junctions"/>}
        {rooms.error && <Notice text={errorText(rooms.error)} retry={() => void rooms.refetch()}/>}
        {!!rooms.data?.rooms.length && <fieldset><legend>Favorite Junctions (up to five)</legend><div className="settings-options">
          {rooms.data.rooms.map(room => <label className="settings-check" key={room.slug}>
            <input type="checkbox" checked={value.favoriteRooms.includes(room.slug)}
              disabled={value.favoriteRooms.length >= 5 && !value.favoriteRooms.includes(room.slug)}
              onChange={event => draft.set('favoriteRooms', event.target.checked ? [...value.favoriteRooms, room.slug] :
                value.favoriteRooms.filter(id => id !== room.slug))}/>{room.city}</label>)}</div></fieldset>}
        <label className="settings-check"><input type="checkbox" checked={value.sharePresence}
          onChange={event => draft.set('sharePresence', event.target.checked)}/>Share online status with friends</label>
      </details>
      <SettingsActions action={profileAction} dirty={draft.dirty} reset={draft.reset} label="Save profile" disabled={mediaAction.busy}/>
    </form>
    <section className="settings-card">
      <h3>Profile and cover photos</h3>
      <p>Choose a JPG, PNG or WebP up to 8 MiB. Junction centers the image and crops it to fit.</p>
      <div className="settings-fields settings-photo-fields">{(['avatar', 'cover'] as const).map(kind =>
        <div key={kind}>
          <label>{kind === 'avatar' ? 'Profile photo' : 'Cover photo'}
            <Input type="file" accept="image/jpeg,image/png,image/webp" disabled={reading || mediaAction.busy || profileAction.busy}
              onChange={event => {
                void choose(event.target.files?.[0], kind);
                event.target.value = '';
              }}/></label>
          {(kind === 'avatar' ? user.photo : user.coverPhoto) && <Button type="button" disabled={mediaAction.busy || profileAction.busy}
            onClick={() => remove(kind)}>{kind === 'avatar' ? 'Remove profile photo' : 'Remove cover photo'}</Button>}
        </div>)}</div>
      {reading && <Spinner label="Preparing photo"/>}
      {photo && <div className="form-actions">
        <img className={'settings-crop settings-crop-' + photo.kind} src={photo.value.preview} alt={photo.kind === 'avatar' ? 'Cropped profile photo' : 'Cropped cover photo'}/>
        <Button className="primary" disabled={mediaAction.busy || profileAction.busy} onClick={upload}>{mediaAction.busy ? 'Uploading…' : 'Save photo'}</Button>
        <Button disabled={mediaAction.busy} onClick={() => setPhoto(undefined)}>Discard photo</Button>
      </div>}
      <Result action={mediaAction}/>
    </section>
    <UsernameSettings user={user} save={save}/>
  </>;
}

function Choices<T extends string>({ title, values, current, select, render, label }: {
  title: string; values: readonly T[]; current: T; select: (value: T) => void; render?: (value: T) => ReactNode; label?: (value: T) => string;
}) {
  return <fieldset><legend>{title}</legend><div className="settings-options">{values.map(value =>
    <Button type="button" key={value} aria-pressed={current === value} onClick={() => select(value)}>{render?.(value)}{label?.(value) ?? value}</Button>)}</div></fieldset>;
}

function Appearance({ user, onDirty, save }: { user: OwnProfile; onDirty: Dirty; save: (user: OwnProfile) => void }) {
  const action = useAction();
  const draft = useDraft(user.appearance ?? defaultAppearance, onDirty);
  const value = draft.value;
  function submit(event: FormEvent) {
    event.preventDefault();
    void action.run(async () => {
      save(await authorized<OwnProfile>('/account/appearance', 'PATCH', draft.changes));
      draft.reset();
    }, 'Appearance saved.');
  }
  return <form className="settings-card" onSubmit={submit}>
    <h2>App appearance</h2><p>These choices follow this identity across Junction.</p>
    <Choices<AppearanceSettings['mode']> title="Theme" values={['Light', 'Dark']} current={value.mode}
      label={next => next === 'Dark' ? 'Dark Slate' : 'Light Slate'} render={next => <i className="theme-swatch" data-preview={next} aria-hidden="true"/>}
      select={next => draft.set('mode', next)}/>
    <Choices title="Accent palette" values={accentPalettes} current={value.accent} select={next => draft.set('accent', next)}
      render={next => <i className="settings-swatch" data-accent={next}/>}/>
    <Choices title="Chat background" values={chatBackgrounds} current={value.chatBackground} select={next => draft.set('chatBackground', next)}
      render={next => <i className="settings-pattern" data-chat-background={next}/>}/>
    <label className="settings-check"><input type="checkbox" checked={value.seasonal}
      onChange={event => draft.set('seasonal', event.target.checked)}/>Seasonal decorations</label>
    <Button type="button" onClick={() => draft.setDraft(defaultAppearance)}>Use defaults</Button>
    <SettingsActions action={action} dirty={draft.dirty} reset={draft.reset} label="Save appearance"/>
  </form>;
}

const notificationLabels = {
  friendRequests: 'Friend requests', privateMessages: 'Private messages', groupMessages: 'Group messages',
  junctionActivity: 'Junction activity', sound: 'Notification sounds', desktop: 'Desktop notifications', doNotDisturb: 'Do Not Disturb',
  messagePreviews: 'Text previews in Junction alerts',
} satisfies Record<keyof NotificationSettings, string>;

function Notifications({ user, onDirty, save }: { user: OwnProfile; onDirty: Dirty; save: (user: OwnProfile) => void }) {
  const action = useAction();
  const draft = useDraft(user.notifications ?? defaultNotifications, onDirty);
  const [permission, setPermission] = useState<typeof Notification.permission | 'unsupported'>(() =>
    typeof Notification !== 'undefined' && 'requestPermission' in Notification ? Notification.permission : 'unsupported');
  const [asking, setAsking] = useState(false);
  async function allow() {
    setAsking(true);
    try {
      const allowed = await Notification.requestPermission();
      setPermission(allowed);
      if (allowed === 'granted') draft.set('desktop', true);
    } catch { setPermission('unsupported'); }
    finally { setAsking(false); }
  }
  return <form className="settings-card" onSubmit={event => {
    event.preventDefault();
    void action.run(async () => {
      save(await authorized<OwnProfile>('/account/notifications', 'PATCH', draft.changes));
      draft.reset();
    }, 'Notification preferences saved.');
  }}>
    <h2>Notifications</h2>
    <p>Do Not Disturb pauses optional alerts. Messages, requests and security information remain available in Junction.</p>
    <div className="settings-fields">{(Object.keys(notificationLabels) as (keyof NotificationSettings)[]).map(key =>
      <label className="settings-check" key={key}><input type="checkbox" checked={draft.value[key]} onChange={event => {
        if (key === 'sound' && event.target.checked) enableNotificationSound();
        draft.set(key, event.target.checked);
      }}/>{notificationLabels[key]}</label>)}</div>
    {permission === 'default' && <Button type="button" disabled={asking} onClick={() => void allow()}>Allow desktop notifications in this browser</Button>}
    {permission === 'denied' && <p>This browser has blocked desktop notifications. Change the site permission in your browser settings.</p>}
    {permission === 'unsupported' && <p>Desktop notifications are unavailable in this browser. Your preference can still apply on other devices.</p>}
    {permission === 'granted' && <p>Desktop permission is granted for this browser.</p>}
    <div className="settings-fields">
      <label className="settings-check"><input type="checkbox" disabled/>Game invitations <small>Unavailable until games launch</small></label>
      <label className="settings-check"><input type="checkbox" disabled/>Gift notifications <small>Unavailable until gifts launch</small></label>
    </div>
    <Button type="button" onClick={() => draft.setDraft(defaultNotifications)}>Use defaults</Button>
    <SettingsActions action={action} dirty={draft.dirty} reset={draft.reset} label="Save notifications"/>
  </form>;
}

function Recovery({ data, close, reload }: { data: AccountSettings; close: () => void; reload: () => void }) {
  const { profile, sessions } = data;
  const navigate = useNavigate();
  const passwordAction = useAction();
  const sessionAction = useAction();
  const [current, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [revokePassword, setRevokePassword] = useState('');
  const [code, setCode] = useState('');
  function change(event: FormEvent) {
    event.preventDefault();
    if (password !== confirm) { passwordAction.setFailure('Passwords must match.'); return; }
    if (!passwordInput.safeParse(password).success) { passwordAction.setFailure('Use a password of 12–128 characters.'); return; }
    void passwordAction.run(async () => {
      setCode(await accountAction('password', { currentPassword: current, password }) ?? '');
      setCurrent(''); setPassword(''); setConfirm('');
      reload();
    }, 'Password changed.');
  }
  return <>
    <section className="settings-card"><h2>Recovery</h2>
      {profile.username ? <p>Use your one-time recovery code to recover this account. Without the code there is no email reset. A password change issues a new code and signs out other sessions.</p> :
        <><p>Your guest identity expires at the end of its guest session. It has no recovery code. Upgrade now to keep your profile and eligible connections.</p>
          <Link className="button primary" to="/account?mode=register" onClick={close}>Upgrade to an account</Link></>}
    </section>
    {profile.username && <form className="settings-card" onSubmit={change}>
      <h3>Change password</h3>
      {code && <label>New recovery code<Input readOnly value={code} onFocus={event => event.target.select()}/>
        <small>Save this code somewhere private. It is shown only now.</small></label>}
      <div className="settings-fields">
        <label>Current password<Input type="password" autoComplete="current-password" required value={current}
          maxLength={128} onChange={event => setCurrent(event.target.value)}/></label>
        <label>New password<Input type="password" autoComplete="new-password" required minLength={12} maxLength={128} value={password}
          onChange={event => setPassword(event.target.value)}/></label>
        <label>Confirm new password<Input type="password" autoComplete="new-password" required minLength={12} maxLength={128} value={confirm}
          onChange={event => setConfirm(event.target.value)}/></label>
      </div>
      <Result action={passwordAction}/>
      <Button className="primary" disabled={passwordAction.busy || sessionAction.busy}>Save new password</Button>
    </form>}
    <section className="settings-card">
      <h3>{profile.username ? 'Active sessions' : 'Guest session'}</h3>
      {sessions.length ? <ul className="settings-sessions">{sessions.map((session, index) =>
        <li key={index}><strong>{session.current ? 'This session' : 'Other session'}</strong>
          <span>Last used {new Date(session.lastUsedAt).toLocaleString()}</span>
          <span>Expires {new Date(session.expiresAt).toLocaleString()}</span></li>)}</ul> : <p>No active sessions returned.</p>}
      {profile.username && sessions.some(session => !session.current) && <form className="settings-fields" onSubmit={event => {
        event.preventDefault();
        void sessionAction.run(async () => {
          await authorized('/account/sessions/revoke', 'POST', { currentPassword: revokePassword });
          setRevokePassword(''); reload();
        }, 'Other sessions signed out.');
      }}>
        <label>Current password to sign out other sessions<Input type="password" required autoComplete="current-password"
          value={revokePassword} maxLength={128} onChange={event => setRevokePassword(event.target.value)}/></label>
        <Button disabled={sessionAction.busy || passwordAction.busy}>Sign out other sessions</Button>
      </form>}
      <Result action={sessionAction}/>
      <Button className="danger" disabled={sessionAction.busy || passwordAction.busy} onClick={() =>
        void sessionAction.run(async () => { await logout(); close(); void navigate('/'); })}>
        {profile.username ? 'Log out' : 'End guest session'}</Button>
    </section>
  </>;
}

export default function AccountSettingsDialog({ close, initialSection = 'Profile' }: { close: () => void; initialSection?: Section }) {
  const guest = identity(state => state.session?.guest);
  const guestId = guest?.guestId;
  const queryKey = ['account-settings', guestId];
  const cache = useQueryClient();
  const query = useQuery({ queryKey, enabled: !!guestId, queryFn: () => authorized<AccountSettings>('/account/settings'), retry: false });
  const [section, setSection] = useState<Section>(initialSection);
  const [dirty, setDirty] = useState(false);
  const [confirm, setConfirm] = useState<(() => void) | null>(null);
  const [feedback, setFeedback] = useState(false);
  const [content, setContent] = useState('');
  const feedbackAction = useAction();
  const ref = useRef<HTMLDialogElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const heading = useId();
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => { if (dialog?.open) dialog.close(); };
  }, []);
  useEffect(() => { if (scroll.current) scroll.current.scrollTop = 0; }, [section, feedback]);
  useEffect(() => { if (!guestId) close(); }, [guestId, close]);

  function requestAction(action: () => void) {
    if (dirty || feedback && !!content.trim()) setConfirm(() => action);
    else action();
  }
  function save(profile: OwnProfile) {
    applyOwnProfile(profile);
    cache.setQueryData<AccountSettings>(queryKey, previous => previous && (profile.settingsVersion ?? 0) >= (previous.profile.settingsVersion ?? 0)
      ? { ...previous, profile } : previous);
  }
  const data = query.data;
  return <dialog className="settings-dialog glass-modal" ref={ref} aria-labelledby={heading}
    onCancel={event => { event.preventDefault(); requestAction(close); }}>
    <header className="settings-header">
      {guest && <Avatar avatar={guest.avatar} photo={guest.photo} large/>}
      <div><h1 id={heading}>Account settings</h1>{guest && <p>{guest.nickname}</p>}</div>
      <Button type="button" onClick={() => requestAction(() => { setFeedback(!feedback); setDirty(false); setContent(''); })}>
        <MessageSquareText size={17}/> Feedback</Button>
      <Button type="button" aria-label="Close account settings" autoFocus onClick={() => requestAction(close)}><X size={20}/></Button>
    </header>
    <div className="settings-layout">
      <nav aria-label="Account settings sections">{(Object.keys(sections) as Section[]).map(tab => {
        const Icon = sections[tab];
        return <Button key={tab} type="button" aria-current={tab === section && !feedback ? 'page' : undefined}
          onClick={() => {
            if (tab !== section || feedback) requestAction(() => { setDirty(false); setContent(''); setSection(tab); setFeedback(false); });
          }}><Icon size={17}/>{tab}</Button>;
      })}</nav>
      <div ref={scroll} className="settings-content">
        {confirm && <div className="settings-card settings-confirm" role="alert">
          <strong>Discard unsaved changes?</strong><div className="form-actions">
            <Button className="danger" type="button" onClick={() => { setConfirm(null); confirm(); }}>Discard and continue</Button>
            <Button type="button" onClick={() => setConfirm(null)}>Keep editing</Button></div>
        </div>}
        {feedback ? <form className="settings-card" onSubmit={event => {
          event.preventDefault();
          void feedbackAction.run(async () => {
            await authorized('/account/feedback', 'POST', { content });
            setContent('');
          }, 'Feedback sent. Thank you.');
        }}>
          <h2>Send feedback</h2><p>Tell us what worked or what needs attention.</p>
          <label>Feedback<textarea minLength={5} maxLength={1000} required rows={5} value={content} onChange={event => setContent(event.target.value)}/></label>
          <Result action={feedbackAction}/>
          <Button className="primary" disabled={feedbackAction.busy || content.trim().length < 5}>Send feedback</Button>
        </form> : <>
          {query.isPending && <Spinner label="Loading account settings"/>}
          {query.error && <Notice text={errorText(query.error)} retry={() => void query.refetch()}/>}
          {data && section === 'Profile' && <ProfileSettings user={data.profile} onDirty={setDirty} save={save}/>}
          {data && section === 'Appearance' && <Appearance user={data.profile} onDirty={setDirty} save={save}/>}
          {data && section === 'Notifications' && <Notifications user={data.profile} onDirty={setDirty} save={save}/>}
          {data && section === 'Recovery' && <Recovery data={data} close={close} reload={() => void query.refetch()}/>}
        </>}
      </div>
    </div>
  </dialog>;
}
