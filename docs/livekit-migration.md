# Junction voice migration report

## Implementation

Native browser WebRTC replaces the LiveKit client room, audio renderer, event handlers, server token route and participant management. Socket.IO now reserves and authorizes voice memberships and routes SDP and ICE to individual peers. Browsers send audio over encrypted WebRTC connections. Four-person public spaces share each Junction's existing text chat. Accepted private matches use a two-person scope.

| Area | Main files |
| --- | --- |
| Shared protocol | `packages/shared/src/index.ts` |
| Voice admission, signaling and matching | `apps/api/src/voice.ts`, `realtime.ts`, `matching.ts`, `ice.ts` |
| ICE configuration, reports, restrictions and blocks | `apps/api/src/app.ts`, `config.ts`, `models.ts`, `moderation.ts`, `social.ts` |
| Browser audio and room integration | `apps/web/src/webrtc.ts`, `room-voice.tsx`, `room.tsx`, `chat.ts`, `discovery.tsx`, `social.tsx` |
| Dependencies and configuration | Workspace manifests, lockfile, local environment file, example environment file, AGENTS.md |
| Verification | `tests/webrtc.spec.ts`, `frontend.spec.tsx`, `integration.spec.ts`, `tests/e2e/room.spec.ts`, `voice-mesh.spec.ts` |

Removed `livekit-client`, `livekit-server-sdk` and their unused transitive dependencies. Removed `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` and references to `VITE_LIVEKIT_URL` from active configuration. The old REST token and leave endpoints were replaced by authorized ICE configuration and socket-owned voice membership. Phase 1 historical records and the original project archive remain historical.

## Verification

The production build and strict TypeScript checks passed. Vite still warns about the main bundle size. Vitest passed 26 tests and the standalone presence suite passed two. The three MongoDB-backed integration cases stopped during setup with `EACCES` on local MongoDB. The application API could not start against that database.

Chrome completed SDP and ICE candidate exchange in the isolated application mesh test in desktop and mobile-emulated contexts. In both runs, the first peer pair timed out during ICE checks. A separate native Chromium test without Junction code also stalled during ICE. The four-way media, bandwidth, reconnect and physical-device acceptance checks remain open. There is no measured audio bitrate to report. Unit tests verified relay-only credential configuration and fail-closed behavior with missing relay settings. A live TURN service was unavailable for verifying selected relay candidate pairs.

## Acceptance checklist

PASS applies to the verification described in the same row. BLOCKED indicates unavailable live verification. DEFERRED marks work outside the voice migration.

| # | Acceptance criterion | Status | Evidence |
| --- | --- | --- | --- |
| 1 | Production build without LiveKit | PASS | Build and dependency audit passed. |
| 2 | Existing guest authentication | BLOCKED | Startup tests passed. Session and MongoDB flows need the integration suite. |
| 3 | Public Junction discovery | BLOCKED | Card rendering passed. Live eight-room discovery requires MongoDB. |
| 4 | Chat across independent clients | BLOCKED | Full app and persistent messaging require MongoDB. |
| 5 | Authenticated voice signaling | BLOCKED | Session and ownership enforcement implemented. Authenticated Socket.IO runtime test requires MongoDB. |
| 6 | Actual two-guest voice | BLOCKED | Browser exchange reached ICE checks and timed out. |
| 7 | Three- and four-guest media | BLOCKED | Browser test stopped at the first pair. |
| 8 | Mic off at entry | PASS | Browser startup instrumentation and component test verified no capture at entry. |
| 9 | Explicit unmute and publishing | BLOCKED | Consent and capture gate implemented. Live RTP publishing requires a connected peer. |
| 10 | Remote playback | BLOCKED | Browser received an audio track event. Audible media and autoplay recovery remain unverified. |
| 11 | Actual speaking indicators | BLOCKED | Implemented from native audio-level statistics. Speech packets could not be tested in this environment. |
| 12 | Raise hand | PASS | Server state and scoped snapshots covered by tests. Live browser flow remains open. |
| 13 | Voice participant synchronization | PASS | Snapshot, readiness, block and removal coverage. |
| 14 | Leave voice preserves text | BLOCKED | Separate memberships implemented. Browser regression requires MongoDB. |
| 15 | Leave Junction closes peers | BLOCKED | Socket and client cleanup implemented. The live flow requires a running app. |
| 16 | Room switching releases capture | BLOCKED | Lifecycle cleanup implemented. Still needs browser media verification. |
| 17 | Reconnection behavior | BLOCKED | Presence tests passed. WebRTC ICE recovery and media restart need live verification. |
| 18 | Private WebRTC matching | BLOCKED | Mutual acceptance, authorization and cancellation passed unit tests. Live private media remains unverified. |
| 19 | Blocking and moderation | BLOCKED | Scoped block and signaling revocation passed unit tests. HTTP persistence and reviewer permissions require MongoDB. |
| 20 | Reject unauthorized signaling | PASS | Owner, target, room, readiness and revocation checked by service tests. |
| 21 | Voice capacity | PASS | Four-member limit, fifth-user allocation and total cap covered. |
| 22 | Multi-tab session rules | PASS | One voice session and deduplicated text presence covered separately. |
| 23 | Applicable Phase 1 regressions | BLOCKED | Unit and component coverage passed. MongoDB and browser flows remain open. |
| 24 | Applicable Phase 2 regressions | BLOCKED | Hand and revocation tests passed. Live moderator and voice flows remain open. |
| 25 | Applicable Phase 3 regressions | BLOCKED | Friendship and matching unit tests passed. Multi-client social and private media tests remain open. |
| 26 | Direct P2P privacy notice | PASS | UI and admission tests require acknowledgment before joining. |
| 27 | Relay-only fails closed | PASS | Missing relay settings disable voice and no STUN endpoints are returned for relay mode. Live TURN path verification remains open. |
| 28 | Measure WebRTC bandwidth | BLOCKED | The media test could not establish a connected candidate pair. |
| 29 | Remove obsolete provider configuration | PASS | Active code, lockfile, app configuration and test audit passed. |
| 30 | Current technical documentation | PASS | Setup, contracts, limits, testing and privacy are documented. |

Games, gifts, synchronized music and durable identity recovery were pending when the migration began. Their implementation is DEFERRED. Public text remains shared even when a guest blocks another person's voice.

## Run locally

Run `npm ci` and `npm run dev` on the Node version specified in .nvmrc. In the root environment file, configure `MONGODB_URI`, `JWT_SECRET` and `WEBRTC_ICE_MODE=all` for an acknowledged direct test. Use browsers on two independent profiles to join the same Junction. Test with `npm test`, `npm run test:presence`, and the browser commands in the test guide.

Direct mode can expose peer network addresses. Some networks require TURN, and four-person mesh can send three copies of a participant's audio. Switch to disabled mode when strict IP privacy is required and TURN is unavailable. A single Node process coordinates voice. Reconnects create fresh peer sessions and leave microphones off. An SFU can support larger rooms and centrally enforced media revocation.

[Setup](../README.md) · [Deployment settings](deployment.md) · [Test commands](testing.md) · [Limitations](known-limitations.md)
