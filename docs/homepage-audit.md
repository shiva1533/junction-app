# Junction homepage audit

The previous homepage offered account and Settings actions in multiple locations, repeated Friends and Messages, and showed both Explore and City Junctions for the same directory. Random and Shuffle both sampled the visible filtered list. Search matched a subset of the catalog fields, and Popular reused the same live presence signal as Trending. My Rooms listed only rooms created by the current user and left out their live participant counts and moderation role.

## Navigation and discovery

- Discover, Messages, Friends, My Rooms, and Favorites share a single primary navigation. It appears as a sidebar on desktop and along the bottom on smaller screens. Account entry sits in the top bar, where the avatar opens a public-profile preview and shortcuts to the existing settings sections. Sign-out asks for confirmation.
- The hero has one Create Room action. Anonymous users can choose a guest identity first. Discovery has one Join Random action. The room header has Shuffle Junction. Both use the same server selection logic, and Shuffle excludes the current room before attempting to leave it.
- One directory combines official and public community rooms. Search matches words across names, cities, category labels, topics, and descriptions after a 250 ms debounce. Category filters apply to the directory and the public recent-visits panel.
- The directory loads public catalog pages via the existing rooms endpoint using a stable slug cursor and displays 12 matches at a time. It refreshes the catalog periodically because homepage presence has no global Socket.IO stream. Friends and inbox queries reuse the existing socket invalidation events.
- Trending scores each eligible room as online identities plus twice its connected voice participants plus one point for recorded activity in the last 24 hours. A room needs a live signal or recorded recent activity to trend. Most Active sorts by online identities. Other sorts use confirmed voice counts, recorded activity, or actual creation dates. Ties use last activity, then slug. There is no historical Popular ranking.
- Favorites use the existing account profile API and update optimistically, then roll back on failure. Recent visits show up to four recorded visits that still appear in the public catalog. Friends shows the authenticated incoming pending count. Messages counts conversations with unread items from the existing accessible inbox response, which is capped at 60.
- My Rooms shows up to 25 owned or moderated rooms and their current status, occupancy and voice counts. Management opens the existing room tools. Owners can generate a shareable invite or confirm room closure. Private rooms remain outside the public catalog, and room admission still checks permissions and capacity after any selection.

The main implementation is in `discovery.tsx`, `discovery-ranking.ts`, and `discovery.css`. Existing room cards, settings, My Rooms and the in-room navigation were extended. The API adds cursor and capacity metadata, eligible random selection and role-aware My Rooms results. No database schema change was required.

## Acceptance matrix

PASS indicates a test, fixture, or direct implementation check. BLOCKED indicates a live path that needs the local stack.

| # | Criterion | Status and evidence |
| --- | --- | --- |
| 1 | One account menu | PASS. Single top-right trigger. |
| 2 | Settings via account menu | PASS. Desktop and mobile fixtures open Appearance and Settings from the menu. |
| 3 | Friends appears once | PASS. Discovery navigation assertion. |
| 4 | Messages appears once | PASS. Discovery navigation assertion. |
| 5 | Discover replaces Explore and City Junctions | PASS. Unified directory and navigation assertion. |
| 6 | Navigation destinations work | PASS. Fixture navigation and existing routes and dialogs. |
| 7 | Search uses backend data | PASS. Fixture search and catalog ranking tests. |
| 8 | Category filters work | PASS. Fixture and ranking tests. |
| 9 | Trending uses actual activity | PASS. Ranking tests exercise online, voice, and recency signals. |
| 10 | Recently Active uses real timestamps | PASS. Ranking tests check the time window. |
| 11 | Favorites persist | BLOCKED for live MongoDB. The fixture verifies the save, filter, and failure rollback. |
| 12 | Recent Visits work | PASS. Fixture uses recorded identity history. |
| 13 | Create Room opens the existing flow | PASS. Browser fixture exercises the existing modal. |
| 14 | Join Random works | BLOCKED for live MongoDB. Browser fixture verifies the server-selected guest destination. |
| 15 | Shuffle remains available inside rooms | PASS. Control is wired to the same random route with current-room exclusion. |
| 16 | Private rooms stay private | BLOCKED for live MongoDB. Existing public query restrictions are applied to the catalog and random selector. |
| 17 | Cards show accurate room information | PASS. Cards consume API counts and show full status from admission occupancy. |
| 18 | Desktop, tablet and mobile layout | PASS. Browser fixtures cover desktop, tablet width, and mobile. |
| 19 | No major horizontal overflow | PASS. Browser width assertions. |
| 20 | Authentication regression | PASS. Guest entry, account flows, and stale-cookie fixtures. Live database authentication remains blocked. |
| 21 | Chat regression | PASS. Browser socket fixture and unit checks. Live messaging remains blocked. |
| 22 | WebRTC voice regression | BLOCKED for a live stack. Existing voice unit and room layout checks run locally. |
| 23 | Room creation regression | BLOCKED for live persistence. The existing creation form passes browser fixture checks. |
| 24 | Production builds | PASS. `npm run build`. |
| 25 | TypeScript | PASS. `npm run typecheck`. |
| 26 | Applicable automated tests | PASS. Local unit, presence, and browser fixture suites. |

The MongoDB integration attempt stopped in setup with `EACCES 127.0.0.1:27017`. Run the live suite on an environment with access to a test instance. The production bundle still reports the existing Vite chunk-size warning.
