# Junction product audit

| Area | Baseline and issue | Priority and change | Dependencies and verification |
| --- | --- | --- | --- |
| Identity | Working guest flow. No registered accounts or recovery. | High. Add optional username accounts, in-place conversion, and recovery. | Argon2id in Node, MongoDB uniqueness, account integration tests. |
| Discovery | Eight seeded cities, live presence, search, filters, and Random Junction. Favorites were only editable in the profile form. | High. Warm-dark sidebar, quick favorites, recent visits, recommendations and shuffle. | Existing room API and profile store. Desktop and mobile fixture checks. |
| Chat and retention | Persisted chat and replies. No idle retention or editing. Users could react with multiple emojis. | High. Add durable room generations, one reaction, edits, tombstones, and unread indicators. | Unique socket presence, MongoDB CAS, startup sweep, and multi-client tests. |
| Moderation | Voice reports, blocks, kicks and bans. No message evidence or slow mode. | High. Add message-level report evidence, moderator deletion, topics and slow mode. | Moderator allowlist, evidence TTL, authorization tests. |
| Voice | Browser WebRTC migration implemented. Live ICE had previously stalled in this workspace. | High. Preserve signaling, privacy and muted entry. Add Data Saver. | Browser codec support and actual ICE, audio and relay checks. |
| Friends and notifications | Friends and private matching already implemented. Generic social invalidation. | Medium. Add targeted friend-request indicators and optional participant alerts. Preserve existing friendship flow. | Socket delivery and relationship persistence. |
| Games, Music Together and gifts | No working feature code found. | Deferred. No navigation entries. | Separate activities scope, persistent rules, licensed audio sources and live verification. |
