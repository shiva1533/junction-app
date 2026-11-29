# Screen sharing

Use **Share Screen** in a Junction voice space or accepted direct call. Capture is available on browsers that expose the native display picker. That picker controls whether a tab, a window, or the entire display is available. **Share Audio** requests display audio. A missing audio track leaves video sharing available. The local preview has no audio playback. Viewers choose whether to play shared audio, independently of the voice speaker setting.

The screen stage shows the presenter and active status. **Theater** expands it in place, and **Fullscreen** opens fullscreen when available. On phones, the Junction toolbar switches between the stage and **Chat**. Presenters can stop sharing from the toolbar while chat is open. In direct calls, the stage has its own chat toggle.

## Media and coordination

- The browser requests a maximum of 720p and 12 fps by default. Low bandwidth requests up to 480p and 8 fps. Junction also requests a sender bitrate ceiling where supported.
- Paired screen-capable clients negotiate a microphone transceiver, a display video transceiver and a separate display audio transceiver. Attaching or removing display tracks keeps microphone publishing independent. Older clients keep the audio-only layout.
- One authorized participant can reserve the display slot per voice space. A pending reservation expires after 90 seconds. Server checks use the authenticated socket, its ready peer ID, room membership and moderation restrictions.
- Capture starts from a click to satisfy the native picker. Reservation runs alongside the picker. Junction attaches outbound tracks only after the server acknowledges the selected media. Late joiners receive scoped presenter metadata and the current capture tracks.
- Stopping from Junction, ending the display track in the browser, leaving voice, disconnecting or being removed stops local tracks and releases sharing state. Sharing does not restart automatically after reconnect.
- Display media travels over encrypted WebRTC. Socket.IO carries signaling and presenter metadata. Junction does not record or persist screen media. The direct-peer IP disclosure still applies.
- The stage reports sampled screen RTP from browser statistics when available. In mesh mode, the presenter sends a separate stream to each connected viewer. Display bitrate depends on the source, browser and network.

## Verification

Run `npm run typecheck`, `npm run build`, `npm test` and `npm run test:presence`.

```powershell
$env:TEST_SCREEN_NATIVE = '1'
npm run e2e -- --project=desktop screen-native
$env:TEST_SCREEN_SHARE = '1'
npm run e2e -- --project=desktop voice-mesh --grep 'screen video'
```

Set `TEST_CHROMIUM_EXECUTABLE` to the path of an installed compatible Chrome if the Playwright browser is unavailable. The native case auto-selects a named tab with Chromium's test switch. The independent-client RTP case uses generated canvas frames and a display audio tone at the picker boundary, then sends them through real WebRTC.

| Check | Result |
| --- | --- |
| Production build and TypeScript | PASS. The existing Vite main bundle size warning remains. |
| Vitest and presence | PASS. 40 Vitest cases and two presence cases, including reservation, cleanup, capture coordination and stage controls. |
| Native Chromium tab capture | PASS. Auto-selection returned a live display video track. |
| Independent Chromium clients | RTP delivery unverified. The presenter obtained screen video and display audio, and the clients exchanged offers, answers and ICE candidates. The test timed out in ICE before the viewer received media. |
| MongoDB-backed Socket.IO integration | BLOCKED. Local MongoDB returned a connection permission error before the cases could run. |

Verify the interactive tab, window and entire-display choices, platform-specific tab or system audio, native Stop Sharing, and physical mobile playback on the intended deployment.
