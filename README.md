# Junction

Junction is a real-time city voice and text app. It uses React, Express, MongoDB, authenticated Socket.IO signaling, and native WebRTC audio. Each voice space holds up to four participants. A Junction shares one text chat across its voice spaces.

Browse public Junctions as a guest or open **Log in** to use an optional account. **Account settings** opens from the discovery, Junction and Messages headers. Guests can upgrade in **Recovery** and keep their identity. Save the recovery code shown after registration. Public chat becomes eligible for cleanup after five continuous empty minutes by default. See [account settings](docs/account-settings.md) for profile photos, appearance, notifications and session management.

**Discover** combines official cities and public community rooms. Search cities, titles, categories and conversation topics, or use **Join Random** for a server-selected public room. Desktop uses a sidebar and smaller screens use bottom navigation. On Discover, open Account settings from the top-right avatar menu. See the [homepage audit](docs/homepage-audit.md) for navigation and ranking details.

Junction defaults to Light Purple. Choose Dark Purple in **Account settings → Appearance**. See the [responsive redesign](docs/ui-redesign.md) for theme behavior and testing.

Use **Create room** for a public or invite-only room and **My rooms** to reopen or manage rooms you created. Use **Messages** to chat privately with friends, create groups, and start a direct voice call after both friends open the conversation. See [room and messaging behavior](docs/private-rooms-and-messages.md) for access and retention details.

Use **Back to Discover** while in a Junction to browse with voice still active. The mini player opens the same room and controls its actual microphone and playback. **Leave voice** stops media and keeps text chat available. **Leave Junction** also exits the room. [Voice lifecycle](docs/webrtc-architecture.md#browsing-with-junction-voice-active)

In a voice space or accepted direct call, use **Share Screen** to open the browser picker. Screen sharing options include lower bandwidth and optional display audio. See [screen sharing](docs/screen-sharing.md) for supported behavior and verification.

## Local development

Use the Node.js version specified in .nvmrc. Start MongoDB, then run from the project root.

```powershell
npm ci
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
node -e "console.log(require('node:crypto').randomBytes(48).toString('hex'))"
```

Use the generated value for JWT_SECRET in .env and set MONGODB_URI to your MongoDB instance. For a same-machine direct voice test, set WEBRTC_ICE_MODE=all and leave the ICE URLs blank. Open localhost:5173 after starting the app.

```powershell
npm run dev
```

Open two independent browser profiles, join the same city, and acknowledge the network privacy notice. Each browser attempts voice automatically on subsequent room joins in that tab. Unmute deliberately to start sending audio. Chat remains available when voice is off or unreachable.

### Open Junction on a phone

Connect the phone and computer to the same Wi-Fi. Add the computer's Wi-Fi address and Vite port to the comma-separated `WEB_ORIGINS` in `.env`, alongside any existing entries. For example, use `http://localhost:5173,http://192.168.1.20:5173` when the computer's Wi-Fi IP is `192.168.1.20`.

Stop any existing Vite-only terminal with Ctrl+C. With MongoDB running, start the API and Wi-Fi-accessible frontend together.

```powershell
npm run dev:lan
```

Wait for `Junction API listening`, then open Vite's Wi-Fi URL on the phone. If Vite reports `ECONNREFUSED` for `/api` or `/socket.io`, check the API logs and verify MongoDB is reachable. While the stack is running, opening `/api/v1/health/ready` through Vite should return `{ "ok": true }`.

Use a trusted HTTPS URL for full browser functionality on a phone, including microphone and screen capture.

## Verification

```powershell
npm run typecheck
npm run build
npm test
npm run test:presence
```

See [testing](docs/testing.md) for MongoDB, browser, physical device, privacy and deployment tests. See [deployment](docs/deployment.md) for settings and [product status](docs/final-improvement-status.md) for implementation and beta checks.

See [mobile navigation and voice-room interactions](docs/mobile-ux-improvements.md) for the shared navigation, Junction Explorer, voice reactions, in-room message alerts and exit flows.
