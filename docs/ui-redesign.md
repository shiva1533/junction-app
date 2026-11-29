# Junction glass redesign

The existing React routes and data flows support this visual refresh. Vite compiles Tailwind v4 from `styles.css`. The theme and glass treatments sit alongside the existing discovery, room, and settings layout sheets.

## UI audit and implementation

| Screen | Original issue | Redesign and reusable parts | Responsive and functional checks |
| --- | --- | --- | --- |
| Shell and Discovery | Flat layers gave the hero, navigation, cards and controls similar visual weight | Amber create action, sage navigation, ambient hero with Junction’s audio artwork, consistent cover ratios, restrained card lift, and real online and voice counts. Reuses Logo, Button, JunctionCard and AccountMenu. | Four columns on wide desktops, three on medium desktops, two on tablets and larger phones, and one on narrow phones. Collapsible sidebar and safe-area mobile navigation. Catalog and ranking use existing data. |
| Account and guest entry | The split layout needed a more distinct form surface and quieter decoration | Frosted account card and dialogs, a sage serif accent and the existing abstract voice artwork. Reuses guest entry, registration, recovery, and existing form validation. | Single column on phones, split layout on desktop, native dialog focus and Escape behavior. |
| Junction room and voice | Flat surfaces made the participant grid, voice controls, and room information compete | Raised voice tiles with genuine speaking indicators, an elevated control bar, contextual settings, and a public-room link for inviting someone from the empty lounge. Reuses VoiceBoundary, RoomVoice, Disclosure and ScreenStage. | Right-side chat on desktop, collapsible chat on tablet, and dedicated chat on mobile. Screen sharing retains the theater view, fullscreen, audio controls, and Stop Sharing. |
| Live Chat and Messages | Conversation rows and chat text lacked clear grouping | Distinct sent and received bubbles, quiet timestamps, anchored composer, compact inbox rows, and the shared account menu. Reuses ChatPanel for Junction and private threads. | Draft and scroll state survive layout changes. Existing thread search, unread filters, reactions, replies, editing, moderation and read receipts use current integrations. |
| Friends and profiles | Full metadata and multiple controls made the Friends list dense | Compact avatar and presence rows, contextual profile and message actions, and detailed profiles for relationship management. Pending request and unblock controls remain accessible. | Friends, Requests and Blocked sit in one dialog. Online state comes from the existing privacy-aware response. |
| Create Room, My Rooms and moderation | A single crowded form put submission below the mobile fold and mixed destructive and ordinary settings | Room details, access and personalization groups, a live room preview, a persistent submit row, and distinct invite and moderation sections. Reuses existing form, modal and validation logic. | Full-height editor on phones with independent scrolling and a safe-area footer. Owner and moderator checks retain their existing authorization paths. |
| Account Settings and feedback | Secondary cards, settings navigation, and feedback used inconsistent elevations | Shared dialog surfaces, quieter settings cards, amber selections, red error notices, and a separate success color. Profile, Appearance, Notifications, and Recovery remain in one settings dialog. | Full-height settings on mobile. Light mode, saved accents, profile covers, chat patterns, seasonal decorations, and notification choices remain supported. |

Multiplayer games, Music Together, and virtual gifts are pending in the current repository. See [Phase 3 status](phase-3-status.md) for their implementation status.

## Design system

- `theme.css` contains dark and light tokens. The main dark colors are `#0b0f0d`, `#101612`, `#171c18`, and `#1d251f`. Amber `#e7a65b` marks primary actions, sage `#b5c99a` supports calmer and voice states, green `#82c99b` signals connection, and red `#e77f79` anchors errors and destructive actions.
- `glass.css` provides shared panels, cards, sidebars, dialogs, popovers, navigation and toolbars. Input and button states share the same tokens. Neutral dark glass uses 3.5%, 4.5%, and 6.5% white tints with restrained borders. Light mode uses independent readable colors.
- Interface typography uses Inter when installed, followed by Segoe UI and a system sans-serif. Georgia italic is reserved for editorial headlines. The spacing scale runs from 4 to 48 px, with 11 px control, 15 px card, and 20 px dialog radii.

## Rendering and accessibility

Blur is reserved for elevated controls, dialogs, menus, and the mobile dock. Large workspace surfaces and repeated cards use static CSS gradients. Nested popovers use opaque surfaces, and reduced-transparency preferences and unsupported browsers get solid fallbacks. Short transitions respect reduced motion. The design reuses original local artwork, native dialogs, visible focus states, and the existing lazy-loaded routes.

## Verification

The Chromium product fixtures exercise Discovery and the room at 360, 390, 430, 768, 1024, and 1440 px, plus a 320 px stress case. They cover chat state across layout changes, voice consent, public invitations, theater and stop-sharing controls with a fixture capture source, friend profiles, room form validation, and saved appearance preferences. Desktop and mobile renders were inspected. The compiled CSS was 16.74 kB gzip. Sampled dark and light text pairs measured between 5.49:1 and 14.35:1 contrast.

| Command | Result |
| --- | --- |
| `npm run typecheck` | Passed. |
| `npm run build` | Passed. Vite reported the existing entry-chunk size warning. |
| `npm test` | 47 passed. Eight MongoDB-backed cases skipped in the standard run. |
| `npm run test:presence` | Two passed. |
| `npm run e2e -- product screen-native` | 11 passed with the product and native-browser modes enabled. Native picker verification is desktop-only. |
| `npx vitest run tests/integration.spec.ts tests/account-settings.spec.ts` with a local test MongoDB URI | Blocked at database setup with `EACCES`. |
| `npm run e2e -- voice-mesh --project desktop` with browser mesh and screen-sharing modes enabled | Two cases timed out at ICE negotiation. End-to-end peer media remains unverified. |

See [Testing](testing.md) for the required environment settings. Physical-device rendering performance still needs measurement.
