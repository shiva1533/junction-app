# Verification

See [homepage audit](homepage-audit.md) for the homepage acceptance matrix. The product fixtures cover the unified navigation, account menu, responsive layout, search and category filters, Join Random, stored favorites and recent visits, and My Rooms. Run `npx vitest run tests/integration.spec.ts -t "admits public rooms"` with `TEST_MONGODB_URI` to verify public listing and random-room restrictions against MongoDB.

```powershell
npm run typecheck
npm run build
npm test
npm run test:presence
```

Set TEST_MONGODB_URI to a MongoDB server where the test account can create and drop a randomly named junction_test_ database. Run npm test for the HTTP and Socket.IO suite. Build, type checking, unit tests and the isolated presence checks work without a database. There is no standalone lint script.

## Browser tests

For the native Chromium picker check and the independent-client screen RTP case, use the commands in [screen sharing](screen-sharing.md).

Run `npm run build`, set `TEST_PRODUCT_UI=1`, then run `npm run e2e -- product` to test discovery, account settings, room layouts and inbox screens with fixture API and socket responses. Coverage includes persistent mobile navigation and history, switching with rejected admission, voice reactions and Raise Hand, in-room message overlays, voice-only exit, and membership cleanup retry. Room layout checks cover 360, 390, 430, 768, 1024 and 1440 pixels. Appearance cases cover photo cropping, light mode, custom accents, chat patterns, notifications and recovery. MongoDB persistence, live WebRTC, native desktop notification delivery and physical mobile behavior require separate checks.

Install Playwright Chromium with npx playwright install chromium. You can set TEST_CHROMIUM_EXECUTABLE to an installed compatible Chromium executable.

```powershell
$env:TEST_WEB_URL = 'http://localhost:5173'
$env:TEST_WEBRTC = '1'
npm run e2e -- room
```

The above requires the running app and direct-mode consent. It exercises persistent chat, room reentry, reactions, friendships, real voice tracks and mutual private matching. The browser uses synthetic microphones.

```powershell
$env:TEST_WEBRTC_MESH = '1'
npm run e2e -- voice-mesh
```

The isolated browser mesh test uses the actual allocator and WebRTC engine with an in-process signaling bridge. It exercises two, three and four connected participants, allocation of a fifth guest, media counters, speaking, mute and rejoin. It can run without MongoDB. Metrics from the selected candidate paths are attached to the Playwright result. The browser process still needs network permissions for WebRTC.

For deployment verification, use two devices on separate networks. Test direct consent, audio activation, mute/unmute, device denial, room switching, disconnection, private matching, moderation and continued chat. Test relay-only separately with valid TURN credentials. Confirm selected candidate pairs use relay candidates and repeat with a failed relay to check that it fails closed. Mobile emulation and synthetic audio do not establish physical device support.

[Migration results](livekit-migration.md)
