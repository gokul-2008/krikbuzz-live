# Krikbuzz Live

**AI-Powered Real-Time Cricket Match Centre** — built for **India AI Open 2026 (Round 2)**.

Krikbuzz Live is a mobile-first live cricket match centre combining an automated transactional ball-by-ball cricket engine, native WebSocket streaming with missed-ball replay, real-time over predictions and leaderboard, AI-moderated fan chat, and Gemini-powered commentary and grounded match Q&A.

---

## Live Demo

- **Frontend (Vercel):** https://krikbuzz-live-1xfk.vercel.app/
- **Backend Health (Render):** https://krikbuzz-live-api-kedk.onrender.com/api/health

> **Note:** On Render's starter/free tier, an idle backend instance may take a few seconds to wake up on the first request.

---

## Problem Statement & Solution

### Problem
Live sports applications often suffer from:
- Dropped WebSocket connections on mobile networks that silently lose deliveries or show stale scores.
- Race conditions between ball scoring, sequence allocation, and live fan predictions.
- Unmoderated fan chat spam and ungrounded AI assistants that hallucinate player statistics.

### Solution
Krikbuzz Live solves these with:
- **Transactional Scoring & Sequence Replay:** Every delivery is committed in a MongoDB replica-set transaction with a strictly increasing `seq` per match. Reconnecting clients pass `since=<lastContiguousSeq>` to replay missed balls in order before draining buffered live events.
- **Race-Safe Over Predictions:** Prediction submission and over-start locking (`startedOver`) coordinate through a shared atomic write on the `Match` document inside MongoDB transactions.
- **Quota-Aware, Grounded Gemini AI:** High-impact deliveries trigger selective Gemini commentary with deterministic fallback and `429` cooldown, fan chat enforces rate limiting and AI + local moderation (`HTTP 422`), and Ask-the-Match answers strictly from persisted `Match` and `Ball` data.

---

## Key Features (M1–M7)

| Module | Capabilities |
| :--- | :--- |
| **M1 — Authentication & Roles** | Public `FAN` signup & login with `bcryptjs` (12 rounds) and `HS256` JWTs; public signup never grants `ADMIN`. Admin simulation routes enforce fresh MongoDB-backed role verification (`requireFreshRole('ADMIN')`), and initial admins are provisioned via a dedicated CLI (`seedAdmin.ts`). |
| **M2 — Live Feed & Scoring** | Deterministic cricket scoring engine supporting legal balls, wides, no-balls (with batter runs/byes/leg-byes), byes, leg-byes, wickets, overs, run rate, innings transitions, and an automatic `2500ms` demo match simulator (`matchId: "demo"`) that cycles indefinitely while preserving historical `lastSeq`. |
| **M3 — Real-Time WebSocket** | Native `ws` server at `/ws?matchId=demo&since=<seq>` with pre-replay client buffering, ascending sequence replay, out-of-order holdback + bounded gap recovery, `15s` `ping`/`pong` heartbeat, and browser `offline`/`online` immediate reconnection. |
| **M4 — Predictions & Leaderboard** | Fans predict the next unstarted over's run bucket (`0-5`, `6-10`, `11+`) before the first ball (including wides/no-balls) locks it. Scored automatically at over completion (`10` pts exact, `3` pts adjacent, `0` pts miss) with competition-ranked match leaderboard and startup/periodic reconciliation. |
| **M5 — Fan Chat** | Match-specific persistent chat with cursor-based history pagination (`GET /api/matches/:id/chat`), real-time WebSocket delivery, sliding-window rate limiting (**5 messages per 10 seconds**, `HTTP 429` + `Retry-After`), and moderation (`HTTP 422` without persistence or broadcast). |
| **M6 — AI Features** | Selective Gemini ball commentary with deterministic fallback (`GEMINI` / `FALLBACK`), AI + local fallback chat moderation, and grounded **Ask-the-Match** (`POST /api/matches/:id/ask`) returning `{ answer, matchId, lastSeq, currentInnings, scoreboard }`. |
| **M7 — Product Quality** | Mobile-first dark sports dashboard with responsive 5-tab mobile navigation (`All`, `Feed`, `Predict`, `Chat`, `Ask AI`), keyboard tab navigation (`ArrowLeft`, `ArrowRight`, `Home`, `End`), `aria-label`ed inputs/controls, and loading/empty/retryable-error states. |

