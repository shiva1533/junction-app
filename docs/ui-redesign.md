# Junction responsive purple redesign

The redesign follows Updates(1).txt. The original interface already had shared React Router routes, accessible UI primitives, responsive grids and real-time room controls. The warm dark palette, tinted overlays and gradients made navigation, surfaces and actions compete. The new design uses opaque surfaces, distinct hierarchy, and a consistent purple brand across the same application.

## Theme and preferences

Light Purple defaults to a `#FCFBFF` canvas, white panels, `#7029D9` actions and `#F3ECFF` selected surfaces. Dark Purple uses a `#0F0D18` canvas, `#1D182B` cards and a soft `#A78BFA` primary action. `apps/web/src/theme.css` is the source for component colors, focus, danger, surface and spacing tokens.

Appearance still stores `Light` or `Dark` through the existing API. New or unset preferences use Light and Violet. Existing explicit modes, accents, chat patterns, seasonal settings and personal card themes keep their saved values. Custom accents color supporting controls and personal touches. Primary actions use the brand purple. The browser applies the last saved appearance before the first render while restoring the session. The server profile takes precedence after recovery.

Inter uses the upstream variable font with a system fallback. The original headphone illustration is a 540 px WebP at approximately 30 KiB. City artwork uses the existing assets and room data.

## Updated screens

| Screen | Redesign |
| --- | --- |
| Shell and account entry | Purple waveform identity, compact community indicator, optional guest entry, shared modal styling and a responsive sign-in layout. The mobile dock remains on Discover, the Messages list, Friends and My Rooms. |
| Discover | Explore Rooms hero, one primary Join Random action, secondary creation action, catalog-driven category chips, public room total and minimal room cards. Search, favorites, trending, activity and sort continue using the live catalog. |
| Junction room | Violet surfaces, a more readable small-screen header, purple speaking highlights, a flexible participant area and an elevated toolbar. The existing Explorer, consent flow, reactions, invites, screen sharing and exit behavior are reused. |
| Live Chat and Messages | Purple sent bubbles, neutral received bubbles, clearer selected conversations and an icon-based conversation notification control. Chat retains its desktop panel and focused mobile layout. |
| Friends, room management and settings | Shared opaque cards, lighter separators, consistent alerts and accessible theme swatches. Existing room creation, validation, moderation, friendship and account actions retain their authorization. |
| Social activities | Private matchmaking uses the new surfaces. Games, synchronized music and gifts have no implemented screens in this checkout. |

## Verification

Desktop Chrome and Pixel 7 emulation exercise 360, 375, 390, 414, 430, 768, 1024, 1280, 1440 and 1920 px, with 320 px stress checks. Fixtures cover navigation and category filtering, guest entry, favorites, room forms, voice consent and simulated room signaling, screen-sharing controls, chat, private alerts, switching rooms and appearance settings.

See [testing](testing.md) for the environment flags. Browser fixtures verify the application UI and the native Chromium test verifies local tab capture. Live peer audio and display sharing require a working ICE path. Physical mobile checks require real devices.

| Command | Result |
| --- | --- |
| `npm run typecheck` and `npm run build` | Passed. The existing entry-chunk size warning remains. |
| `npm test` and `npm run test:presence` | 48 Vitest and two presence tests passed. The standard run skips eight MongoDB-backed cases. |
| `npm run e2e -- product screen-native --timeout=45000` | 11 passed, with one intentional mobile skip for the native desktop capture test. Light Discover, Dark voice room and Appearance screenshots were reviewed. |
| `npx vitest run tests/integration.spec.ts tests/account-settings.spec.ts` with `TEST_MONGODB_URI` | Blocked during setup by `EACCES` connecting to the local MongoDB port. |
| `npm run e2e -- voice-mesh --project desktop` with mesh and screen-sharing checks enabled | Both cases timed out at ICE negotiation, reproducing the earlier result. |

Sampled main text, secondary text and primary-action pairs measured 5.92:1 to 17.20:1. The search and composer borders measured 3.10:1 or better against their intended control surfaces. The production build reports 17.76 kB gzipped CSS and 159.99 kB gzipped entry JavaScript, each about 0.2 kB above the baseline.

## Compact Discover and persistent voice update

Discover now has an open hero, one search field with a compact mobile sort selector, and horizontal cards with small city or room thumbnails. The mobile list uses one column. The catalog uses two columns from 768 px and three from 1240 px, with a 1280 px maximum content width. Card details remain accessible from the titles. Card stars save favorites, and the Discover account menu opens the saved list. Category browsing remains available in the in-room Explorer.

Room cards display the existing live online and voice counts. The public catalog has no separate total-members field. A zero voice count is displayed as zero, and unavailable voice is labeled separately. The 48 KiB Latin Inter font is served locally with a system fallback for uncovered characters and its bundled SIL Open Font License.

The bottom dock retains Discover, Messages, Friends and My Rooms. The mini player sits above it while voice is active and provides controls for the original WebRTC engine. See [voice lifecycle](webrtc-architecture.md#browsing-with-junction-voice-active).

The live browser check also found two existing schema validation mismatches. Empty room descriptions now match the room creation form's optional field. Reply pointers allow an empty stored snapshot because the server resolves visible reply text from the original message and honors deletion.

| Verification | Result |
| --- | --- |
| Node 26 typecheck and production build | Passed |
| Standard Vitest and presence suites | 48 Vitest and 2 presence tests passed |
| Chromium product fixtures | Desktop and Pixel 7 emulation check track state, single socket and peer admission, dock positioning, denied switches, search, sort and existing features at widths from 320 to 1920 px |
| Browser against Express, Socket.IO and MongoDB | Desktop chat, reactions, replies and reload passed. The persistent reservation, live catalog count, room creation and random join passed on desktop and Pixel 7 emulation. Tests use browser-provided synthetic microphone input. |
| Full MongoDB Vitest run | 53 passed and 3 failed. A separate checkout of the starting revision reproduced the same optional-photo serialization assertion and two guest-creation rate-limit failures. |
| Multi-peer media and native picker | The direct audio mesh and remote screen tests timed out negotiating ICE. The available headless Chromium could not open the native picker. Physical mobile and cross-network media remain unverified. |

## Shared typography and city landmarks

Discover and voice-room headings use Inter, with a smaller title in the compact room header. The mobile voice previews use the default Light Purple appearance, and the browser regression check confirms that selecting Dark Purple changes the palette while preserving type sizes.

The eight Junctions use original generated landmark illustrations served as 320 px WebP thumbnails. Hyderabad uses Charminar, Bangalore uses Vidhana Soudha, Chennai uses Kapaleeshwarar Temple, Mumbai uses the Gateway of India, Delhi uses India Gate, Kolkata uses Victoria Memorial, Pune uses Shaniwar Wada, and Vizag uses Kailasagiri. The client resolves existing city image URLs across Discovery, Explorer and room previews. Custom covers retain their existing URLs.

## Compact room rosters and chat alerts

Discovery cards use 15–16px room titles, 13px descriptions and 12px counts, with up to three avatar illustrations from the live public catalog. The preview includes avatar choices only, and protected rooms omit them. Explore Junctions reuses these cards in a scrollable dialog, with the current room highlighted and search and filters available above the list.

Inside a Junction, compact cards group people who have joined shared voice above people who are still in the room outside shared voice. Muting keeps a participant in voice. People in another shared voice space have a separate status, and private matches are excluded from the shared roster.

While a Junction is open, incoming room messages from other participants use the in-app message popup. Selecting the popup opens the room chat. Previews follow account settings, and Do Not Disturb suppresses the alert.
