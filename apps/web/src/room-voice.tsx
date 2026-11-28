import { useEffect, useRef, useState } from 'react';
import { Hand, Headphones, Mic, MicOff, PhoneOff, Volume2, VolumeX } from 'lucide-react';
import type { Guest, IceSettings, MatchState, VoiceSnapshot } from '@junction/shared';
import { authorized, errorText } from './api';
import { outcome, type ChatSocket } from './chat';
import { Avatar, Button, Notice } from './ui';
import { VoiceMesh, type MeshState } from './webrtc';

export default function RoomVoice({ roomId, socket, guest, openProfile }: {
  roomId: string; socket: ChatSocket | null; guest: Guest; openProfile: (guest: Guest) => void;
}) {
  const [settings, setSettings] = useState<IceSettings>();
  const [consent, setConsent] = useState(() => {
    try { return sessionStorage.getItem('junction-direct-voice-v1') === 'accepted'; } catch { return false; }
  });
  const [wanted, setWanted] = useState(true);
  const [speaker, setSpeaker] = useState(true);
  const [volume, setVolume] = useState(1);
  const [revision, retry] = useState(0);
  const [state, setState] = useState<MeshState | null>(null);
  const [match, setMatch] = useState<MatchState>({ status: 'idle' });
  const [matchAccepted, setMatchAccepted] = useState(false);
  const [failure, setFailure] = useState('');
  const [matchFailure, setMatchFailure] = useState('');
  const [busy, setBusy] = useState(false);
  const mesh = useRef<VoiceMesh | null>(null);
  const playback = useRef({ speaker, volume });
  const matchId = match.status === 'active' ? match.id : undefined;
  const voiceAllowed = settings?.mode === 'relay' || settings?.mode === 'all' && consent;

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
    if (!socket || !settings || (!wanted && !matchId) || !voiceAllowed) return;
    if (typeof RTCPeerConnection === 'undefined') {
      setFailure('This browser does not support WebRTC voice.');
      return;
    }
    let cancelled = false;
    let peerId: string | undefined;
    let engine: VoiceMesh | undefined;
    setFailure('');
    const cleanup = (id: string) => {
      if (socket.connected) void socket.timeout(8000).emitWithAck('webrtc:leave', { peerId: id }).catch(() => {});
    };
    const revoked = (event: { peerId: string; message: string }) => {
      if (event.peerId !== peerId) return;
      peerId = undefined;
      engine?.close();
      mesh.current = null;
      setState(null);
      if (!matchId) setWanted(false);
      setFailure(event.message);
    };
    const sync = (value: VoiceSnapshot) => engine?.reconcile(value);
    const signal = (event: Parameters<VoiceMesh['receive']>[0]) => engine?.receive(event);
    const disconnect = () => engine?.close();
    socket.on('webrtc:peers', sync);
    socket.on('webrtc:signal', signal);
    socket.on('webrtc:revoked', revoked);
    socket.on('disconnect', disconnect);
    void (async () => {
      try {
        const reservation = outcome<VoiceSnapshot>(await socket.timeout(8000).emitWithAck('webrtc:join', { roomId, directConsent: consent, matchId }));
        if (cancelled) { cleanup(reservation.ownPeerId); return; }
        const id = reservation.ownPeerId;
        peerId = id;
        engine = new VoiceMesh(socket, id, settings, setState, setFailure, reservation.space);
        mesh.current = engine;
        engine.setPlayback(playback.current.speaker, playback.current.volume);
        const ready = outcome<VoiceSnapshot>(await socket.timeout(8000).emitWithAck('webrtc:ready', { peerId: id }));
        if (!cancelled && peerId === id) {
          // The readiness broadcast may have already established peer connections.
          engine.ensureInitialSnapshot(ready);
        }
      } catch (error) {
        if (!cancelled) {
          engine?.close();
          mesh.current = null;
          if (peerId) cleanup(peerId);
          peerId = undefined;
          setState(null);
          if (!matchId) setWanted(false);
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
  }, [socket, settings, roomId, wanted, voiceAllowed, consent, matchId]);

  function acceptPrivacy() {
    try { sessionStorage.setItem('junction-direct-voice-v1', 'accepted'); } catch { /* Keep consent for this visit. */ }
    setConsent(true);
    setWanted(true);
  }
  function changePlayback(on: boolean, level: number) {
    setSpeaker(on);
    setVolume(level);
    playback.current = { speaker: on, volume: level };
    mesh.current?.setPlayback(on, level);
    if (on && !speaker) void mesh.current?.enableAudio();
  }
  function rejoin() {
    setFailure('');
    setSettings(undefined);
    if (!matchId) setWanted(true);
    retry(value => value + 1);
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
    if (!socket?.connected) return;
    setMatchFailure('');
    try {
      if (action === 'queue') outcome(await socket.timeout(8000).emitWithAck('match:queue', { roomId, directConsent: consent }));
      if (action === 'accept' && match.status === 'offered') {
        setMatchAccepted(true);
        outcome(await socket.timeout(8000).emitWithAck('match:accept', { id: match.id }));
      }
      if (action === 'cancel') outcome(await socket.timeout(8000).emitWithAck('match:cancel', {}));
    } catch (error) {
      setMatchAccepted(false);
      setMatchFailure(errorText(error));
    }
  }
  const status = !socket ? 'Waiting for chat connection' : settings?.mode === 'disabled' ? 'Voice unavailable'
    : state?.connection ?? (wanted && voiceAllowed ? 'Connecting' : 'Voice off');

  return <>
    <section className="voice-panel">
      <div className="panel-heading"><h2><Headphones size={18}/> {matchId ? 'Private match' : 'Voice lounge'}</h2><span role="status">{status}</span></div>
      {settings?.mode === 'all' && !consent && <div className="voice-privacy">
        <p>Direct voice can reveal your public IP address to people in your voice space or private match. You can continue with text chat.</p>
        <Button className="primary" onClick={acceptPrivacy}>Accept and enable voice</Button>
      </div>}
      {settings?.mode === 'disabled' && <Notice text="Voice is unavailable on this deployment. Chat is available."/>}
      {failure && <Notice text={failure}/>}
      {state && !state.playback && <Button className="primary" onClick={() => void mesh.current?.enableAudio()}>Enable Audio</Button>}
      {state && <><label className="voice-volume">Playback volume
        <input type="range" min="0" max="1" step="0.05" value={volume} onChange={event => changePlayback(speaker, event.target.valueAsNumber)}/>
      </label>
        <p className="voice-volume">{matchId ? 'Private voice' : 'Voice space ' + state.space} · {state.people.length + 1} members
          {state.metrics.rttMs !== null && ' · ' + Math.round(state.metrics.rttMs) + ' ms RTT'}</p>
        <div className="voice-people">
          <div className={state.speaking ? 'person-tile person-speaking' : 'person-tile'}><Avatar avatar={guest.avatar}/><span>{guest.nickname} (you)</span>
            <div className="voice-badges">{state.microphone ? <Mic size={15} aria-label="Microphone on"/> : <MicOff size={15} aria-label="Microphone off"/>}
              {state.hand && <Hand size={15} aria-label="Hand raised"/>}</div>
          </div>
          {state.people.map(person => <div key={person.peerId} className={person.speaking ? 'person-tile person-speaking' : 'person-tile'}>
            <button className="participant-profile" onClick={() => openProfile(person)}><Avatar avatar={person.avatar}/>{person.nickname}</button>
            <span>{person.connection === 'closed' ? 'Connection failed' : person.connection}</span>
            <div className="voice-badges">{person.microphone && person.connection === 'connected'
              ? <Mic size={15} aria-label="Microphone on"/> : <MicOff size={15} aria-label="Microphone off"/>}
            {person.hand && <Hand size={15} aria-label="Hand raised"/>}</div>
          </div>)}
        </div>
      </>}
      {!!voiceAllowed && <div className="match-controls" aria-label="Private matching">
        {match.status === 'idle' && <Button disabled={!socket} onClick={() => void matchAction('queue')}>Find a private voice match</Button>}
        {match.status === 'waiting' && <span role="status">Looking for a match</span>}
        {match.status === 'offered' && <>
          <span role="status">{matchAccepted ? 'Waiting for ' + match.guest.nickname : 'Match with ' + match.guest.nickname}</span>
          <Button disabled={matchAccepted} onClick={() => void matchAction('accept')}>Accept match</Button>
        </>}
        {match.status !== 'idle' && <Button onClick={() => void matchAction('cancel')}>{matchId ? 'End match' : 'Cancel match'}</Button>}
      </div>}
      {matchFailure && <Notice text={matchFailure}/>}
    </section>
    <div className="voice-controls" aria-label="Voice controls">
      <Button disabled={!state || busy} onClick={() => void changeMic()} aria-label={state?.microphone ? 'Mute microphone' : 'Unmute microphone'}>
        {state?.microphone ? <Mic size={19}/> : <MicOff size={19}/>}<span>{state?.microphone ? 'Mute mic' : 'Unmute mic'}</span>
      </Button>
      <Button disabled={!state} onClick={() => changePlayback(!speaker, volume)} aria-label={speaker ? 'Mute speaker' : 'Unmute speaker'}>
        {speaker ? <Volume2 size={19}/> : <VolumeX size={19}/>}<span>{speaker ? 'Mute sound' : 'Unmute sound'}</span>
      </Button>
      <Button disabled={!state} aria-pressed={!!state?.hand} aria-label={state?.hand ? 'Lower hand' : 'Raise hand'}
        onClick={() => void mesh.current?.setHand().catch(error => setFailure(errorText(error)))}>
        <Hand size={18}/><span>{state?.hand ? 'Lower hand' : 'Raise hand'}</span>
      </Button>
      {(wanted || matchId) && !!voiceAllowed ? <Button className="danger" onClick={() => {
        if (matchId) void matchAction('cancel');
        else setWanted(false);
      }}><PhoneOff size={18}/><span>Leave voice</span></Button> : voiceAllowed &&
        <Button className="primary" onClick={rejoin}>Rejoin Voice</Button>}
      {!!failure && socket && settings?.mode !== 'disabled' && <Button onClick={rejoin}>Retry Voice</Button>}
    </div>
  </>;
}
