# WebRTC signaling and moderation

Socket.IO checks the authenticated session and applies validated schemas, event limits, a bounded pending-action queue and an application packet-size limit. Voice admission requires the guest's persistent Junction membership, a chat subscription on the same socket, availability under room voice restrictions and consent in direct mode. The backend assigns peer IDs and authorizes source and destination against their current voice space. Signal IDs deduplicate repeat messages within a bounded window.

Blocks close the affected peer connection on compliant clients and prevent future public voice connections and private matches between the pair. They do not filter shared text messages. Guests can report a current Junction peer or private match. Moderators are selected by backend configuration. Kicks restrict voice for up to five minutes. Bans restrict voice in that Junction through the target guest's expiration. A restriction revokes current signaling membership and asks connected clients to close the peer connection.

The server has no packet-level control over direct peer media. An SFU is required if the deployment needs centrally enforced, immediate media revocation. Verify DNS, STUN, TURN and client network behavior on the intended deployment.
