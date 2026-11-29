# Junction mobile navigation and voice-room interactions

## Repository audit

The implementation reuses React Router, TanStack Query, the existing discovery endpoint, Friends and My Rooms panels, the conversation thread and composer, account preferences, authenticated Socket.IO and the native WebRTC peer manager. The baseline typecheck, build and unit suite passed before the changes. The frontend keeps the same theme tokens and the backend keeps the existing single-process architecture.

## Implementation

| Milestone | Behavior |
| --- | --- |
| Mobile navigation | One app-level dock serves Discover, the Messages list, Friends and My Rooms. The unread count sums unread messages from conversation summaries. Friend requests use the existing pending total. On mobile, Friends and My Rooms use `/?section=friends` and `/?section=rooms`. Desktop keeps its sidebar and dialogs. Individual conversations and Junction rooms use their own controls. |
| Junction Explorer | The room header opens a drawer on desktop and a bottom sheet on mobile. Search, category, Active, Available and Recent use the same cached public directory as Discover. The current and full rooms are labeled. Password-protected public Junctions prompt for a password. A rejected admission leaves the source room running. Active media requires confirmation before switching. The destination subscribes after the source media and chat stop. |
| Quick reactions | A separate ten-emoji picker sits next to Raise Hand. Selecting an emoji closes the picker. Accepted reactions appear by the sender's avatar for 2.3 seconds. Reduced-motion settings turn off movement. The server derives scope from a ready, socket-owned peer, checks membership, and delivers to eligible peers in the same voice space. The default cooldown is one second per guest, with a maximum of five per ten seconds. |
| Floating message notifications | The foreground Junction room shows direct and private group alerts with avatar, sender and optional preview. Alerts group by conversation, expire after five seconds, and are capped at two. The account socket checks preferences and the active thread. Stable message IDs and bounded browser storage help deduplicate across tabs. Tapping an alert opens the existing conversation in an overlay and leaves the Junction session running. Existing synthesized notification audio is reused and rate limited. |
| Room exit | Leave Voice stops media and keeps Junction text chat connected. Rejoin Voice requires a new explicit action and starts muted. Leave Junction returns to Discover and preserves the signed-in session. Active microphone or screen capture requires confirmation for a full exit. When the leave API fails, the app stops local media, shows a cleanup notice and retries on the next authenticated request. The tab requires explicit entry when history points back to an exited room. |

## Event and API changes

- `room:quick-reaction` validates `{ peerId, emoji, eventId }` and delivers `{ id, peerId, emoji }`. It writes no reaction records to MongoDB. Message reactions retain their existing contract.
- `notification:message` adds authenticated conversation context, sender and creation time. The server checks blocking, mute, read progress and account preferences, and omits message text when previews are off.
- `PATCH /api/v1/conversations/:id/notifications` stores the current member's mute preference. `PATCH /api/v1/account/notifications` accepts `messagePreviews`. Existing accounts and receipts use default preferences when the new fields are absent.
- `POST /api/v1/junctions/:id/leave` serializes membership and presence changes with the existing room retention lock.

[Socket.IO contracts](socket-events.md) · [REST contracts](api.md) · [Voice lifecycle](webrtc-architecture.md) · [Notification settings](account-settings.md) · [Test setup](testing.md)

## Main files

| Area | Files |
| --- | --- |
| Navigation and Explorer | `apps/web/src/main.tsx`, `mobile-navigation.tsx`, `discovery.tsx`, `junction-explorer.tsx`, `social.tsx`, `custom-rooms.tsx`, `ui.tsx`, `mobile-ux.css` |
| Room and media | `apps/web/src/room.tsx`, `room-voice.tsx`, `room-exits.ts`, `webrtc.ts`, `voice-reactions.tsx`, `api.ts` |
| Inbox and preferences | `apps/web/src/messages.tsx`, `account-preferences.tsx`, `account-settings.tsx`, `room-message-alerts.tsx` |
| Backend contracts | `apps/api/src/app.ts`, `config.ts`, `conversations.ts`, `models.ts`, `realtime.ts`, `voice.ts`, `packages/shared/src/index.ts`, `.env.example` |
| Verification | `tests/e2e/product.spec.ts`, `tests/webrtc.spec.ts`, `tests/integration.spec.ts` |

## Verification

The browser fixture runs Chromium on Windows with Desktop Chrome and Pixel 7 emulation. Layout checks exercise 360, 390, 430, 768, 1024 and 1440 pixels and a narrow, reduced-height viewport for the composer.

With `TEST_PRODUCT_UI=1`, `TEST_SCREEN_NATIVE=1` and `TEST_CHROMIUM_EXECUTABLE` set to the installed Chrome executable, `npm run e2e -- product screen-native --timeout=35000` finished with 11 passing tests and one intentional skip for native desktop capture under mobile emulation.

| Requirement | Status | Evidence or remaining check |
| --- | --- | --- |
| TypeScript, API and web builds | PASS | `npm run typecheck` and `npm run build`. Vite reports an entry chunk above 500 kB. |
| Automated unit and presence suites | PASS | `npm test` ran 48 passing tests and skipped 8 MongoDB tests. `npm run test:presence` ran 2 passing tests. The voice allocator test covers scoped delivery, blocking, invalid peer ownership, cooldown and deduplication. |
| Persistent mobile tabs, counts, history and focused thread | PASS | Browser fixtures exercise active routes, API response shapes, back navigation and the focused conversation in Pixel 7 emulation. |
| Explorer, rejection recovery, successful switch and muted entry | PASS | Browser fixtures exercise existing membership responses, current/full states, private exclusion and source media continuity. |
| Raise Hand and ten quick reactions, placement and expiry | PASS | Browser picker and rendering checks plus server allocator coverage. |
| Alert scope, direct/group rendering, mute, grouping, deduplication and overlay | PASS | Browser fixtures exercise in-room alerts and opening a conversation with the original voice engine still mounted. |
| Leave Voice, text chat, muted rejoin and full exit | PASS | Browser fixtures exercise a voice-only exit, an active sharing confirmation, a failed exit cleanup with retry and explicit entry after revisiting the exited URL. |
| Native desktop Chromium tab capture | PASS | The native capture test returned a live display track. |
| MongoDB-backed authentication, chat, blocking and notification persistence | BLOCKED | With `TEST_MONGODB_URI=mongodb://127.0.0.1:27017/junction_mobile_verify`, `npx vitest run tests/integration.spec.ts tests/account-settings.spec.ts` encountered `EACCES` before MongoDB tests could run. |
| Live browser audio mesh and remote screen RTP | FAIL | With `TEST_WEBRTC_MESH=1` and `TEST_SCREEN_SHARE=1`, `npm run e2e -- voice-mesh --project desktop` ran both cases and timed out waiting for ICE to connect. |
| Physical mobile safe areas, keyboard, consent and cross-network media | BLOCKED | Needs physical devices on an HTTPS deployment with voice enabled and working ICE configuration. |

The changes are ready for code review and fixture-based UX review. Live-media beta verification still needs a successful browser-to-browser audio and display-sharing run and a MongoDB-backed integration run.
