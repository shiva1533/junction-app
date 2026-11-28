# Phase 1 status

The following records are historical and refer to the previous voice provider. See [the WebRTC migration](livekit-migration.md) for current results and open live verification.

The desktop screenshots show all eight city cards and a Bangalore room with two named guests online, connected chat, visible messages and a disconnected voice lounge. The API finished MongoDB initialization. The latest user-run logs show LiveKit returning HTTP 401 on `listRooms` and `removeParticipant`. This confirms the API can reach LiveKit from the user's machine and that LiveKit rejects its server authentication. The specific credential mismatch is unverified. Phase 1 remains open.

| Test | Status | Evidence or blocker |
| --- | --- | --- |
| 1. Eight MongoDB city seeds | BLOCKED | The user saw all eight cards. The automated live API and MongoDB checks remain blocked here. |
| 2. Temporary guest identity | OBSERVED | Guest identities are visible in the Bangalore room. Creation and persistence were not retested end to end. |
| 3. Secure refresh rotation | BLOCKED | The MongoDB integration suite stopped during database connection setup. |
| 4. Two guests join Hyderabad | BLOCKED | Real REST and Socket.IO suite could not start. |
| 5. Accurate real-time presence | PARTIAL | Bangalore shows two named guests and a count of two. Presence unit tests passed. Live join and leave broadcasts remain unverified. |
| 6. Authorized LiveKit tokens | BLOCKED | A local test checks the signed scope with a stubbed provider. The live membership-to-LiveKit grant remains unverified. |
| 7. Same actual voice room | FAIL ON USER RUN | Bangalore voice lounge shows disconnected and voice unavailable. No connection could be verified. |
| 8. Audible remote playback | BLOCKED | Requires real audio devices and a LiveKit project. |
| 9. No default microphone publication | BLOCKED | Requires inspection in a real LiveKit room. |
| 10. Independent mute and unmute | BLOCKED | Requires two LiveKit clients and microphone devices. |
| 11. Real-time text exchange | PARTIAL | Messages from multiple guests are visible and chat shows connected. Cross-client delivery was not observed directly. |
| 12. MongoDB message persistence | BLOCKED | Message history is visible. Persistence across browser reload and the database record remain unverified. |
| 13. Reply and reaction synchronization | BLOCKED | Requires two real socket clients. |
| 14. Reload and reconnect deduplication | BLOCKED | Presence deduplication unit check passed. Browser reload remains unverified. |
| 15. Voice leave preserves chat | BLOCKED | Requires a LiveKit room and real chat connection. |
| 16. Leave and rejoin | BLOCKED | Requires end-to-end room and presence checks. |
| 17. Unauthorized requests/events rejected | BLOCKED | Real HTTP and socket suite could not start. |
| 18. Idempotent persistence | BLOCKED | Requires a targeted MongoDB integration test. |
| 19. Mobile usability | PARTIAL | Built UI checks passed at 1440, 390 and 320 px with fixture data. Live mobile chat, keyboard and voice checks remain blocked. |
| 20. Frontend and backend builds/type checks | PASS | Both commands passed with the installed dependencies on Node 26.13.0. |

See [testing](testing.md) for the executed commands and exact remaining verification steps.