### Bonus & Advanced Capabilities

- **Structural Match Centre Analytics (`OverStrip.tsx`, `InningsAnalysis.tsx`, `matchAnalytics.ts`):** Interactive innings **Over Strip** integrated into the scoreboard (highlighting played, current, wicket, and next predictable overs), **Innings Analysis** charts (**Runs/Over**, **Worm**, and **Wickets** timeline with scoreboard validation and partial-history guards), and over-grouped `CommentaryFeed` with demo-cycle isolation (`mergeAndIsolateCycleBalls`).
- **PWA & Offline Scorecard (`sw.js`, `manifest.webmanifest`, `offlineScoreboardCache.ts`):** Installable Progressive Web App that caches the app shell (network-first navigation, cache-first static assets, never caching `/api/*`, `/ws*`, or `Authorization` requests) and persists only public `{ match, scoreboard, balls, cachedAt }` snapshots for offline viewing with a stale-cache indicator.
- **Wicket Web Push Notifications (`WicketAlertsButton.tsx`, `pushService.ts`, `pushController.ts`):** Opt-in Web Push alerts for authenticated fans using VAPID keys, strict push-provider hostname allowlisting + SSRF validation, atomic per-wicket idempotency (`matchId` + `seq`), and automatic `404`/`410` expired-subscription cleanup.
- **Voice Ask the Match (`useSpeechControls.ts`, `AskMatchPanel.tsx`):** Browser `SpeechRecognition` / `webkitSpeechRecognition` (`en-IN`, one-shot, editable before submit) and optional `speechSynthesis` Read Aloud toggle with accessible fallbacks. Read Aloud prefers an `en-IN` voice, falls back to another available English voice and then to the browser's default voice, and surfaces speech playback errors to the user.

---

## AI Features & Safeguards

1. **Selective Gemini Commentary & Deterministic Fallback (`commentaryService.ts`, `geminiService.ts`)**
   - Gemini is called selectively for high-impact events (wickets, boundaries `4`/`6`, end-of-over, opening delivery `0.1`, `INNINGS_BREAK`/`COMPLETED`), capped at `MAX_CONCURRENT_COMMENTARY_REQUESTS = 2` with a `15000ms` `AbortController` timeout.
   - Ordinary deliveries and any Gemini timeout, API error, or `HTTP 429` quota cooldown (`GEMINI_COMMENTARY_COOLDOWN_MS`, default `60000ms`) automatically persist and broadcast deterministic `FALLBACK` commentary.
   - Commentary runs asynchronously **after** ball commit and WebSocket broadcast, so AI latency or failures never block live scoring.
2. **Grounded Ask-the-Match (`askService.ts`, `geminiService.ts`)**
   - Analyzes the live `Match` scoreboard and up to `300` persisted `Ball` documents from the current demo cycle (`seq > cycleStartSeq`).
   - System instructions treat the `Match` scoreboard (`inningsScoreboard`) as authoritative and treat fan questions strictly as untrusted JSON data to mitigate prompt injection.
   - Questions about untracked positions (current striker, non-striker, current bowler) or matches with insufficient data are explicitly refused rather than fabricated. If Gemini is unavailable, a verified scoreboard fallback is returned.
3. **Chat Moderation & Rate Limiting (`chatService.ts`, `rateLimit.ts`, `geminiService.ts`)**
   - Every message passes through conservative local blocklist rules (covering severe profanity, threats, slurs, and targeted personal harassment) and Gemini classification (`APPROVED` / `REJECTED`).
   - Empty or unparseable Gemini moderation responses reject conservatively, and rejected messages return **`HTTP 422`** without saving to MongoDB or broadcasting over WebSocket.
   - `SlidingWindowRateLimiter` enforces **5 messages per 10 seconds** per authenticated user per match (`HTTP 429` with `Retry-After`).

---

## System Architecture

