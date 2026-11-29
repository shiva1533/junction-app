import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Link, Route, Routes, useMatch } from 'react-router';
import { Discovery } from './discovery';
import { MobileNavigation } from './mobile-navigation';
import { errorText, refresh } from './api';
import { AccountPreferences, closeSettings, useSettingsOpen } from './account-preferences';
import './styles.css';
import './theme.css';
import './account-settings.css';
import './discovery.css';
import './room-ui.css';
import './glass.css';
import './mobile-ux.css';

const query = new QueryClient();
const AccountPage = lazy(() => import('./account'));
const RoomSessionHost = lazy(() => import('./room').then(module => ({ default: module.RoomSessionHost })));
const MessagesPage = lazy(() => import('./messages'));
const Settings = lazy(() => import('./account-settings'));
function App() {
  const roomRoute = useMatch('/junction/:slug');
  const visitedRoom = useRef(false);
  if (roomRoute) visitedRoom.current = true;
  const settingsOpen = useSettingsOpen();
  const [recovering, setRecovering] = useState(true);
  const [recoveryError, setRecoveryError] = useState('');
  function retry() {
    setRecovering(true);
    setRecoveryError('');
    void refresh().catch(failure => setRecoveryError(errorText(failure))).finally(() => setRecovering(false));
  }
  useEffect(retry, []);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const update = () => {
      if (viewport.scale === 1) document.documentElement.style.setProperty('--app-viewport-height', viewport.height + 'px');
    };
    update();
    viewport.addEventListener('resize', update);
    return () => viewport.removeEventListener('resize', update);
  }, []);
  const recovery = { recovering, recoveryError, retry };
  return <><AccountPreferences recovering={recovering}/><Suspense fallback={<p className="empty" role="status">Loading Junction</p>}><Routes>
    <Route path="/" element={<Discovery {...recovery}/>}/>
    <Route path="/junction/:slug" element={null}/>
    <Route path="/messages/:id?" element={<MessagesPage {...recovery}/>}/>
    <Route path="/account" element={recovering ? <p className="empty" role="status">Recovering session</p>
      : recoveryError ? <main className="discovery"><p role="alert">{recoveryError}</p><button className="button" onClick={retry}>Retry</button></main>
        : <AccountPage/>}/>
    <Route path="*" element={<main className="discovery"><h1>Page unavailable</h1><Link to="/">Back to Junctions</Link></main>}/>
  </Routes></Suspense>{visitedRoom.current && <Suspense fallback={<p className="empty" role="status">Loading Junction</p>}>
    <RoomSessionHost {...recovery}/>
  </Suspense>}<MobileNavigation/>{settingsOpen && <Suspense fallback={<p role="status" className="toast">Loading account settings</p>}>
    <Settings close={closeSettings} initialSection={settingsOpen}/>
  </Suspense>}</>;
}
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={query}><BrowserRouter><App/></BrowserRouter></QueryClientProvider>);
