# Junction

Junction is a real-time city voice and text app. It uses React, Express, MongoDB, authenticated Socket.IO signaling, and native WebRTC audio. Each voice space holds up to four participants. A Junction shares one text chat across its voice spaces.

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

## Verification

```powershell
npm run typecheck
npm run build
npm test
npm run test:presence
```

See [testing](docs/testing.md) for MongoDB, browser mesh, physical device, privacy and deployment tests. See [deployment](docs/deployment.md) for settings and [migration results](docs/livekit-migration.md) for implementation and verification status.