```mermaid
flowchart LR
  User["Mobile / Desktop Browser - React + Vite + Tailwind (Vercel)"]

  subgraph Backend["Persistent Node.js Backend (Render - Single Instance)"]
    API["Express 5 REST API (Auth, Matches, Predictions, Chat, Ask, Push, Admin)"]
    WS["Native WebSocket Hub (/ws: Replay, Buffering, Heartbeat)"]
    Sim["Demo Match Simulator (2500ms Tick Loop)"]
    Limit["In-Memory Rate Limiter and Commentary Cooldown"]
  end

  DB[("MongoDB Atlas (Replica Set Transactions: User, Match, Ball, Prediction, Commentary, ChatMessage)")]
  AI["Google Gemini API (@google/genai)"]

  User -- "HTTPS REST (Bearer JWT)" --> API
  User <-- "WSS Live Stream (since=seq)" --> WS
  API --> Limit
  API --> DB
  API --> AI
  Sim -- "recordBall() Transaction" --> DB
  Sim -- "Post-Commit Broadcast" --> WS
  Sim -- "Async Selective Commentary" --> AI
```

---

## Technology Stack

- **Frontend:** React 19, Vite 8, TypeScript, Tailwind CSS v4 (`@tailwindcss/vite`), `lucide-react`
- **Backend:** Node.js, Express 5, TypeScript (`NodeNext` ESM), native WebSocket (`ws`), `web-push`
- **Database:** MongoDB Atlas, Mongoose 9 (multi-document transactions + compound unique indexes)
- **AI:** Google Gemini API (`@google/genai`, configurable `GEMINI_MODEL`, default `gemini-3.5-flash-lite`)
- **Security & Validation:** `jsonwebtoken` (`HS256`), `bcryptjs` (12 rounds), `zod`, `cors`
- **Testing & Quality:** Vitest, Supertest, Testing Library (JSDOM), Playwright, ESLint
- **Deployment Targets:** Vercel (frontend) & Render (single persistent Node.js web service)

---

## Repository Structure

```text
krikbuzz-live/
├── client/                     # React + Vite + Tailwind frontend workspace
│   ├── e2e/                    # Playwright browser tests
│   ├── public/                 # PWA manifest, icons, and service worker (sw.js)
│   ├── src/
│   │   ├── components/         # Scoreboard, OverStrip, InningsAnalysis, Commentary, Prediction, Leaderboard, Chat, Ask AI, WicketAlertsButton, Admin
│   │   ├── config/             # Frontend API/WS base URL resolution
│   │   ├── context/            # AuthContext (JWT session state)
│   │   ├── hooks/              # useMatchStream, matchStreamReducer, useInningsBalls, useSpeechControls
│   │   ├── pages/              # MatchCentrePage
│   │   ├── services/           # Typed REST API clients (including pushApi)
│   │   ├── types/              # Shared frontend API/WS types
│   │   └── utils/              # Cricket, prediction, matchAnalytics & offlineScoreboardCache helpers
│   ├── tests/                  # Vitest + Testing Library unit/component tests
│   ├── playwright.config.ts
│   ├── vercel.json             # Vercel SPA routing & /sw.js Cache-Control config
│   └── vite.config.ts          # Dev proxy (/api -> :4000, /ws -> ws://:4000)
├── server/                     # Express + ws + Mongoose backend workspace
│   ├── src/
│   │   ├── config/             # Root .env loader (dotenv + Zod) & MongoDB connection
│   │   ├── controllers/        # Auth, Match, Prediction, Chat, Ask, Push handlers
│   │   ├── middleware/         # JWT auth, fresh DB role check, sliding-window rate limiter
│   │   ├── models/             # User, Match, Ball, Prediction, Commentary, ChatMessage, PushSubscription, WicketNotification
│   │   ├── routes/             # /api/auth and /api/matches routers
│   │   ├── scripts/            # seedAdmin.ts CLI for safe ADMIN provisioning
│   │   ├── services/           # Scoring, Match, Prediction, Chat, Commentary, Ask, Push, Gemini
│   │   ├── simulator/          # MatchSimulator (2500ms demo loop)
│   │   ├── utils/              # bcrypt & HS256 JWT helpers
│   │   ├── websocket/          # LiveHub (/ws replay, ordering, gap recovery, heartbeat)
│   │   ├── app.ts              # Express app factory
│   │   └── index.ts            # Server startup, index init, reconciliation, graceful shutdown
│   └── tests/                  # Vitest + Supertest backend tests
├── .env.example                # Environment template (placeholders only)
├── package.json                # npm workspaces root scripts
└── render.yaml                 # Render single-instance deployment blueprint
```

---

## REST API & WebSocket Overview

