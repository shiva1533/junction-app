# REST API

Routes are under `/api/v1`. Errors have the shape `{ error: { code, message } }`. Mutations require an allowed `Origin` and `X-Junction-Request: 1`. Bearer means `Authorization: Bearer ACCESS_TOKEN`.

| Method and path | Authorization | Request and result |
| --- | --- | --- |
| POST /auth/guest | Origin and header | Optional nickname and avatar. Returns guest, JWT and expiration, and sets a refresh cookie. |
| POST /auth/register | Origin and header, optional guest bearer and matching cookie | Username, password and confirm. Creates or upgrades the identity, rotates the browser session and returns a one-time recovery code. |
| POST /auth/login | Origin and header | Username and password. Returns the session and sets a refresh cookie. |
| POST /auth/password | Bearer and allowed origin | currentPassword and password. Revokes old credentials and returns a replacement recovery code and session. |
| POST /auth/recover | Origin and header | Username, recoveryCode and password. Consumes the code and returns a replacement recovery code and session. |
| POST /auth/refresh | Refresh cookie | Rotates the refresh cookie and returns a new access credential. |
| POST /auth/logout | Refresh cookie | Revokes session and clears cookie. |
| GET /auth/session | Bearer | Returns the caller's profile and preferences. |
| PATCH /auth/profile | Bearer | Nickname and predefined avatar ID. Returns updated profile. |
| GET /account/settings | Bearer | Returns own profile, preferences and active session dates. Session IDs, tokens and hashes are excluded. |
| PATCH /account/profile | Bearer | Edits public profile details, card theme, cover preset and existing social preferences. Returns the updated own profile. |
| PATCH /account/username | Registered bearer and current password | Sets a unique, normalized username. The backend enforces a 14-day cooldown between changes. |
| PATCH /account/appearance | Bearer | Applies supplied theme, accent, chat-background and decoration fields. |
| PATCH /account/notifications | Bearer | Applies supplied notification fields, including Do Not Disturb and `messagePreviews`. |
| POST /account/sessions/revoke | Registered bearer and current password | Revokes other active sessions and closes their sockets. |
| PUT or DELETE /account/photo/:kind | Bearer | Uploads fixed-length RGB pixels or removes the current image. Kinds are `avatar` and `cover`. |
| GET /profile-images/:id | Public | Returns a canonical PNG if the image ID still belongs to an active profile. |
| POST /account/feedback | Bearer | Saves a feedback note of 5–1000 characters for the Junction team. |
| GET /junctions | Public | Returns up to 120 active public rooms and global authenticated presence. Each room has an `onlineAvatars` array with up to three active avatar choices. Password-protected rooms return an empty array. Use the returned slug in `after` to read the next page. |
| GET /junctions/random | Public or optional bearer | Returns an eligible public room, excluding password-protected rooms and community rooms at capacity. Optional `exclude` skips the current slug. A bearer also excludes the caller's active room bans. |
| GET /junctions/:id | Public | Returns one active Junction by slug. |
| POST /junctions/:id/join | Bearer | Persists membership. Client then joins the socket room. |
| POST /junctions/:id/leave | Bearer | Marks membership left and clears socket and voice participation. |
| GET /junctions/:id/messages | Bearer and membership | Optional `before` or `after` cursor. Returns up to 40 messages and a continuation cursor. |
| POST /messages | Bearer and membership | Room slug, clientMessageId, content, optional replyTo. Returns the stored message. |
| POST /messages/:id/reactions | Bearer and membership | Room slug and emoji. Toggles the guest's reaction and returns the stored message. |
| PATCH /messages/:id | Bearer and membership | Room slug and new content. Only the sender can edit within 15 minutes. |
| DELETE /messages/:id?roomId=:room | Bearer and membership | Replaces the sender's message with a tombstone. |
| GET /voice/config?roomId=:id | Bearer and membership | Browser ICE policy, server URLs, short-lived TURN credentials when configured, timeout and bitrate. |
| POST /junctions/:id/reports | Bearer and active chat membership | targetId and reason. Reports an active Junction guest or accepted private match. |
| GET /moderation/access | Bearer | Indicates whether the authenticated guest can moderate voice. |
| GET /moderation/junctions/:id/reports | Moderator | Up to 50 recent reports for this Junction. |
| POST /moderation/junctions/:id/restrictions | Moderator | guestId and action of kick or ban. Persists and applies a voice restriction. |
| DELETE /moderation/junctions/:id/messages/:messageId | Moderator | Tombstones a room message. |
| GET or PATCH /moderation/junctions/:id/settings | Moderator | Reads or updates topic and slowModeSeconds. |
| GET /health/live | Public | Checks whether the HTTP process responds. |
| GET /health/ready | Public | Returns 503 while MongoDB is disconnected. |

Voice counts are confirmed voice-space membership counts across the public spaces of a Junction. Voice admission errors include `VOICE_CONSENT_REQUIRED`, `VOICE_UNAVAILABLE`, `VOICE_FULL`, `VOICE_IN_USE` and `VOICE_RESTRICTED`.

## Custom rooms and conversations

| Method and path | Behavior |
| --- | --- |
| GET /custom-rooms/cities | Lists seeded cities for the room form. |
| GET /custom-rooms/mine | Lists the authenticated user's recent custom rooms and lifecycle states. |
| POST /custom-rooms | Creates a room with the supplied visibility, city slug, name, description, capacity, type, language, theme and optional password and cover. |
| PATCH or DELETE /custom-rooms/:id | Owner updates settings or closes the room. |
| POST or DELETE /custom-rooms/:id/invite | Owner creates or revokes the invitation. Explicit bypass is optional. |
| POST /custom-rooms/:id/members/:guestId | Owner or delegated moderator kicks or bans. Only the owner assigns roles. |
| POST /custom-rooms/:id/verify | Checks room credentials without granting membership or reserving a seat. |
| POST /junctions/:id/join | Custom rooms accept optional invite and password. Admission enforces the total capacity. |
| GET /conversations | Returns private summaries, unread counts, participants, and read progress for the authenticated user. |
| POST /conversations | Starts a direct conversation with an accepted friend or creates a private group from accepted friends. |
| POST /conversations/:id/read | Marks the supplied message ID and earlier messages read for the authenticated user. |
| PATCH /conversations/:id/notifications | Sets `{ muted: boolean }` on the current member's receipt. Returns the effective mute setting. |
| PATCH /conversations/:id/members | The owner adds or removes a member. Any group member can leave. |

Private conversations use the existing authenticated room history, message-editing, and reaction APIs. Private rooms and conversations require authorization before returning room details. Public discovery excludes both.

History returns the current chat generation alongside its cursor. A different emoji replaces the caller's previous reaction. Reports may include a messageId to retain the reported text under moderator access.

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
