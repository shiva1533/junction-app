# Junction architecture

| Layer | Responsibility |
| --- | --- |
| React, Vite, TanStack Query and Zustand | Discovery, in-memory access credentials, chat, profiles, responsive voice controls |
| Express and Socket.IO | Guest and membership authorization, persistence, presence, typing, WebRTC signaling, voice capacity and private matching |
| MongoDB and Mongoose | Guest sessions, Junctions, room memberships, chat, reactions, friendships, blocks, reports and voice restrictions |
| Browser WebRTC | Encrypted peer audio, microphone capture, connection state and media statistics |

The refresh cookie is HttpOnly, Secure in production, and rotates atomically. Access JWTs expire after ten minutes. An authenticated socket expires with its JWT. Mutations check the configured origin and request header. A browser lock serializes cookie changes across supporting tabs. An optional account uses the same identity record and a credential version shared with its sessions. Password changes invalidate older versions.

REST room joins persist membership. Socket.IO subscriptions then provide deduplicated guest presence. Message IDs make retries idempotent, reaction versions keep clients synchronized, and history uses cursor pagination. Clients refresh missed messages and reclaim voice membership after reconnect.

One Node process coordinates text presence, voice reservations and matches. Restarting it clears those transient records. A multi-instance deployment needs a shared Socket.IO adapter and shared coordination for admission, matching and rate limits. An SFU can replace browser mesh while preserving server-side room authorization and the room UI.

[WebRTC architecture](webrtc-architecture.md) · [REST](api.md) · [Socket.IO](socket-events.md) · [Chat retention](message-retention.md) · [Account schema](authentication-upgrade.md)