### REST Endpoints

| Method & Path | Auth | Description |
| :--- | :--- | :--- |
| `GET /api/health` | Public | Health check returning `200 { "status": "ok" }` (independent of DB/AI) |
| `POST /api/auth/signup` | Public | Registers a `FAN` account and returns `{ token, user }` |
| `POST /api/auth/login` | Public | Authenticates credentials and returns `{ token, user }` |
| `GET /api/matches` | Public | Lists matches with current innings and computed scoreboard |
| `GET /api/matches/:id/balls?since=<seq>&limit=<n>` | Public | Returns persisted balls with `seq > since` in ascending order (`limit` 1–500) |
| `POST /api/matches/:id/predictions` | `Bearer JWT` | Submits `{ innings, over, bucket }` for the next unstarted over (`201`, `400`, `409`) |
| `GET /api/matches/:id/leaderboard` | Public | Returns competition-ranked leaderboard of users with `SCORED` predictions |
| `GET /api/matches/:id/chat?limit=<n>&before=<id>` | Public | Returns chronological approved chat history with cursor pagination |
| `POST /api/matches/:id/chat` | `Bearer JWT` | Moderates and posts `{ text }` (`201`, `422` rejected, `429` rate limit) |
| `POST /api/matches/:id/ask` | `Bearer JWT` | Grounded Q&A `{ question }` returning `{ answer, matchId, lastSeq, currentInnings, scoreboard }` (rate-limited to 10 requests per 60 seconds; exceeding the limit returns `HTTP 429`) |
| `GET /api/matches/:id/push/vapid-key` | Public | Returns `{ configured, publicKey }` for Web Push subscription setup |
| `POST /api/matches/:id/push/subscribe` | `Bearer JWT` (`FAN` / `ADMIN`) | Validates & stores a browser Web Push subscription (`201`, `400`, `404`, `409`, `429`, `503`) |
| `POST /api/matches/:id/push/unsubscribe` | `Bearer JWT` | Removes the user's Web Push subscription for the given endpoint (`200`, `400`) |
| `POST /api/matches/:id/simulate` | `ADMIN` (DB-checked) | Starts or stops demo simulation (`{ action: "start" \| "stop" }`) |

### WebSocket Stream (`WS /ws?matchId=demo&since=<seq>`)

- Public read-only spectator connection (optional `token` validated if supplied; client writes are rejected).
- **Incoming server events:**
  - `ball`: `{ type: "ball", seq, matchId, ball, scoreboard }`
  - `commentary`: `{ type: "commentary", seq, matchId, commentary }`
  - `chat`: `{ type: "chat", matchId, message }`
  - `error`: `{ type: "error", error }`

---

## Local Installation & Setup

### Prerequisites
- **Node.js** (v20+ recommended) and **npm**
- **MongoDB Atlas** cluster (or local MongoDB configured as a **replica set** — required for multi-document transactions in `recordBall()` and `submitPrediction()`)
- **Google Gemini API key** (optional for local dev; deterministic fallbacks activate automatically when omitted)

### Steps

1. **Install workspace dependencies:**
   ```bash
   npm install
   ```

2. **Create root `.env` from template:**
   ```bash
   cp .env.example .env
   ```
   Populate `MONGODB_URI`, `JWT_SECRET` (at least 32 random characters), and optionally `GEMINI_API_KEY` in root `.env`.

3. **Run frontend and backend concurrently:**
   ```bash
   npm run dev
   ```
   - Frontend: `http://localhost:5173` (Vite proxies `/api` and `/ws` to `http://localhost:4000`)
   - Backend: `http://localhost:4000`

4. **(Optional) Provision an `ADMIN` account:**
   Never store admin passwords in `.env` or commit them. Pass them via temporary shell variables:
   ```powershell
   $env:ADMIN_EMAIL = "admin@example.com"
   $env:ADMIN_NAME = "Match Admin"
   # Set ADMIN_PASSWORD securely in your shell session before running:
   npm run admin:seed --workspace=server
   ```
   - Existing `FAN` accounts are **not** promoted unless `ADMIN_PROMOTE_EXISTING=true` is explicitly set.
   - Existing `ADMIN` passwords are **not** overwritten unless `ADMIN_RESET_PASSWORD=true` is explicitly set.

---

## Environment Variables Reference

