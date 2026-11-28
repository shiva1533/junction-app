import { describe, expect, it } from 'vitest';
import { nickname, sendInput } from '@junction/shared';
import { guestId, unexpired } from '../apps/api/src/auth.js';

describe('guest and message contracts', () => {
  it('generates unique random UUIDs', () => {
    const ids = Array.from({ length: 100 }, guestId);
    expect(new Set(ids).size).toBe(100);
    expect(ids.every(id => /^[0-9a-f-]{36}$/.test(id))).toBe(true);
  });
  it('accepts normalized nicknames and rejects markup and length violations', () => {
    expect(nickname.parse('  Guest 12  ')).toBe('Guest 12');
    for (const invalid of ['a', 'a'.repeat(25), '<b>hello</b>']) expect(nickname.safeParse(invalid).success).toBe(false);
  });
  it('distinguishes expired and live timestamps', () => {
    expect(unexpired(new Date(Date.now() - 1000))).toBe(false);
    expect(unexpired(new Date(Date.now() + 1000))).toBe(true);
  });
  it('validates and normalizes message content', () => {
    const draft = { roomId: 'hyderabad', clientMessageId: crypto.randomUUID() };
    expect(sendInput.parse({ ...draft, content: ' hello ' }).content).toBe('hello');
    expect(sendInput.safeParse({ ...draft, content: ' ' }).success).toBe(false);
    expect(sendInput.safeParse({ ...draft, content: 'a'.repeat(1001) }).success).toBe(false);
  });
});
