# Known limitations

- Direct audio can expose IP addresses and can fail on restrictive NAT, VPN or enterprise networks. Relay-only requires working TURN and has a transfer cost.
- A four-person mesh can send three copies of a speaker's audio. Requested bitrate is browser-dependent and excludes some network overhead. An SFU is the next step for large voice rooms.
- Browser playback and microphone permissions vary across devices. Physical microphones, Bluetooth, backgrounding, mobile network changes and iOS Safari require device verification.
- Voice membership and matchmaking are in-process and rebuilt or cleared on restart. One voice session per guest is enforced separately from multi-tab text presence.
- Blocks prevent voice connections and matching. Both guests can still see the shared public text chat.
- Direct media between modified clients cannot be revoked at the packet level by the application server.
- Multiplayer games, gifts, synchronized music and durable identity recovery remain outside this voice migration. Their base implementations were pending when migration began.