| Variable | Scope | Default / Notes |
| :--- | :--- | :--- |
| `PORT` | Backend | `4000` (injected by Render in production) |
| `CLIENT_URL` | Backend | `http://localhost:5173` (set to your exact Vercel URL in production) |
| `MONGODB_URI` | Backend | **Required** at server startup; must point to a replica-set / Atlas URI |
| `JWT_SECRET` | Backend | **Required** at server startup (minimum 32 characters; fail-closed) |
| `JWT_EXPIRES_IN` | Backend | `7d` |
| `GEMINI_API_KEY` | Backend | Optional; enables live Gemini commentary, moderation, and Ask AI |
| `GEMINI_MODEL` | Backend | `gemini-3.5-flash-lite` |
| `GEMINI_COMMENTARY_COOLDOWN_MS` | Backend | `60000` (cooldown after Gemini `HTTP 429`) |
| `VAPID_PUBLIC_KEY` | Backend | Optional; Web Push VAPID public key (generate with `npx web-push generate-vapid-keys`) |
| `VAPID_PRIVATE_KEY` | Backend | Optional; Web Push VAPID private key (keep server-side only) |
| `VAPID_SUBJECT` | Backend | Optional; Web Push VAPID `mailto:` subject (required with VAPID keys to enable push) |
| `VITE_API_BASE_URL` | Frontend | Empty in local dev (uses Vite proxy); set to Render `https://...` URL on Vercel |
| `VITE_WS_BASE_URL` | Frontend | Optional; derives `wss://...` from `VITE_API_BASE_URL` if unset |

---

## Testing & Verification

### Commands (from `package.json`)

| Check | Command | Latest Verified Scope & Notes |
| :--- | :--- | :--- |
| **Backend typecheck** | `npm run typecheck` | `tsc --noEmit` — **Passed** (0 errors) |
| **Backend tests** | `npm test` | Vitest — **18 files, 152 tests passed** (unit & Supertest with mocked Mongoose/Gemini; `liveHub.test.ts` uses real `ws` sockets) |
| **Frontend tests** | `npm --workspace=client run test` | Vitest (JSDOM) — **7 files, 50 tests passed** (mocked APIs & WebSocket) |
| **Frontend lint** | `npm run lint` | ESLint — **Passed** (0 errors, 0 warnings) |
| **Production build** | `npm run build` | `server` `tsc` + `client` `tsc -b && vite build` — **Passed** |
| **Playwright E2E** | `cd client && npx playwright test -c playwright.config.ts` | **3 E2E tests passed** (`390×844` mobile, `1280×800` desktop, API error state) prior to the structural Match Centre redesign and `WicketAlertsButton` localhost fix |

> **Verification Transparency:** Automated unit/route suites mock MongoDB models and Gemini clients for determinism. Live connectivity with MongoDB Atlas (`krikbuzz_live_dev`) and `gemini-3.5-flash-lite` was verified via controlled diagnostics. Commit `032e022` has been pushed to `main`, and the Vercel deployment status is confirmed Ready with the website working.

---

## Production Deployment (Vercel + Render + MongoDB Atlas)

1. **MongoDB Atlas:** Create a dedicated production database (e.g., `/krikbuzz_live_prod` in `MONGODB_URI`) and configure Network Access for your backend host.
2. **Backend (Render — Persistent Single Instance):**
   - Uses [render.yaml](render.yaml): `numInstances: 1`, build `npm ci && npm --workspace=server run build`, start `npm --workspace=server run start`, health check `/api/health`.
   - Configure secret environment variables in Render (`MONGODB_URI`, `JWT_SECRET`, `GEMINI_API_KEY`, `CLIENT_URL`) and optional Web Push variables (`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`).
3. **Seed Production Admin:** Run `npm run admin:seed --workspace=server` once against the production `MONGODB_URI` using transient shell variables.
4. **Frontend (Vercel):**
   - Set **Root Directory** to `client` (uses [client/vercel.json](client/vercel.json) SPA rewrite excluding `/api` and `/ws`, plus `Cache-Control: public, max-age=0, must-revalidate` for `/sw.js`).
   - Set **Install Command** override to `npm install` (prevents `npm install --prefix ..` workspace root lookup error when Root Directory is `client`).
   - Set `VITE_API_BASE_URL` and `VITE_WS_BASE_URL` to your Render `https://` and `wss://` URLs, and update Render's `CLIENT_URL` to match the Vercel origin.

