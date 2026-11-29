# Public chat retention

Ordinary public chat becomes eligible for removal after continuous empty room presence. The default grace is five minutes. Set `ROOM_EMPTY_RETENTION_MS` to change it. Empty means zero unique guests with a live Junction socket subscription. Multiple tabs count as one guest. A reconnect within the grace period keeps the current history.

Junctions persist `chatEmptyAt`, `chatGeneration`, `chatCleared` and `chatPurgeThrough`. One backend process serializes room admission, sends, history reads and cleanup. It advances the generation and persists a purge watermark before deleting rows. A sweep runs at startup and every 30 seconds while the server is active. Deletion is idempotent. If the process stops after advancing the generation, the next sweep resumes deletion. Following a hard stop with no persisted empty timestamp, the next startup begins a fresh grace period. Hosting sleep and retries can delay physical deletion.

Messages store a generation indexed with the Junction and message ID. Older records without a generation belong to generation zero. No bulk rewrite is necessary. Clients clear previous history and pagination on a generation change. A delayed purge only touches its recorded generations. Reactions are versioned and normalized by guest ID. Legacy duplicate reactions display the most recent stored choice and normalize on the next write.

Sender edits are available for 15 minutes. Sender or moderator deletion removes message content and reactions and keeps a tombstone until cleanup. Replies resolve the original against the current generation. New replies store a pointer instead of duplicating the original text.

New message reports preserve the reported text and metadata in a separate MongoDB collection with moderator-only access and a 90-day TTL. Room cleanup does not touch reports or restrictions. Legacy reports keep their existing expiry policy. The application does not promise deletion at an exact minute.
