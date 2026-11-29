# Account settings

Account settings is a modal on desktop and a full-screen dialog on phones. It opens from discovery, a Junction room or Messages without navigating away from the current conversation.

| Section | Behavior |
| --- | --- |
| Profile | Edit the display name, bio, illustrated avatar, card colors and cover. Guests retain their existing nickname validation. Registered accounts use separate usernames with a 14-day cooldown and current-password confirmation. |
| Appearance | Light Purple is the default and Dark Purple is available in the same theme picker. Eight accent palettes, four chat patterns and optional seasonal decorations remain available. Existing saved choices are applied on account recovery. |
| Notifications | Friend, private message, group message and Junction activity preferences control in-app alerts and optional sound. Do Not Disturb pauses optional alerts. Show message previews controls whether eligible in-room alerts include message text. Use the mute action in an individual conversation to silence its alerts. The room's activity control updates the account-wide Junction activity preference. |
| Recovery | Guests see their expiration and can upgrade in place. Registered users can change their password, see active session dates and sign out their other sessions. The one-time recovery code is the recovery method. Email reset is unavailable. |

The desktop permission prompt requires an explicit click. Alerts are sent while Junction has a connected browser tab. Sound depends on browser audio activation. Game and gift alerts are shown as unavailable until those features exist.

Direct and private group messages show floating alerts in the foreground Junction room. The client groups by conversation and opening an alert keeps the original room connected. Existing opt-in background desktop notifications use generic message labels. The in-room alert feature adds no browser push subscription.

The browser center-crops JPG, PNG or WebP to 256 × 256 for avatars and 640 × 240 for covers. The API accepts only the exact length of RGB pixel buffers and encodes its own PNG without user-supplied metadata. MongoDB stores bytes in the separate `profileimages` collection. Identity records store only references. The API serves current images for active identities. Replaced images are removed, and a bounded background sweep handles orphaned images and expired guests. The configured MongoDB deployment needs room for the stored images, with no additional storage service or credentials.

Public profile updates refresh the participant and voice rosters, visible message senders and authorized social and conversation views. Historical messages keep a sender snapshot for fallback when an identity is no longer active. Preferences and session metadata are available only through the user's authenticated API. Feedback is stored in MongoDB with a 90-day expiration.

## Verification

- Run `npm run typecheck`, `npm run build`, `npm test` and `npm run test:presence`.
- Set `TEST_PRODUCT_UI=1` and run `npm run e2e -- product` after building. This uses fixture endpoints and tests the desktop and mobile settings flows, including notifications and photo input.
- Set `TEST_MONGODB_URI` to a test MongoDB server and run `npx vitest run tests/account-settings.spec.ts tests/integration.spec.ts` for persistence, authenticated sockets, username conflicts, revocation and password rotation. **Blocked in this workspace** by a loopback connection permission error.
- Verify desktop notification permission and delivery with the browser and operating system intended for deployment.
