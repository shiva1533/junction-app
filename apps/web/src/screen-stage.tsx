import { useEffect, useRef, useState } from 'react';
import { Maximize, MonitorUp, Volume2, VolumeX } from 'lucide-react';
import { Avatar, Button, Notice } from './ui';
import type { ScreenView } from './webrtc';

export function ScreenStage({ screen, rate, stop }: { screen: ScreenView; rate: number | null; stop: () => void }) {
  const stage = useRef<HTMLElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [sound, setSound] = useState(false);
  const [theater, setTheater] = useState(false);
  const [chatVisible, setChatVisible] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    const player = video.current;
    if (!player || !screen.video) return;
    setPlaying(false);
    player.srcObject = new MediaStream([screen.video]);
    return () => { player.srcObject = null; };
  }, [screen.video]);
  useEffect(() => {
    const player = audio.current;
    if (!player || !screen.audio) return;
    player.srcObject = new MediaStream([screen.audio]);
    return () => { player.pause(); player.srcObject = null; setSound(false); };
  }, [screen.audio]);

  async function toggleSound() {
    const player = audio.current;
    if (!player || !screen.audio) return;
    setError('');
    if (sound) { player.pause(); setSound(false); return; }
    try { await player.play(); setSound(true); }
    catch { setError('Display audio could not play. Try enabling it again.'); }
  }
  return <section ref={stage} className={'screen-stage glass-panel' + (theater ? ' screen-theater' : '')}
    data-chat={chatVisible ? 'shown' : 'hidden'} aria-label="Shared screen">
    <div className="screen-heading">
      <Avatar avatar={screen.sharer.avatar} photo={screen.sharer.photo}/>
      <span className="screen-sharer">{screen.local ? 'Your screen' : screen.sharer.nickname + ' is sharing'}</span>
      <span className="screen-live"><i className="live-dot"/> Live screen</span>
      {rate !== null && <span className="screen-rate" title="Measured screen media bitrate across current peers">{rate} kbps</span>}
      {!screen.local && screen.audioActive && <Button disabled={!screen.audio} onClick={() => void toggleSound()}
        aria-label={sound ? 'Mute shared audio' : 'Play shared audio'}>{sound ? <Volume2 size={16}/> : <VolumeX size={16}/>}</Button>}
      <Button onClick={() => setTheater(value => !value)} aria-pressed={theater}>Theater</Button>
      <Button className="screen-chat-toggle" aria-expanded={chatVisible} onClick={() => setChatVisible(value => !value)}>
        {chatVisible ? 'Hide chat' : 'Show chat'}</Button>
      <Button aria-label="Fullscreen shared screen" onClick={() => {
        const element = stage.current;
        if (document.fullscreenElement) { void document.exitFullscreen().catch(() => setTheater(true)); return; }
        if (element?.requestFullscreen) void element.requestFullscreen().catch(() => setTheater(true));
        else setTheater(true);
      }}><Maximize size={16}/></Button>
      {screen.local && <Button className="danger screen-stop" onClick={stop}>Stop Sharing</Button>}
    </div>
    <div className="screen-picture">
      <video ref={video} autoPlay playsInline muted onPlaying={() => setPlaying(true)} aria-label="Screen share video"/>
      {(!screen.video || !playing) && <div className="screen-wait" role="status"><MonitorUp size={22}/> Waiting for the display video</div>}
      <audio ref={audio} hidden/>
    </div>
    {screen.local && <small className="screen-audio-state">{screen.audioActive ? 'Display audio is sharing' : 'Display audio is off'}</small>}
    {error && <Notice text={error}/>}
  </section>;
}
