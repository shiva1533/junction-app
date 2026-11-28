// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { SocialPerson } from '@junction/shared';
import { identity } from '../apps/web/src/api';
import { GuestSocialDialog } from '../apps/web/src/social';

HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };

afterEach(() => {
  cleanup();
  identity.setState({ session: null });
  vi.unstubAllGlobals();
});

it('shows the outgoing status after sending a friend request and uses the returned action ID', async () => {
  const person: SocialPerson = {
    guestId: 'second', nickname: 'Second Guest', avatar: 'moon', bio: 'Enjoys word games', language: 'Telugu',
    favoriteRooms: ['hyderabad'], blocked: false, friendship: null,
  };
  identity.setState({ session: {
    guest: { guestId: 'first', nickname: 'First Guest', avatar: 'planet' }, accessToken: 'fixture',
    expiresAt: Date.now() + 60_000,
  } });
  let current = person;
  const fetch = vi.fn(async (url: string, options: RequestInit) => {
    if (options.method === 'POST') current = { ...person, friendship: { id: 'request-id', status: 'pending', incoming: false } };
    if (options.method === 'DELETE') current = person;
    return Response.json(current);
  });
  vi.stubGlobal('fetch', fetch);
  const cache = new QueryClient();
  render(<QueryClientProvider client={cache}><GuestSocialDialog guest={person} close={() => {}}/></QueryClientProvider>);
  expect(await screen.findByText('Enjoys word games')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Add friend' }));
  expect(await screen.findByText('Request sent')).toBeTruthy();
  expect(fetch).toHaveBeenCalledWith('/api/v1/friends/requests',
    expect.objectContaining({ method: 'POST', body: JSON.stringify({ recipientId: 'second' }) }));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel request' }));
  expect(await screen.findByRole('button', { name: 'Add friend' })).toBeTruthy();
  expect(fetch).toHaveBeenCalledWith('/api/v1/friends/requests/request-id', expect.objectContaining({ method: 'DELETE' }));
  cache.clear();
});
