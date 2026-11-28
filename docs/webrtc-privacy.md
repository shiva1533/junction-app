# Voice network privacy

In direct mode, a peer in the same voice space or private match can learn the other peer's public IP address. The browser displays this tradeoff before joining and remembers the acknowledgment in session storage. Public voice and private matching use the same consent requirement. A guest may stay in chat without accepting it.

Relay-only mode sets iceTransportPolicy to relay. Missing TURN URLs or a valid shared secret disables voice. The browser receives an expiring TURN username and credential from the protected ICE endpoint. The administrative shared secret stays on the server. Relay failure produces a connection error, with no direct fallback. A production deployment that requires IP hiding should use disabled until relay-only candidates and selected paths are verified from independent networks.

Signaling necessarily carries ICE candidates and SDP to the authorized destination. Junction does not record them in logs or expose them through public profiles. It samples audio levels for speaking indicators and does not record that audio.
