import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { createPortal } from 'react-dom';
import { Hand, Headphones, Mic, MicOff, MonitorUp, PhoneOff, Settings2, Volume2, VolumeX } from 'lucide-react';
import type { Guest, IceSettings, MatchState, VoiceSnapshot } from '@junction/shared';
import { authorized, errorText } from './api';
import { outcome, type ChatSocket } from './chat';
import { Avatar, Button, Disclosure, Notice } from './ui';
import { VoiceMesh, type MeshState, type VoiceQuality } from './webrtc';
import { ScreenStage } from './screen-stage';
import type { ScreenQuality } from './screen-capture';
import { ReactionGlyph, ReactionPicker, useVoiceReactions } from './voice-reactions';
import { junctionVoice } from './voice-session-state';

const microphoneRecoveryMs = 20_000;

type AudioOutputPicker = MediaDevices & { selectAudioOutput?: () => Promise<MediaDeviceInfo> };

export default function RoomVoice({ roomId, socket, guest, openProfile, participants, voiceGuestIds = [], directCall = false, toolbarTarget, statusTarget, matchTarget, aloneAction, onPublishing, minimized = false, roomName, miniAboveDock, onVoiceChanged, leaving = false }: {
  roomId: string; socket: ChatSocket | null; guest: Guest; openProfile: (guest: Guest) => void; directCall?: boolean;
  leaving?: boolean;
  participants?: Guest[];
  voiceGuestIds?: string[];
  toolbarTarget?: HTMLElement | null;
  statusTarget?: HTMLElement | null;
  matchTarget?: HTMLElement | null;
  aloneAction?: ReactNode;
  onPublishing?: (publishing: boolean) => void;
  minimized?: boolean;
  roomName?: string;
  miniAboveDock?: boolean;
  onVoiceChanged?: () => void;
}) {
  const [settings, setSettings] = useState<IceSettings>();
  const [consent, setConsent] = useState(() => {
    try { return sessionStorage.getItem('junction-direct-voice-v1') === 'accepted'; } catch { return false; }
  });
  const [wanted, setWanted] = useState(!directCall);
  const [leftVoice, setLeftVoice] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [speaker, setSpeaker] = useState(true);
  const [volume, setVolume] = useState(1);
  const [dataSaver, setDataSaver] = useState(() => {
    try { return localStorage.getItem('junction-voice-quality') === 'saver'; } catch { return false; }
  });
  const [revision, retry] = useState(0);
  const [state, setState] = useState<MeshState | null>(null);
  const reactions = useVoiceReactions(socket, state);
  const junctionBusy = junctionVoice(value => directCall && !!value.peerId);
  const activePeerId = state?.ownPeerId;
  useEffect(() => {
    if (directCall || !activePeerId) return;
    junctionVoice.setState({ peerId: activePeerId });
    return () => {
      if (junctionVoice.getState().peerId === activePeerId) junctionVoice.setState({ peerId: undefined });
    };
  }, [directCall, activePeerId]);
  const [match, setMatch] = useState<MatchState>({ status: 'idle' });
  const [matchAccepted, setMatchAccepted] = useState(false);
  const [failure, setFailure] = useState('');
  const [matchFailure, setMatchFailure] = useState('');
  const [busy, setBusy] = useState(false);
  const [shareAudio, setShareAudio] = useState(false);
  const [screenQuality, setScreenQuality] = useState<ScreenQuality>('standard');
  const [screenError, setScreenError] = useState('');
  const [output, setOutput] = useState<MediaDeviceInfo>();
  const [choosingOutput, setChoosingOutput] = useState(false);
  const [outputError, setOutputError] = useState('');
  const devices: AudioOutputPicker | undefined = navigator.mediaDevices;
  const canChooseOutput = typeof devices?.selectAudioOutput === 'function' && typeof HTMLMediaElement.prototype.setSinkId === 'function';
  const screenSupported = typeof navigator.mediaDevices?.getDisplayMedia === 'function';
  const mesh = useRef<VoiceMesh | null>(null);
  const parkedMicrophone = useRef<{ track: MediaStreamTrack; expiry: number; until: number } | null>(null);
  const releaseParkedMicrophone = useCallback(() => {
    const parked = parkedMicrophone.current;
    if (!parked) return;
    parkedMicrophone.current = null;
    window.clearTimeout(parked.expiry);
    parked.track.stop();
  }, []);
  useEffect(() => releaseParkedMicrophone, [releaseParkedMicrophone, roomId, guest.guestId]);
  useEffect(() => { if (leaving) releaseParkedMicrophone(); }, [leaving, releaseParkedMicrophone]);
  const playback = useRef({ speaker, volume });
  const quality = useRef(dataSaver);
  const outputId = useRef('');
  const matchId = match.status === 'active' ? match.id : undefined;
  const voiceAllowed = settings?.mode === 'relay' || settings?.mode === 'all' && consent;
  const publishing = !!(state?.microphone || state?.capture.video || state?.capture.pending);
  useEffect(() => {
    onPublishing?.(publishing);
    return () => onPublishing?.(false);
  }, [publishing, onPublishing]);

  useEffect(() => {
    if (!socket) return;
    const update = (next: MatchState) => {
      setMatch(next);
      if (next.status === 'idle') setMatchAccepted(false);
    };
    socket.on('match:state', update);
    return () => {
      socket.off('match:state', update);
      setMatch({ status: 'idle' });
      setMatchAccepted(false);
    };
  }, [socket]);

  useEffect(() => {
    if (!socket) return;
    let current = true;
    setSettings(undefined);
    setFailure('');
    void authorized<IceSettings>('/voice/config?roomId=' + encodeURIComponent(roomId)).then(value => {
      if (current) setSettings(value);
    }).catch(error => { if (current) setFailure(errorText(error)); });
    return () => { current = false; };
  }, [socket, roomId, revision]);

  useEffect(() => {
    if (!socket || !settings || leftVoice || leaving || junctionBusy || (directCall ? !matchId : !wanted && !matchId) || !voiceAllowed) return;
    if (typeof RTCPeerConnection === 'undefined') {
      setFailure('This browser does not support WebRTC voice.');
      return;
    }
    let cancelled = false;
    let peerId: string | undefined;
    let engine: VoiceMesh | undefined;
    setFailure('');
    const cleanup = (id: string) => {
      if (socket.connected) void socket.timeout(8000).emitWithAck('webrtc:leave', { peerId: id }).then(onVoiceChanged).catch(() => {});
    };
    const revoked = (event: { peerId: string; message: string }) => {
      if (event.peerId !== peerId) return;
      peerId = undefined;
      releaseParkedMicrophone();
      engine?.close();
      mesh.current = null;
      setState(null);
      if (!matchId) setWanted(false);
      setFailure(event.message);
    };
    const sync = (value: VoiceSnapshot) => engine?.reconcile(value);
    const signal = (event: Parameters<VoiceMesh['receive']>[0]) => engine?.receive(event);
    const disconnect = (reason: string) => {
      const interrupted = !matchId && !directCall && ['transport close', 'transport error', 'ping timeout'].includes(reason);
      setReconnecting(interrupted);
      setSettings(undefined);
      if (interrupted) {
        const track = engine?.takeMicrophone();
        if (track) {
          releaseParkedMicrophone();
          parkedMicrophone.current = { track, until: Date.now() + microphoneRecoveryMs,
            expiry: window.setTimeout(releaseParkedMicrophone, microphoneRecoveryMs) };
        }
      } else {
        releaseParkedMicrophone();
      }
      engine?.close();
    };
    socket.on('webrtc:peers', sync);
    socket.on('webrtc:signal', signal);
    socket.on('webrtc:revoked', revoked);
    socket.on('disconnect', disconnect);
    void (async () => {
      try {
        const reservation = outcome<VoiceSnapshot>(await socket.timeout(8000).emitWithAck('webrtc:join', {
          roomId, directConsent: consent, matchId, screenCapable: true,
        }));
        if (cancelled) { cleanup(reservation.ownPeerId); return; }
        const id = reservation.ownPeerId;
        peerId = id;
        engine = new VoiceMesh(socket, id, { ...settings, bitrate: quality.current ? Math.min(16000, settings.bitrate) : settings.bitrate },
          setState, setFailure, reservation.space);
        mesh.current = engine;
        engine.setPlayback(playback.current.speaker, playback.current.volume);
        if (outputId.current) void engine.setOutputDevice(outputId.current);
        const ready = outcome<VoiceSnapshot>(await socket.timeout(8000).emitWithAck('webrtc:ready', { peerId: id }));
        if (!cancelled && peerId === id) {
          // The readiness broadcast may have already established peer connections.
          engine.ensureInitialSnapshot(ready);
          setReconnecting(false);
          onVoiceChanged?.();
          const parked = parkedMicrophone.current;
          if (parked) {
            parkedMicrophone.current = null;
            window.clearTimeout(parked.expiry);
            if (matchId || directCall || Date.now() >= parked.until) parked.track.stop();
            else void engine.resumeMic(parked.track).catch(error => { if (!cancelled) setFailure(errorText(error)); });
          }
        }
      } catch (error) {
        if (!cancelled) {
          releaseParkedMicrophone();
          engine?.close();
          mesh.current = null;
          if (peerId) cleanup(peerId);
          peerId = undefined;
          setState(null);
          if (!matchId) setWanted(false);
          setReconnecting(false);
          setFailure(errorText(error));
        }
      }
    })();
    return () => {
      cancelled = true;
      socket.off('webrtc:peers', sync);
      socket.off('webrtc:signal', signal);
      socket.off('webrtc:revoked', revoked);
      socket.off('disconnect', disconnect);
      engine?.close();
      if (mesh.current === engine) mesh.current = null;
      if (peerId) cleanup(peerId);
      setState(null);
    };
  }, [socket, settings, roomId, wanted, voiceAllowed, consent, matchId, directCall, leftVoice, leaving, junctionBusy, onVoiceChanged, releaseParkedMicrophone]);

  function acceptPrivacy() {
    try { sessionStorage.setItem('junction-direct-voice-v1', 'accepted'); } catch { /* Keep consent for this visit. */ }
    setConsent(true);
    if (!directCall) setWanted(true);
  }
  function changePlayback(on: boolean, level: number) {
    setSpeaker(on);
    setVolume(level);
    playback.current = { speaker: on, volume: level };
    mesh.current?.setPlayback(on, level);
    if (on && (!speaker || state?.playback === false)) void mesh.current?.enableAudio();
  }
  function rejoin() {
    setLeftVoice(false);
    setFailure('');
    setSettings(undefined);
    if (!matchId) setWanted(true);
    retry(value => value + 1);
  }
  async function changeOutput(useDefault = false) {
    if (!canChooseOutput || choosingOutput) return;
    setChoosingOutput(true);
    setOutputError('');
    try {
      const selected = useDefault ? undefined : await devices?.selectAudioOutput?.();
      await mesh.current?.setOutputDevice(selected?.deviceId ?? '');
      outputId.current = selected?.deviceId ?? '';
      setOutput(selected);
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'NotAllowedError')) setOutputError('Could not switch the voice output.');
    } finally { setChoosingOutput(false); }
  }
  async function changeMic() {
    if (!mesh.current || busy) return;
    setBusy(true);
    setFailure('');
    try { await mesh.current.toggleMic(); }
    catch (error) { setFailure(errorText(error)); }
    finally { setBusy(false); }
  }
  async function matchAction(action: 'queue' | 'accept' | 'cancel') {
    if (!socket?.connected || junctionBusy && action !== 'cancel') return;
    setMatchFailure('');
    try {
      if (action === 'queue') {
        setLeftVoice(false);
        outcome(await socket.timeout(8000).emitWithAck(directCall ? 'call:offer' : 'match:queue', { roomId, directConsent: consent }));
      }
      if (action === 'accept' && match.status === 'offered') {
        setMatchAccepted(true);
        outcome(await socket.timeout(8000).emitWithAck('match:accept', { id: match.id, ...(directCall ? { directConsent: consent } : {}) }));
      }
      if (action === 'cancel') outcome(await socket.timeout(8000).emitWithAck('match:cancel', {}));
    } catch (error) {
      setMatchAccepted(false);
      setMatchFailure(errorText(error));
    }
  }
  const status = leftVoice ? 'Voice off' : reconnecting && !state ? 'Reconnecting voice' : !socket ? 'Waiting for chat connection' : settings?.mode === 'disabled' ? 'Voice unavailable'
    : state?.connection ?? (wanted && (voiceAllowed || !settings && !failure) ? 'Connecting' : 'Voice off');
  const reachedVoice = status === 'Connected' || status === 'Partially connected' || status === 'Listening';
  const hasFailedPeer = state?.people.some(person => person.connection === 'failed');
  const hasRelay = settings?.iceServers.some(server => server.urls.some(url => /^turns?:/i.test(url)));
  function retryVoice() {
    setFailure('');
    if (!mesh.current?.retryFailedPeers()) rejoin();
  }
  const voiceCount = state ? state.people.length + 1 : 0;
  const localVoiceIds = new Set(state ? [guest.guestId, ...state.people.map(person => person.guestId)] : []);
  const sharedVoiceIds = new Set(voiceGuestIds);
  const otherVoice = participants?.filter(person => sharedVoiceIds.has(person.guestId) && !localVoiceIds.has(person.guestId)) ?? [];
  const listeners = participants?.filter(person => !localVoiceIds.has(person.guestId) && !sharedVoiceIds.has(person.guestId)) ?? [];
  const stageCount = voiceCount + otherVoice.length;
  const voiceStatus = <span className="voice-connection" role="status"><i className={reachedVoice ? 'live-dot' : 'idle-dot'} aria-hidden="true"/>{status}</span>;
  const matchButton = <Button disabled={!socket || junctionBusy} onClick={event => {
    const menu = event.currentTarget.closest('details');
    if (menu) { menu.open = false; menu.querySelector('summary')?.focus(); }
    void matchAction('queue');
  }}>{directCall ? 'Start voice call' : 'Find a private voice match'}</Button>;

  function leaveVoice() {
    releaseParkedMicrophone();
    mesh.current?.close();
    setState(null);
    setLeftVoice(true);
    setReconnecting(false);
    setWanted(false);
    setFailure('');
    if (match.status !== 'idle') void matchAction('cancel');
  }

  const playbackOn = speaker && volume > 0 && state?.playback !== false;
  const toolbar = (!directCall || !!matchId) && <div className="voice-controls glass-toolbar" aria-label="Voice controls">
    <Button disabled={!state || busy} onClick={() => void changeMic()} aria-label={state?.microphone ? 'Mute microphone' : 'Unmute microphone'}
      title={state?.microphone ? 'Mute microphone' : 'Unmute microphone'} data-active={!!state?.microphone}>
      {state?.microphone ? <Mic size={19}/> : <MicOff size={19}/>}<span>Mic</span>
    </Button>
    <Button disabled={!state} onClick={() => changePlayback(!speaker, volume)} aria-label={speaker ? 'Mute speaker' : 'Unmute speaker'}
      title={speaker ? 'Mute speaker' : 'Unmute speaker'} data-active={!speaker}>
      {speaker ? <Volume2 size={19}/> : <VolumeX size={19}/>}<span>Speaker</span>
    </Button>
    {screenSupported && (state?.capture.pending ?
      <Button onClick={() => mesh.current?.stopScreen()} aria-label="Cancel screen request" title="Cancel screen request"><MonitorUp size={18}/><span>Cancel share</span></Button> :
      state?.screen?.local ?
        toolbarTarget && <Button className="screen-sharing-active" onClick={() => mesh.current?.stopScreen()} aria-label="Stop sharing screen"
          title="Stop sharing screen"><MonitorUp size={18}/><span>Stop sharing</span></Button> :
        <Button disabled={!state || !!state.screen || state.connection === 'Connection failed'} onClick={() => {
          setScreenError('');
          void mesh.current?.startScreen(screenQuality, shareAudio).catch(error => setScreenError(errorText(error)));
        }} aria-label="Share Screen" title="Share Screen"><MonitorUp size={18}/><span>Share Screen</span></Button>)}
    {state && <ReactionPicker send={reactions.send} sending={reactions.sending}/>}
    {!leftVoice && (wanted || matchId) && (voiceAllowed || reconnecting) ? <Button className="danger" aria-label="Leave voice" title="Leave voice" onClick={leaveVoice}><PhoneOff size={18}/><span>Leave voice</span></Button> : !directCall && voiceAllowed &&
      <Button className="primary" disabled={leftVoice && !!matchId} onClick={rejoin}>Rejoin Voice</Button>}
  </div>;
  return <>
    {minimized && (state || reconnecting) && roomName && createPortal(
      <section className="voice-mini glass-popover" aria-label="Active Junction voice"
        data-above-dock={miniAboveDock}>
        <Link className="voice-mini-room" to={'/junction/' + roomId} aria-label={'Reopen ' + roomName}>
          <span className="voice-mini-icon"><Headphones size={19} aria-hidden="true"/></span>
          <span className="voice-mini-details"><strong>{roomName}</strong>
            <small role="status">{state?.screen?.local ? status + ' · Sharing screen' : reachedVoice ? status + ' · In voice' : status}</small>
          </span>
        </Link>
        <Button type="button" disabled={busy || !state} aria-label={state?.microphone ? 'Mute microphone' : 'Unmute microphone'}
          title={state?.microphone ? 'Mute microphone' : 'Unmute microphone'} onClick={() => void changeMic()}>
          {state?.microphone ? <Mic size={19}/> : <MicOff size={19}/>}
        </Button>
        <Button type="button" aria-label={playbackOn ? 'Mute speaker' : 'Enable speaker audio'}
          title={playbackOn ? 'Mute speaker' : 'Enable speaker audio'}
          onClick={() => changePlayback(!playbackOn, volume || 1)}>
          {playbackOn ? <Volume2 size={19}/> : <VolumeX size={19}/>}
        </Button>
        <Button type="button" className="voice-mini-leave" aria-label="Leave voice" title="Leave voice" onClick={leaveVoice}>
          <PhoneOff size={19}/>
        </Button>
        {failure && <small className="voice-mini-error" role="alert">{failure}</small>}
      </section>, document.body)}
    {statusTarget && createPortal(<>
      {stageCount > 0 && <span><Headphones size={14} aria-hidden="true"/> {stageCount} in voice</span>}{voiceStatus}
    </>, statusTarget)}
    {matchTarget && !!voiceAllowed && match.status === 'idle' && createPortal(matchButton, matchTarget)}
    {state?.screen && <ScreenStage key={state.screen.id} screen={state.screen} rate={state.metrics.screenKbps}
      stop={() => mesh.current?.stopScreen()}/>}
    <section className="voice-panel">
      <div className="panel-heading"><h2><Headphones size={18}/> {directCall ? 'Voice call' : matchId ? 'Private match' : 'Voice lounge'}</h2>
        <div className="voice-panel-actions">
          {statusTarget === undefined && voiceStatus}
          {state && <Disclosure className="voice-settings" label="Voice settings" icon={<Settings2 size={18}/> }>
            <h3>Voice settings</h3>
            <label className="voice-volume">Playback volume
              <input type="range" min="0" max="1" step="0.05" value={volume} onChange={event => changePlayback(speaker, event.target.valueAsNumber)}/>
            </label>
            <label className="voice-quality">Voice quality<select value={dataSaver ? 'saver' : 'standard'} onChange={event => {
              const saver = event.target.value === 'saver';
              quality.current = saver;
              setDataSaver(saver);
              try { localStorage.setItem('junction-voice-quality', event.target.value); } catch { /* Keep the current choice. */ }
              if (settings) mesh.current?.setBitrate(saver ? Math.min(16000, settings.bitrate) : settings.bitrate);
            }}><option value="standard">Standard</option><option value="saver">Data Saver</option></select></label>
            {canChooseOutput && <div className="voice-output">
              <span>Voice output</span><small>{output?.label || 'System default'}</small>
              <Button type="button" disabled={choosingOutput} onClick={() => void changeOutput()}>Choose device</Button>
              {output && <Button type="button" disabled={choosingOutput} onClick={() => void changeOutput(true)}>Use system default</Button>}
              {outputError && <small role="alert">{outputError}</small>}
            </div>}
            {screenSupported && <fieldset className="screen-options">
              <legend>Screen sharing options</legend>
              <label><input type="checkbox" checked={shareAudio} onChange={event => setShareAudio(event.target.checked)}/> Share Audio</label>
              <label>Quality <select value={screenQuality} onChange={event => setScreenQuality(event.target.value as ScreenQuality)}>
                <option value="standard">Standard</option><option value="low">Low bandwidth</option>
              </select></label>
            </fieldset>}
          </Disclosure>}
        </div>
      </div>
      {settings?.mode === 'all' && !consent && <div className="voice-privacy">
        <p>Direct voice can reveal your public IP address to people in your voice space or private match. You can continue with text chat.</p>
        <Button className="primary" onClick={acceptPrivacy}>Accept and enable voice</Button>
      </div>}
      {settings?.mode === 'disabled' && <Notice text="Voice is unavailable on this deployment. Chat is available."/>}
      {leftVoice && !directCall && <p className="voice-off-message">You’re still in this Junction. Text chat is available.</p>}
      {failure && <Notice text={failure} retry={socket && settings?.mode !== 'disabled' ? retryVoice : undefined}/>}
      {hasFailedPeer && !failure && <Notice
        text={hasRelay ? 'Voice could not reach one or more people. Retry the connection.'
          : 'Direct voice could not reach one or more people. Some networks require a TURN relay.'}
        retry={socket ? retryVoice : undefined}/>}
      {screenError && <Notice text={screenError}/>}
      {reactions.error && <Notice text={reactions.error}/>}
      {state?.capture.video && state.capture.requestedAudio && !state.capture.audio &&
        <small className="screen-audio-state">The selected source did not provide display audio.</small>}
      {state && !state.playback && <Button className="primary" onClick={() => void mesh.current?.enableAudio()}>Enable Audio</Button>}
      {(state || otherVoice.length > 0 || listeners.length > 0) && <div className={'voice-participants' + (participants ? ' room-roster' : '')}>
        {stageCount > 0 && <section aria-label="In voice">
          {participants && <h3>In voice ({stageCount})</h3>}
          <div className="voice-people" data-count={stageCount}>
          {state && <div className={state.speaking ? 'person-tile person-speaking' : 'person-tile'}><Avatar avatar={guest.avatar} photo={guest.photo}/>
            <ReactionGlyph reaction={reactions.active[state.ownPeerId]}/>
            <span className="voice-person-name">{guest.nickname} <small>(you)</small></span>
            <div className="voice-badges">{state.microphone ? <Mic size={15} aria-label="Microphone on"/> : <MicOff size={15} aria-label="Microphone off"/>}
              {participants && <span aria-hidden="true">{state.microphone ? 'Mic on' : 'Muted'}</span>}
              <VoiceSignal quality={state.quality} reconnecting={status === 'Reconnecting'}/>
              {state.hand && <Hand size={15} aria-label="Hand raised"/>}{state.speaking && <span className="sr-only">Speaking</span>}</div>
          </div>}
          {state?.people.map(person => <div key={person.peerId} className={person.speaking ? 'person-tile person-speaking' : 'person-tile'}>
            <ReactionGlyph reaction={reactions.active[person.peerId]}/>
            <button className="participant-profile" onClick={() => openProfile(person)}><Avatar avatar={person.avatar} photo={person.photo}/>{person.nickname}</button>
            <span className={person.connection === 'connected' ? 'sr-only' : 'voice-peer-status'}>{person.connection === 'closed' ? 'Connection failed' : person.connection}</span>
            <div className="voice-badges">{person.microphone && person.connection === 'connected'
              ? <Mic size={15} aria-label="Microphone on"/> : <MicOff size={15} aria-label="Microphone off"/>}
            {participants && person.connection === 'connected' && <span aria-hidden="true">{person.microphone ? 'Mic on' : 'Muted'}</span>}
            <VoiceSignal quality={person.quality} reconnecting={person.connection === 'disconnected'}/>
            {person.hand && <Hand size={15} aria-label="Hand raised"/>}{person.speaking && <span className="sr-only">Speaking</span>}</div>
          </div>)}
          {otherVoice.map(person => <div key={person.guestId} className="person-tile roster-status-tile">
            <RosterProfile person={person} own={guest.guestId} open={openProfile}/>
            <span className="voice-badges"><Headphones size={13} aria-hidden="true"/> Other voice space <VoiceSignal/></span>
          </div>)}
          </div>
        </section>}
        {listeners.length > 0 && <section aria-label="Listening">
          <h3>Listening ({listeners.length})</h3>
          <div className="voice-people listening-people">{listeners.map(person => <div key={person.guestId} className="person-tile roster-status-tile">
            <RosterProfile person={person} own={guest.guestId} open={openProfile}/>
            <span className="voice-badges"><Headphones size={13} aria-hidden="true"/> In room <VoiceSignal/></span>
          </div>)}</div>
        </section>}
        {!directCall && state && stageCount === 1 && <div className="voice-alone"><p>You're the only one in voice.</p>{aloneAction}</div>}
      </div>}
      {!!voiceAllowed && (match.status !== 'idle' || directCall) && <div className="match-controls" aria-label="Private matching">
        {match.status === 'idle' && matchButton}
        {match.status === 'waiting' && <span role="status">Looking for a match</span>}
        {match.status === 'offered' && <>
          <span role="status">{matchAccepted || match.accepted ? 'Waiting for ' + match.guest.nickname : (directCall ? 'Incoming call from ' : 'Match with ') + match.guest.nickname}</span>
          <Button disabled={junctionBusy || matchAccepted || match.accepted} onClick={() => void matchAction('accept')}>{directCall ? 'Accept call' : 'Accept match'}</Button>
        </>}
        {match.status !== 'idle' && <Button onClick={() => void matchAction('cancel')}>{directCall ? matchId ? 'End call' : 'Decline or cancel call' : matchId ? 'End match' : 'Cancel match'}</Button>}
      </div>}
      {junctionBusy && <p className="voice-off-message">Leave Junction voice before starting or accepting a direct call.</p>}
      {matchFailure && <Notice text={matchFailure}/>}
    </section>
    {toolbarTarget === undefined ? toolbar : toolbarTarget && createPortal(toolbar, toolbarTarget)}
  </>;
}

function VoiceSignal({ quality, reconnecting }: { quality?: VoiceQuality; reconnecting?: boolean }) {
  const status = reconnecting ? 'Reconnecting' : quality === 3 ? 'Good' : quality === 2 ? 'Fair' : quality === 1 ? 'Weak' : 'Unavailable';
  const label = 'Voice connection quality: ' + status;
  return <span className="voice-signal" role="img" title={label} aria-label={label} data-quality={quality ?? 0}>
    {[1, 2, 3].map(bar => <span key={bar} aria-hidden="true" data-filled={bar <= (quality ?? 0)}/>)}
  </span>;
}

function RosterProfile({ person, own, open }: { person: Guest; own: string; open: (person: Guest) => void }) {
  const avatar = <Avatar avatar={person.avatar} photo={person.photo}/>;
  return person.guestId === own ? <div className="participant-profile">{avatar}<span>{person.nickname} <small>(you)</small></span></div>
    : <button type="button" className="participant-profile" onClick={() => open(person)}>{avatar}{person.nickname}</button>;
}
