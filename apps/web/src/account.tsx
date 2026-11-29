import { useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { AudioLines, Eye, EyeOff, KeyRound, MessageCircle, Users } from 'lucide-react';
import { registration, usernameInput } from '@junction/shared';
import { accountAction, errorText, identity, logout } from './api';
import { Button, Input, Logo, Notice, ProfileDialog } from './ui';

type Mode = 'login' | 'register' | 'recover' | 'password';
export default function AccountPage() {
  const navigate = useNavigate();
  const [query] = useSearchParams();
  const location = useLocation();
  const session = identity(state => state.session);
  const guest = session?.guest;
  const mode: Mode = query.get('mode') === 'register' ? 'register'
    : query.get('mode') === 'recover' ? 'recover' : query.get('mode') === 'password' && guest?.username ? 'password' : 'login';
  const requested = query.get('next') ?? '';
  const next = /^\/junction\/[a-z][a-z0-9-]{1,39}$/.test(requested)
    ? requested + (/^#invite=[A-Za-z0-9_-]{43}$/.test(location.hash) ? location.hash : '')
    : requested === '/messages' ? requested : '/';
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [currentPassword, setCurrent] = useState('');
  const [recoveryCode, setRecovery] = useState('');
  const [issued, setIssued] = useState('');
  const [visible, setVisible] = useState(false);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState('');
  const [guestOpen, setGuestOpen] = useState(false);
  const registrationMode = mode === 'register';
  const showConfirm = mode !== 'login';
  const titles = { login: 'Welcome back.', register: 'Make yourself at home.', recover: 'Recover your account.', password: 'Change your password.' };
  function changeMode(value: Mode) {
    const params = new URLSearchParams(query);
    params.set('mode', value);
    void navigate({ search: params.toString(), hash: location.hash }, { replace: true });
    setFailure('');
    setPassword('');
    setConfirm('');
    setVisible(false);
    setRecovery('');
    setCurrent('');
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    setFailure('');
    if (showConfirm && password !== confirm) { setFailure('Passwords must match.'); return; }
    const parsedUsername = usernameInput.safeParse(username);
    if (mode !== 'password' && !parsedUsername.success) { setFailure(parsedUsername.error.issues[0].message); return; }
    if (registrationMode && !registration.safeParse({ username, password, confirm }).success) {
      setFailure('Choose a username and a password of at least 12 characters.'); return;
    }
    setPending(true);
    try {
      const body = mode === 'register' ? { username, password, confirm }
        : mode === 'recover' ? { username, password, recoveryCode: recoveryCode.trim() }
        : mode === 'password' ? { currentPassword, password } : { username, password };
      const code = await accountAction(mode, body);
      if (code) setIssued(code);
      else void navigate(next);
    } catch (error) { setFailure(errorText(error)); }
    finally { setPending(false); }
  }
  return <main className="account-layout">
    <header className="account-top"><Link to="/" aria-label="Junction home"><Logo/></Link><Link to="/">Explore Junctions</Link></header>
    <section className="account-story">
      <div className="account-illustration" aria-hidden="true"><i/><i/><span><AudioLines size={44}/></span><span><MessageCircle size={27}/></span><span><Users size={22}/></span></div>
      <h1>Good conversations.<br/><em>Better connections.</em></h1>
      <p>Meet new people, join conversations, and find your corner of the internet.</p>
    </section>
    <section className="account-card glass-modal" aria-labelledby="account-heading">
      <div className="account-mark"><KeyRound size={21}/></div>
      {issued ? <>
        <h2 id="account-heading">Save your recovery code</h2>
        <p>This code is shown once. Store it somewhere private. You’ll need it to recover your account without an email address.</p>
        <Input aria-label="Recovery code" readOnly value={issued} onFocus={event => event.currentTarget.select()}/>
        <Button className="primary" onClick={() => void navigate(next)}>Continue to Junction</Button>
      </> : <>
        <h2 id="account-heading">{titles[mode]}</h2>
        <p>{registrationMode ? guest && !guest.username ? 'Keep your profile, friends and favorites on this account.' : 'Choose a username and password. Save your recovery code when you finish.' :
          mode === 'recover' ? 'Enter the recovery code you saved and choose a new password.' : mode === 'password' ?
          'Changing your password signs you out on other devices and creates a new recovery code.' : 'Log in to keep your profile and connections across devices.'}</p>
        {(mode === 'login' || registrationMode) && <div className="account-tabs" aria-label="Account options">
          <Button disabled={pending} aria-pressed={!registrationMode} onClick={() => changeMode('login')}>Log in</Button>
          <Button disabled={pending} aria-pressed={registrationMode} onClick={() => changeMode('register')}>Create account</Button>
        </div>}
        {failure && <Notice text={failure}/>}
        <form className="account-form" onSubmit={event => void submit(event)} key={mode}>
          {mode !== 'password' && <label>Username<Input autoComplete="username" autoCapitalize="none" required value={username} onChange={event => setUsername(event.target.value)} maxLength={24}/></label>}
          {mode === 'password' && <label>Current password<Input autoComplete="current-password" type="password" required maxLength={128} value={currentPassword} onChange={event => setCurrent(event.target.value)}/></label>}
          {mode === 'recover' && <label>Recovery code<Input autoComplete="off" required value={recoveryCode} onChange={event => setRecovery(event.target.value)}/></label>}
          <label htmlFor="account-password">{mode === 'password' || mode === 'recover' ? 'New password' : 'Password'}</label>
          <div className="password-field"><Input id="account-password" autoComplete={showConfirm ? 'new-password' : 'current-password'} type={visible ? 'text' : 'password'}
            required minLength={showConfirm ? 12 : undefined} maxLength={128} value={password} onChange={event => setPassword(event.target.value)}/>
            <Button type="button" aria-label={visible ? 'Hide password' : 'Show password'} onClick={() => setVisible(value => !value)}>{visible ? <EyeOff size={17}/> : <Eye size={17}/>}</Button></div>
          {showConfirm && <label>Confirm password<Input autoComplete="new-password" type={visible ? 'text' : 'password'} required minLength={12} maxLength={128} value={confirm} onChange={event => setConfirm(event.target.value)}/></label>}
          <Button className="primary" disabled={pending || registrationMode && !!guest?.username}>{pending ? 'Please wait…' : { login: 'Log in', register: 'Create account', recover: 'Reset password', password: 'Save new password' }[mode]}</Button>
        </form>
        {mode === 'login' && <Button className="account-link" onClick={() => changeMode('recover')} disabled={pending}>Forgot password?</Button>}
        {mode === 'recover' && <Button className="account-link" onClick={() => changeMode('login')} disabled={pending}>Back to login</Button>}
        {mode !== 'password' && <Button className="guest-entry" disabled={pending} onClick={() => {
          if (guest && !guest.username) void navigate(next);
          else if (guest?.username) {
            setPending(true);
            void logout().then(() => setGuestOpen(true)).catch(error => setFailure(errorText(error))).finally(() => setPending(false));
          } else setGuestOpen(true);
        }}>Continue as Guest</Button>}
      </>}
    </section>
    {guestOpen && <ProfileDialog close={() => setGuestOpen(false)} complete={() => void navigate(next)}/>}
  </main>;
}