---

## Known Limitations & Future Improvements

- **Single-Instance Backend Constraint:** `MatchSimulator`, `LiveHub` (`clientsByMatch`), `SlidingWindowRateLimiter`, and `commentaryCooldownUntilMs` are stored in process memory. Horizontal scaling across multiple backend instances is **not** currently supported and would require a shared store such as **Redis** (pub/sub, rate limiting, and distributed simulator locking). *(Redis is not integrated in the current codebase.)*
- **Missed Commentary on WebSocket Reconnect:** `LiveHub` replays missed `Ball` records (`since=<seq>`) and the client refreshes recent chat on reconnect, while missed `Commentary` events during a disconnect are not backfilled via REST (the UI displays `ball.summary` for replayed deliveries).
- **In-Memory Prediction History on Refresh:** `PredictionPanel` tracks submitted picks in component state; refreshing the browser clears the local submission badge until the next over (the backend unique index still enforces one prediction per over with `HTTP 409`).
- **Gemini Quota Sensitivity:** Under continuous `2500ms` demo simulation, free-tier Gemini RPM/RPD limits can trigger `429` responses; selective commentary + `60s` cooldown mitigate quota usage and fall back cleanly.
- **Auth Endpoint Rate Limiting & Modal Focus Trap:** Chat and Ask-the-Match endpoints are rate-limited, whereas `/api/auth/login` and `/api/auth/signup` do not yet have dedicated rate limiting, and `AuthModal` does not yet trap `Tab` focus inside the dialog.

---

## Competition Context

Developed as a solo full-stack engineering submission for **India AI Open 2026 — Round 2**, built incrementally with strict TypeScript, transactional persistence, fail-closed authentication, and observable AI safeguards.

---

## Judge Demo Access

- **Public Viewing (No Login Required):** Anyone can open the [live application](https://krikbuzz-live-1xfk.vercel.app/) to watch the live scoreboard, Over Strip, Innings Analysis charts, and ball-by-ball commentary stream in real time.
- **FAN Account Access (Self-Service Signup):** Judges can create a `FAN` account directly from the **Sign up** modal on the live application to test over predictions, leaderboard scoring, live fan chat, Ask the Match (including Voice Ask and Read Aloud), and wicket push alert opt-in. Public signup always assigns the `FAN` role and never grants `ADMIN` privileges.
- **ADMIN Access (Restricted):** No public demo `ADMIN` credentials are published. `ADMIN` accounts are provisioned separately by the project owner via the server CLI (`npm run admin:seed --workspace=server`), and the continuous demo match simulator (`matchId: "demo"`) already runs automatically in production.

---

## AI Usage Log

### Runtime Application AI (Google Gemini)
- **Integration & Model:** Uses `@google/genai` configured via `GEMINI_MODEL` (default `gemini-3.5-flash-lite`) with a `15000ms` request timeout (`AbortController`).
- **Selective Ball Commentary (`commentaryService.ts`):** Generates live commentary asynchronously after ball commit for high-impact events (wickets, `4`/`6` boundaries, end of over, `0.1`, `INNINGS_BREAK`, `COMPLETED`), capped at `2` concurrent requests; ordinary deliveries and any `HTTP 429` (`60s` cooldown), timeout, or API error fall back to deterministic `FALLBACK` commentary.
- **Grounded Ask the Match (`askService.ts`):** Answers fan questions using only the stored `Match` scoreboard and up to `300` `Ball` records from the current demo cycle (`seq > cycleStartSeq`), refusing unsupported questions (such as untracked striker/bowler positions) and returning a verified scoreboard fallback if Gemini is unavailable.
- **Chat Moderation (`chatService.ts`, `geminiService.ts`):** Combines conservative local blocklist rules with Gemini `APPROVED` / `REJECTED` classification (`HTTP 422` without DB persistence or WebSocket broadcast); empty/unparseable Gemini responses reject conservatively, and Gemini outages fall back to the local blocklist.

### AI-Assisted Development Tools
- **Antigravity / AI Coding Assistance:** Used as an engineering assistant during development for debugging, code review, test authoring support, and documentation review/formatting. All architectural decisions, verification runs, and repository commits were reviewed and approved by the project author.
