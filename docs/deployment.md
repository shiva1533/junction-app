# Deployment

Use Cloudflare Pages for Vite assets, one Render web service for Express and Socket.IO, and MongoDB Atlas for persistence. Use the Node version in .nvmrc on both app hosts. Free-tier quotas depend on the hosts and workload.

- Cloudflare Pages builds from the root with `npm ci --include=dev && npm run build -w @junction/shared && npm run build -w @junction/web`. Publish `apps/web/dist` and set `VITE_API_URL` to the API HTTPS origin.
- Render builds from the root with `npm ci --include=dev && npm run build -w @junction/shared && npm run build -w @junction/api` and starts with `npm run start -w @junction/api`. Configure `NODE_ENV=production`, `MONGODB_URI`, `JWT_SECRET`, `WEB_ORIGINS` and `TRUST_PROXY` for the proxy topology. Render supplies `PORT`. Use `/api/v1/health/ready` for readiness.
- Prefer the same HTTPS site for the frontend and API. Verify session recovery and WebSocket upgrades on the deployment. Cross-site refresh cookies may be blocked by browsers.

The build needs development dependencies for TypeScript declarations and Vite. npm omits them by default when `NODE_ENV` is `production`. Keep production mode and explicitly include development dependencies during the install step. A Render build that reports `TS7016` for Express, `cookie-parser`, or `jsonwebtoken` should use the Render build command above.

| API environment variable | Behavior |
| --- | --- |
| WEBRTC_ICE_MODE | all for acknowledged direct mode, relay for TURN-only, disabled for chat-only. Defaults to all in development and disabled in production. |
| WEBRTC_STUN_URLS | Comma-separated stun: or stuns: URLs. Empty by default. |
| WEBRTC_TURN_URLS | Comma-separated turn: or turns: URLs. Optional transport parameter accepts udp or tcp. |
| WEBRTC_TURN_SECRET | Server-only TURN REST shared secret of at least 32 characters. Must match the TURN server. |
| WEBRTC_MAX_PEERS_PER_ROOM | 2–4, default 4. Hard mesh ceiling of 4. |
| WEBRTC_MAX_SPACES_PER_JUNCTION | 1–16, default 4. |
| WEBRTC_MAX_PARTICIPANTS | Deployment-wide limit across spaces and matches, default 32. |
| WEBRTC_CONNECTION_TIMEOUT_MS | Reservation and per-peer connection timeout, default 15000. |
| WEBRTC_AUDIO_BITRATE_BPS | Requested per-sender audio ceiling, default 20000. Supported range 16000–24000. |
| WEBRTC_REACTION_COOLDOWN_MS | Minimum time between quick voice reactions for one guest. Defaults to 1000, with a supported range of 500–10000 milliseconds. |
| MODERATOR_GUEST_IDS | Comma-separated guest UUIDs allowed to review reports and restrict voice access. Empty by default. |
| ROOM_EMPTY_RETENTION_MS | Continuous time without active room participants before public chat is eligible for cleanup. Default 300000. |
| ROOM_CREATIONS_PER_DAY | Custom room creations per identity in a rolling 24 hours. Default 5. |
| CUSTOM_ROOM_IDLE_MS | Continuous empty time before a custom room expires. Default 86400000. |

Use HTTPS and secure WebSockets for deployed media and signaling. Provide a TURN service before enabling relay-only voice. For direct mode in production, configure TURN as a fallback for networks that cannot connect directly. Offer both UDP and a reachable TLS-over-TCP endpoint on port 443 where your TURN service supports them. Verify actual relay use and available transfer capacity. Retire obsolete provider variables in the hosting dashboard when deploying this version.

[Network privacy](webrtc-privacy.md) · [Verification](testing.md)
