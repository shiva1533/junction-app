# WebRTC architecture

After the browser subscribes to chat, it loads authorized ICE configuration for the Junction. Direct mode requires acknowledgment. The browser reserves a space over Socket.IO and confirms readiness. The allocator packs up to four guests into each public space and creates additional spaces within configured limits. Reservations expire when the browser fails to confirm. A guest can hold one voice session across tabs.

A peer pair uses one RTCPeerConnection. The lexicographically smaller peer session ID starts negotiation. It opens one bidirectional audio transceiver, with a null sender track by default. The other browser answers on that transceiver. Socket.IO relays bounded SDP and ICE payloads only to the addressed peer. Browsers transmit audio over WebRTC and use Opus where supported. Clicking Unmute captures one microphone track that authorized senders can share. Muting stops the track and clears those senders. Playback, connection state, mic state, speaking activity and raised hands are separate.

A delayed, bounded ICE restart handles interrupted peer connections. An interruption after connection resets mic capture. Socket interruption closes media and revalidates membership on reconnect. A failed peer can be retried without leaving chat. Match expiry and departure clean up private membership. Accepted matches have a dedicated signaling scope and two slots. Ending one restores the previous public voice preference.

Chrome statistics supply per-peer packet counts, candidate-pair bytes, estimated RTT and audio activity. These values represent the peer paths being measured. A speaking guest may send three streams in a four-person space, plus protocol overhead. Move to TURN-only or an SFU as privacy, revocation or media scale requirements change.

Leave Voice closes the peer connection, stops local capture and keeps the chat socket subscribed. It disables automatic voice admission until the user selects Rejoin Voice. A new connection starts with the microphone off. Leave Junction also unsubscribes chat, requests full membership cleanup and returns to Discover. If the API cannot confirm cleanup, the client retries when it next has an authenticated request and waits for that cleanup before it can rejoin the same room.

The Junction Explorer and conversation overlay mount above the existing room. Switching Junctions requests destination admission first. When the destination accepts, the client closes the old media and chat before starting the new room's subscription. Quick reactions use the ready peer's existing authorized space. They are ephemeral and independent of Raise Hand and microphone state.

## Browsing with Junction voice active

The React application keeps one admitted Junction view under the app-level room host, keyed by room and guest identity. Moving to Discover, the inbox, Friends or My Rooms hides the full room view and shows a mini player for the existing WebRTC peer. The room's Socket.IO subscription, WebRTC engine and chat drafts stay in the same React tree. The mini player calls the engine through the same microphone, playback and leave handlers as the full room.

A new room requests admission before the previous connection is stopped. If admission fails, the earlier room stays available through its mini player. Switching while publishing requires confirmation. Once admitted, the client closes the previous engine and performs the existing membership cleanup before the destination opens its chat and voice. If cleanup cannot be confirmed, it uses the existing retry queue. A direct call can start after Junction voice has been left.

Leave Voice releases media and the voice reservation while keeping the Junction's text session. Leave Junction also leaves the text room. Account changes, server removal and connection failures still follow the existing cleanup and recovery paths. A full reload or closing the tab discards the in-memory session. Browser autoplay and background-execution restrictions still apply.
