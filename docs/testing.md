# Verification

```powershell
npm run typecheck
npm run build
npm test
npm run test:presence
```

Set TEST_MONGODB_URI to a MongoDB server where the test account can create and drop a randomly named junction_test_ database. Run npm test for the HTTP and Socket.IO suite. Build, type checking, unit tests and the isolated presence checks work without a database. There is no standalone lint script.

## Browser tests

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
