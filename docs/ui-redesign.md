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
