import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Link, Route, Routes } from 'react-router';
import { Discovery } from './discovery';
import { RoomPage } from './room';
import { errorText, refresh } from './api';
import './styles.css';

const query = new QueryClient();
function App() {
  const [recovering, setRecovering] = useState(true);
  const [recoveryError, setRecoveryError] = useState('');
  function retry() {
    setRecovering(true);
    setRecoveryError('');
    void refresh().catch(failure => setRecoveryError(errorText(failure))).finally(() => setRecovering(false));
  }
  useEffect(retry, []);
  const recovery = { recovering, recoveryError, retry };
  return <Routes>
    <Route path="/" element={<Discovery {...recovery}/>}/>
    <Route path="/junction/:slug" element={<RoomPage {...recovery}/>}/>
    <Route path="*" element={<main className="discovery"><h1>Page unavailable</h1><Link to="/">Back to Junctions</Link></main>}/>
  </Routes>;
}
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={query}><BrowserRouter><App/></BrowserRouter></QueryClientProvider>);
