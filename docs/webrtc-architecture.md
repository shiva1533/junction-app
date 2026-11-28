# WebRTC architecture

After the browser subscribes to chat, it loads authorized ICE configuration for the Junction. Direct mode requires acknowledgment. The browser reserves a space over Socket.IO and confirms readiness. The allocator packs up to four guests into each public space and creates additional spaces within configured limits. Reservations expire when the browser fails to confirm. A guest can hold one voice session across tabs.

A peer pair uses one RTCPeerConnection. The lexicographically smaller peer session ID starts negotiation. It opens one bidirectional audio transceiver, with a null sender track by default. The other browser answers on that transceiver. Socket.IO relays bounded SDP and ICE payloads only to the addressed peer. Browsers transmit audio over WebRTC and use Opus where supported. Clicking Unmute captures one microphone track that authorized senders can share. Muting stops the track and clears those senders. Playback, connection state, mic state, speaking activity and raised hands are separate.

A delayed, bounded ICE restart handles interrupted peer connections. An interruption after connection resets mic capture. Socket interruption closes media and revalidates membership on reconnect. A failed peer can be retried without leaving chat. Match expiry and departure clean up private membership. Accepted matches have a dedicated signaling scope and two slots. Ending one restores the previous public voice preference.

Chrome statistics supply per-peer packet counts, candidate-pair bytes, estimated RTT and audio activity. These values represent the peer paths being measured. A speaking guest may send three streams in a four-person space, plus protocol overhead. Move to TURN-only or an SFU as privacy, revocation or media scale requirements change.
