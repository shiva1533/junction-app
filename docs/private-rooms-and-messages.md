# Private conversations and custom rooms

## Custom rooms

Use **Create room** in discovery. Pick an existing Junction city, a title of up to three words and 25 characters, a room type, language, theme, and a total capacity of 4, 6, 8, 10 or 20. Cover images are optional and limited to 96 KiB and 2,048 pixels on either side. Guests and registered users can create up to five rooms per rolling 24 hours by default.

Public rooms are discoverable. Invite-only rooms are hidden and require prior admission or an active invitation. The owner can generate one active 24-hour invite, replace it, or revoke it. Invite links keep the token in the browser URL fragment. Only the token hash is stored. Passwords use Argon2id. The owner can explicitly generate an invite that bypasses the current password. Revoking a link prevents new admissions with it. Existing room membership is separate. Explicitly leaving a custom Junction ends that membership. A disconnected socket can reconnect with its existing admission if a seat is available.

REST admission and Socket.IO subscriptions share a per-room queue in the single Node process. Pending seats expire after 15 seconds. Active seats count unique guests across tabs. Voice spaces still hold at most four people each, subject to platform-wide limits.

Room owners can edit settings, assign room moderators, close rooms, or temporarily restrict a participant. Room moderators can kick or temporarily ban non-moderators. A kick restricts re-entry for one minute and a ban for one hour. Platform voice restrictions still apply. Closing a room removes its active subscriptions. Active, empty, closed and expired are persisted. By default an empty custom room expires after 24 hours, reconciled from MongoDB after a restart. The five-minute public history cleanup still applies to public custom rooms.

Private custom room history stays stored when a room empties. Closing or expiring it removes access without purging its history. Private chats and private groups never use the public cleanup schedule. Leaving or dissolving a group removes access for the departing members.

## Messages

Use **Messages** or choose **Message** from your Friends list. Direct conversations start with an accepted friend and are unique per pair. Group owners choose accepted friends, can add or remove members, and transfer ownership to the first remaining member when leaving. Empty groups are dissolved. Blocks remove access to direct conversations with that person and suspend access to a shared group for the two affected users. Read receipts advance when the conversation is visible and the viewer is at the newest messages. Account and guest identity rules continue to apply. Online status uses live authenticated presence and the existing sharing preference.

Messages, replies, edits, deletion tombstones and reactions use the existing chat service. Private history and realtime delivery require current authorization. Conversation notifications carry an ID so clients can refresh their own authorized summaries.

Direct calls require both friends to open the conversation. One friend starts the call and the other explicitly accepts. The existing two-peer, socket-bound WebRTC match authorizes signaling only for that call. Direct-network privacy consent applies, and the microphone stays off until unmute. Groups are text-only.

## Verification

| Check | Result |
| --- | --- |
| `npm run build` and `npm run typecheck` | PASS. The existing Vite chunk-size warning remains. |
| `npm test` and `npm run test:presence` | PASS. 34 Vitest cases and two presence cases. Seven MongoDB-backed cases are opt-in. |
| Product Chromium fixtures | PASS. Four desktop and mobile-emulated cases, including room preview and inbox. |
| MongoDB integration | BLOCKED. The suite stopped during setup because local MongoDB connections returned `EACCES`. This suite covers capacity, invite/password checks, ownership, private delivery, read progress, blocking, group management and call admission. |
| Desktop WebRTC mesh | FAIL in this workspace. Chromium exchanged ICE candidates and timed out before connecting. Two-device audio, including the new call flow, remains unverified. |
