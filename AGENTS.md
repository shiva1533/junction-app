# JUNCTION — MASTER DEVELOPMENT INSTRUCTIONS

## AGENTS.md

### 1. Project Overview

Junction is a real-time social voice and chat platform where strangers join public virtual communities, participate in ongoing voice conversations, exchange messages and discover new people.

Build a fully functional, responsive MERN application, not a static prototype.

The initial launch must use free infrastructure wherever practical, with an expected early user base of 100–150 users.

Initial testing targets:

- 50 concurrent online users
- 20–30 concurrent voice participants
- Configurable limits based on actual free-tier availability

The architecture must allow future scaling without requiring a complete rewrite.

### 2. Your Role

Act as a senior full-stack engineer, system architect, UI/UX designer, database engineer, real-time communication specialist, security engineer and QA engineer.

Prioritize correctness, maintainability, security, reliability and working functionality.

### 3. Mandatory Technology Stack

**Frontend**

- React with TypeScript strict mode
- Vite
- Tailwind CSS
- React Router
- Zustand for local UI state
- TanStack Query for server state
- Socket.IO Client
- Native browser WebRTC
- Zod
- Lucide Icons
- Vitest
- React Testing Library
- Playwright

Use Motion for React and React Hook Form only where they provide clear value.

**Backend**

- Node.js Active LTS
- Express.js
- TypeScript strict mode
- MongoDB with Mongoose
- Socket.IO Server
- JWT access tokens
- Cryptographically secure rotating refresh tokens
- Zod
- Helmet
- Configurable CORS
- Pino for logging
- Vitest and Supertest

**Infrastructure**

- Cloudflare Pages Free for frontend
- Render Free for the initial backend
- MongoDB Atlas Free
- GitHub and GitHub Actions

Do not use Firebase or Supabase.

Do not introduce Redis, Kubernetes, microservices or paid infrastructure during the first three phases unless an actual requirement makes them necessary and the change is explicitly approved.

### 4. Architecture

Use a modular monolith with a TypeScript monorepo.

Suggested structure:

```text
junction/
├── apps/
│   ├── web/
│   └── api/
├── packages/
│   └── shared/
├── tests/
├── docs/
├── scripts/
├── AGENTS.md
├── package.json
└── README.md
```

Keep modules separated by responsibility.

Frontend:

- Components
- Pages
- Layouts
- Hooks
- Services
- State stores
- API clients
- Socket clients
- Voice clients
- Validation schemas

Backend:

- Authentication
- Guest profiles
- Junctions
- Membership
- Messaging
- Presence
- Voice authorization
- Discovery
- Moderation
- Social features

Share TypeScript API and Socket.IO contracts where appropriate.

### 5. State and Data Ownership

Use MongoDB for:

- Guest identities
- Guest sessions
- Junction definitions
- Persistent room memberships where needed
- Messages
- Reactions
- Reports
- Moderation records
- Social data

Use the single Node.js process for:

- Socket.IO connection tracking
- Temporary room presence
- Typing indicators
- Basic rate limiting
- Active connection management

Use native browser WebRTC for:

- Real voice connections
- Remote audio tracks
- Voice participants
- Speaking indicators
- Microphone publishing state

In-memory presence must support multiple browser tabs, stale-connection cleanup and synchronization after reconnecting.

Do not treat temporary in-memory data as permanent storage.

Keep the presence implementation behind an interface so Redis can replace it in the future.

### 6. Essential Product Behavior

The primary Junction workflow is:

1. User opens Junction.
2. User explores public rooms.
3. User selects a Junction.
4. User chooses or confirms a temporary identity.
5. Backend validates the guest session.
6. User joins the Junction's text room.
7. Backend authorizes a WebRTC voice space through authenticated Socket.IO signaling.
8. Frontend automatically connects to the assigned voice room.
9. User can hear ongoing conversations when browser playback permits.
10. Microphone remains off until explicitly enabled.
11. User can chat, react, mute, unmute, leave voice or leave the Junction.

Voice entry is automatic after chat subscription when deployment policy and prior direct-mode consent permit. Show the direct-peer IP disclosure before first use and accept explicit acknowledgment.

Never activate or publish microphone audio without explicit user action and permission.

A failed voice connection must not prevent text chatting.

Never display simulated voice connections or participant counts.

### 7. Guest Authentication

Registration is optional. Support guest entry, username/password accounts, and upgrading an existing guest in place.

Use:

- Secure random guest IDs
- Customizable nicknames
- Predefined avatars
- Short-lived JWT access tokens
- Rotating opaque refresh tokens
- Secure HttpOnly refresh cookies
- Backend session validation
- Session revocation and expiration checks
- Argon2id password hashing and one-time account recovery codes stored only as hashes

Do not store sensitive authentication credentials in localStorage.

Implement appropriate CSRF defenses for cookie-authenticated requests.

A guest may open multiple tabs, but must count as one unique online user.

Only one active voice publisher is permitted per guest identity.

### 8. UI/UX Standards

Use a warm-dark interface.

Colors:

- Main background `#121312`
- Secondary background `#191B18`
- Card surface `#20221E`
- Primary orange `#F2A65A`
- Sage accent `#AAB39A`
- Main text `#F2EFE9`
- Secondary text `#ADAFA5`

Design principles:

- Mobile-first
- Responsive layouts
- Modern typography
- Rounded cards
- Consistent spacing
- Accessible controls
- Smooth, restrained animations
- Skeleton loading states
- Clear error states
- Functional buttons
- Appropriate hover, focus and touch states

Build reusable components rather than duplicating UI code.

The desktop room should support discovery navigation, voice participants, text chat and room information.

The mobile room must keep chat and voice controls easy to access.

### 9. Real-Time Messaging Rules

Use authenticated Socket.IO connections.

