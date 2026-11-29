# Phase 3 status

Phase 3 started with the social profiles and friendships milestone. Guest profile editing includes bio, preferred language, favorite Junctions, and opt-in online presence for accepted friends. Guests can view room participants' profiles and manage friendships and blocks from the room or discovery. Socket.IO notifies both participants after a committed change.

Each normalized guest pair has one MongoDB relationship document. Blocks cancel relationships and prevent requests in either direction. The pair document stores both guests' block decisions so a block and a concurrent acceptance cannot commit against different records. A new request gets a new action ID to avoid accepting or cancelling a subsequent request with an old action. Profiles are visible to current room peers, accepted matches and existing relationships. Online status is opt-in and limited to accepted friends. Blocks exclude pairs from direct voice and private matching. Voice reporting is available. Filtering shared public text remains pending.

| Milestone | Status |
| --- | --- |
| Social profiles and friends | Initial implementation in place. Recent-interaction history and durable identity recovery remain pending. Friendships currently follow the existing temporary guest lifetime. |
| Private voice matching | Implemented mutual acceptance, match expiration, WebRTC admission and cleanup. Live media verification is blocked. |
| Multiplayer games | Pending. |
| Music Together | Pending. |
| Virtual gifts and final integration | Pending. |

Phase 3 is in progress. Optional accounts and in-place guest conversion now have code and unit coverage. Live account, chat and voice checks remain blocked in this workspace. See [product update status](final-improvement-status.md) for current checks.

The [account settings update](account-settings.md) adds persistent profile customization, appearance and notification preferences, username changes, and session management. Game and gift alerts depend on their respective milestones.

Private messages, groups, direct-call admission and custom room creation are implemented. Live multi-client verification is tracked in [private rooms and messages](private-rooms-and-messages.md).

Voice spaces and accepted calls support screen sharing with separate display audio. The browser picker and transport verification are tracked in [screen sharing](screen-sharing.md).

## Historical verification before WebRTC

| Command | Result |
| --- | --- |
| `npm run typecheck` | Passed for shared, API and web packages. |
| `npm run build` | Passed. Vite reported its existing bundle-size warning. |
| `npm test` | 23 passed. Two live integration cases were skipped without a test MongoDB URI. |
| `npm run test:presence` | Two passed. |
| `TEST_MONGODB_URI=... vitest run tests/integration.spec.ts` | Blocked. MongoDB returned `EACCES` during connection setup in this workspace. |
| `npm run e2e` | Blocked. Playwright could not launch its missing Chromium executable. The desktop and mobile scenarios include the two-guest friendship flow. |
| System Chromium with fixture API | Friends dialog and Requests tab passed layout checks at 320, 390 and 1440 px. |
