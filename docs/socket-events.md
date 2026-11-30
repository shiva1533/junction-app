# Socket.IO contract

Access tokens are valid for two hours. Switching to a different Junction after successful admission refreshes the current guest session. The client supplies `auth.token` on handshake. Client payloads use the Junction slug as `roomId`. Acks use `{ ok: true, data }` or `{ ok: false, error: { code, message } }`. Types and validation schemas live in `packages/shared/src/index.ts`.

| Event | Direction | Purpose |
| --- | --- | --- |
| session:renew | Client to server | Accepts a fresh access token for the existing guest session and extends the active socket without leaving its rooms. |
| room:join | Client to server | Requires REST membership. Acknowledges the unique guest roster. |
| room:leave | Client to server | Removes this socket from the room. Use the REST route for a full guest membership leave. |
| room:participants | Server to room | Current deduplicated room roster and `voiceGuestIds` for ready participants across shared voice spaces. Updates on room or shared voice entry and exit. Private matches are excluded from `voiceGuestIds`. |
| room:user-joined | Server to room | First socket for a guest joins. |
| room:user-left | Server to room | Last socket for a guest leaves. |
| message:send | Client to server | Persists a message and acknowledges its canonical record. |
| message:reply | Client to server | Same persistence flow with a required same-room message reference. |
| message:new | Server to room | Newly persisted message. Duplicate retries acknowledge the original message. |
| message:reaction | Both | Client requests a toggle. Server broadcasts the canonical versioned message. |
| message:updated | Server to room | Canonical edit or deletion tombstone after persistence. |
| room:reset | Server to room | Signals a new chat generation. Reconnecting clients also read the current generation with history. |
| chat:typing | Both | Temporary guest typing activity with client-side expiry. |
| webrtc:join | Client to server | Room slug, directConsent and optional mutually accepted matchId. Reserves capacity and returns a socket-owned peer ID. |
| webrtc:ready | Client to server | Confirms peerId before the reservation expires. Returns the voice snapshot. |
| webrtc:leave | Client to server | Releases peerId and raised hand. Text membership is independent. |
| webrtc:peers | Server to eligible voice sockets | Snapshot contains own peer ID, space number and guest, mic and raised-hand metadata. |
| webrtc:signal | Both | Client sends peerId, target, signalId and an offer, answer, candidate or ICE restart request. Server derives from and sends to the addressed socket. |
| webrtc:mic | Client to server | Sets on/off metadata for the caller's confirmed peerId. |
| webrtc:hand | Client to server | Sets raised-hand metadata for the caller's confirmed peerId. |
| room:quick-reaction | Both | Client sends its socket-owned `peerId`, a supported `emoji` and a UUID `eventId`. The server derives the room, space and sender and delivers `{ id, peerId, emoji }` to eligible, ready peers in the same voice space. Reactions expire locally and are held only in memory for rate limiting and deduplication. |
| screen:request | Client to server | Reserves the single display slot for a ready, authorized, screen-capable peer. Acknowledges a shareId. |
| screen:started | Client to server | Confirms the matching shareId and whether capture provided a display audio track. |
| screen:stopped | Client to server | Releases the matching shareId. Safe after cancellation or repeated stop while the peer is still present. |
| webrtc:revoked | Server to affected socket | Indicates expired or revoked peerId and a UI message. |
| match:queue | Client to server | Queues the authenticated guest with their current roomId and consent. |
| match:accept | Client to server | Accepts an offered match ID. Both guests must accept before the voice space opens. |
| match:cancel | Client to server | Leaves the queue or ends the offered or active match. |
| match:state | Server to affected sockets | Current waiting, offered, active or idle state. |
| social:updated | Server to affected guests | Signals clients to refetch their authorized social lists and profiles. Carries no relationship payload. |
| social:friend-request | Server to recipient | Identifies the authenticated sender of a new request for an unread indicator. |
| social:friend-accepted | Server to original requester | Identifies the user who accepted a request. |
| profile:updated | Server to the identity and subscribed room peers | Carries current public nickname, avatar and optional profile image. The client can refresh authorized public cards and update visible senders. |
| account:updated | Server to the identity's sessions | Signals a refetch of authenticated settings. Carries no settings, credentials or session details. |
| conversation:changed | Server to conversation members | Indicates the conversation ID whose authorized summaries should be refreshed. |
| notification:message | Server to authorized conversation recipients | Carries message ID, conversation ID, kind, public sender, creation time and group name when applicable. Includes up to 140 characters only if the recipient allows previews. The server applies mute, block, unread and account preferences before delivery. |
| room:removed | Server to affected sockets | Tells clients to clear local chat and close the room subscription. |
| call:offer | Client to server | Offers a call to the accepted friend currently subscribed to the same direct conversation. |

Clients resubscribe and synchronize history after reconnect. Socket disconnects and JWT expiration remove presence. Explicit logout revokes access and disconnects all sockets for that guest.

Direct call acceptance uses `match:accept` with direct network consent when required. Direct conversation WebRTC joins require an accepted match ID. Group conversations accept text subscriptions only.

Peers advertise screen media support with `screenCapable` on `webrtc:join`. Active display metadata is carried in the existing scoped `webrtc:peers` snapshots, including for late joiners. Voice signaling accepts a single microphone section or, between screen-capable peers, the ordered microphone, display video and display audio sections.