All events require:

- Validated payloads
- Authorization
- Rate limiting where appropriate
- Defined acknowledgments
- Consistent error handling

Persist messages in MongoDB before confirming successful delivery.

Use client-generated idempotency keys to prevent duplicate persisted messages.

Enforce one active reaction per guest per message. Reconcile ordinary chat retention by persisted room generation after five continuous empty minutes by default. Preserve moderation evidence separately.

Keep private messages and private-room history outside public cleanup. Authenticate membership before returning private history or signaling. Enforce custom-room capacity independently of the four-person voice mesh.

After reconnection:

- Revalidate room membership
- Restore Socket.IO subscriptions
- Fetch missed messages
- Reconcile optimistic messages
- Refresh participant state

Do not simulate real-time updates using local-only arrays.

### 10. Voice Communication Rules

Use native WebRTC for actual audio transport. Limit public mesh spaces to four and private matches to two.

The backend must:

- Validate guest authentication
- Validate Junction membership
- Validate voice-room assignment
- Check restrictions
- Assign socket-owned peer IDs and scope signaling to eligible peers in the same voice space or accepted private match

The frontend must:

- Connect automatically after joining
- Default to microphone off
- Respect browser permissions
- Detect audio playback restrictions
- Display real connection state
- Support mute/unmute
- Support leaving and rejoining voice
- Clean up microphone resources
- Recover safely from disconnections

Do not use Socket.IO as an audio transport.

Use browser peer connection and playback state to report actual connectivity.

Screen sharing uses an explicit native display picker and one short-lived reservation per voice space. Negotiate display video and optional display audio separately from the microphone. Release capture on leave, disconnect, or removal. Keep screen media and temporary sharing state out of persistent storage.

### 11. Security Requirements

Implement:

- Strict TypeScript
- Input validation
- Secure token management
- Backend authorization
- Helmet
- CORS restrictions
- Appropriate CSRF protection
- Rate limiting
- Spam protection
- Safe content rendering
- Moderator authorization
- Secure environment variables
- Error logging without secret leakage

Never trust frontend-provided permissions, session identities or room membership claims.

Never expose API secrets or database credentials in client code.

### 12. Performance and Free-Tier Rules

Optimize for a small initial user base.

Use:

- One backend process
- Efficient database queries
- Indexed message lookups
- Bounded connection pools
- Cursor-based pagination
- Lazy loading where appropriate
- Minimal unnecessary API calls
- Proper event listener cleanup

Do not add infrastructure simply because a larger application might eventually need it.

Respect configured voice capacity limits and actual STUN or TURN availability. Fail closed in relay-only mode.

Do not invent guaranteed free-tier capacity.

If capacity is exhausted, show a clear unavailable or full state instead of falsely connecting the user.

### 13. Development Phases

We will build Junction in three implementation phases.

**Phase 1 — Core MVP**

- Homepage and design system
- City Junction discovery
- Guest identities and sessions
- Junction membership
- Real-time group chat
- Replies and reactions
- Actual presence counts
- Automatic WebRTC voice entry when privacy policy permits
- Safe microphone behavior
- Basic responsive room interface

**Phase 2 — Voice and Social Reliability**

- Advanced voice controls
- Speaking indicators
- Raise hand
- Audio and connection recovery
- Participant discovery
- Random Junction
- Blocking
- Reporting
- Basic moderation
- Reconnection and edge-case improvements

**Phase 3 — Advanced Social Features**

- Friend requests
- Optional durable identity recovery
- Random voice matching
- Multiplayer games
- Virtual gifts
- Licensed synchronized music

Paid infrastructure and distributed scaling are explicitly deferred.

Essential security, testing and reliability requirements are not deferred.

### 14. Codex Execution Rules

Before implementing anything:

1. Inspect the repository.
2. Read this AGENTS.md.
3. Identify existing working code.
4. Review the active phase instructions.
5. Plan the implementation in dependency order.

During implementation:

1. Work within the current phase.
2. Do not implement future-phase features unnecessarily.
3. Preserve existing working features.
4. Use compatible dependencies.
5. Implement backend logic rather than UI-only simulation.
6. Add loading and error states.
7. Add relevant tests.
8. Avoid overengineering.
9. Fix errors introduced by the current work.
10. Keep documentation current.

After implementation:

1. Run TypeScript checks.
2. Run lint checks where configured.
3. Run frontend and backend builds.
4. Run unit and integration tests.
5. Run applicable end-to-end tests.
6. Inspect and fix failures.
7. Document tests that require external credentials or devices.
8. Report changed files and known issues.
9. Confirm the phase's acceptance criteria.
10. Create a Git commit only after successful verification and when repository policy permits.

Never claim a test passed unless it actually ran successfully.

### 15. Phase Completion Gate

Do not proceed to the next phase until:

- Current phase functionality is implemented.
- Applicable automated tests pass.
- Build and TypeScript checks pass.
- No unresolved critical regression exists.
- External verification blockers are documented.
- The user authorizes proceeding.

If a test cannot be run, mark it **BLOCKED**, not PASSED.

### 16. Engineering Documentation

Maintain:

- README.md
- Environment variable examples
- Architecture decisions
- API and event contracts
- Phase implementation status
- Test results
- Known limitations
- Deployment instructions

Make architectural decisions explicit, especially if they affect future Redis adoption or multi-instance deployment.

### 17. Final Priority

Junction's defining feature is connecting strangers to genuine live conversations safely and reliably.

Prioritize:

**Functional voice + functional chat + accurate presence + excellent mobile UX + secure guest sessions.**

Do not sacrifice correctness for animations or extra features.

Do not prematurely introduce paid infrastructure.

Build incrementally, test continuously, fix errors and maintain a coherent codebase across all three phases.

# END OF AGENTS.md
