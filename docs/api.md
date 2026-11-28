# REST API

Routes are under `/api/v1`. Errors have the shape `{ error: { code, message } }`. Mutations require an allowed `Origin` and `X-Junction-Request: 1`. Bearer means `Authorization: Bearer ACCESS_TOKEN`.

| Method and path | Authorization | Request and result |
| --- | --- | --- |
| POST /auth/guest | Origin and header | Optional nickname and avatar. Returns guest, JWT and expiration, and sets a refresh cookie. |
| POST /auth/refresh | Refresh cookie | Rotates the refresh cookie and returns a new access credential. |
| POST /auth/logout | Refresh cookie | Revokes session and clears cookie. |
| GET /auth/session | Bearer | Returns current public guest profile. |
| PATCH /auth/profile | Bearer | Nickname and predefined avatar ID. Returns updated profile. |
| GET /junctions | Public | Returns rooms and global authenticated presence. |
| GET /junctions/:id | Public | Returns one active Junction by slug. |
| POST /junctions/:id/join | Bearer | Persists membership. Client then joins the socket room. |
| POST /junctions/:id/leave | Bearer | Marks membership left and clears socket and voice participation. |
| GET /junctions/:id/messages | Bearer and membership | Optional `before` or `after` cursor. Returns up to 40 messages and a continuation cursor. |
| POST /messages | Bearer and membership | Room slug, clientMessageId, content, optional replyTo. Returns the stored message. |
| POST /messages/:id/reactions | Bearer and membership | Room slug and emoji. Toggles the guest's reaction and returns the stored message. |
| GET /voice/config?roomId=:id | Bearer and membership | Browser ICE policy, server URLs, short-lived TURN credentials when configured, timeout and bitrate. |
| POST /junctions/:id/reports | Bearer and active chat membership | targetId and reason. Reports an active Junction guest or accepted private match. |
| GET /moderation/access | Bearer | Indicates whether the authenticated guest can moderate voice. |
| GET /moderation/junctions/:id/reports | Moderator | Up to 50 recent reports for this Junction. |
| POST /moderation/junctions/:id/restrictions | Moderator | guestId and action of kick or ban. Persists and applies a voice restriction. |
| GET /health/live | Public | Checks whether the HTTP process responds. |
| GET /health/ready | Public | Returns 503 while MongoDB is disconnected. |

Voice counts are confirmed voice-space membership counts across the public spaces of a Junction. Voice admission errors include `VOICE_CONSENT_REQUIRED`, `VOICE_UNAVAILABLE`, `VOICE_FULL`, `VOICE_IN_USE` and `VOICE_RESTRICTED`.

### Social profiles and friends

All social endpoints require a bearer token. Mutations also use the same browser origin and custom-header checks as other endpoints.

| Endpoint | Behavior |
| --- | --- |
| PATCH /auth/profile | Updates nickname and avatar, plus optional bio, language, favorite Junction slugs and presence-sharing preference. |
| GET /users/:id/profile | Shows a guest in the same public room, an accepted private match or an existing relationship. |
| GET /friends | Lists accepted friendships. |
| GET /friends/requests | Lists sent and received pending requests. |
| POST /friends/requests | Sends a request to the supplied `recipientId` in the same public room or private match. |
| POST /friends/requests/:id/accept | Accepts an incoming request. |
| POST /friends/requests/:id/reject | Rejects an incoming request. |
| DELETE /friends/requests/:id | Cancels an outgoing request. |
| DELETE /friends/:id | Removes an accepted friendship. |
| POST or DELETE /users/:id/block | Blocks or unblocks a guest. |
| GET /users/blocks | Lists the caller's blocks. |

List responses have `people` and a nullable `cursor`. Pass the cursor as `before` for the next page. Use the returned friendship `id` for actions on that request or friendship.
