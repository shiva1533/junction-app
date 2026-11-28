import { afterEach, expect, it, vi } from 'vitest';
import { identity, refresh, request } from '../apps/web/src/api';

afterEach(() => {
  identity.setState({ session: null });
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('lets a first-time visitor proceed when the API starts after the web server', async () => {
  vi.useFakeTimers();
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response('Proxy unavailable', { status: 500 }))
    .mockResolvedValueOnce(Response.json({ error: { code: 'SESSION_REQUIRED' } }, { status: 401 }));
  vi.stubGlobal('fetch', fetch);

  const recovering = refresh();
  await vi.runAllTimersAsync();

  await expect(recovering).resolves.toBeNull();
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('reports a proxy outage as an unavailable API', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 502 })));
  await expect(request('/junctions')).rejects.toMatchObject({ status: 502, code: 'API_UNAVAILABLE' });
});
