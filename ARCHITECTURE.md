# Krikbuzz Live — System Architecture

This document describes the implemented architecture, data models, real-time streaming protocol, AI safeguards, security controls, and scaling trade-offs of **Krikbuzz Live**.

---

## A. System Architecture

Krikbuzz Live is a decoupled full-stack application:
- **Frontend (`client/`):** React 19 + Vite 8 + TypeScript + Tailwind CSS v4, deployed on **Vercel** (`https://krikbuzz-live-1xfk.vercel.app/`). Includes a service worker (`client/public/sw.js`) and `localStorage` public scoreboard snapshot cache for offline PWA viewing.
- **Backend (`server/`):** Node.js + Express 5 + TypeScript (`NodeNext` ESM) + native WebSocket (`ws`), deployed as a **single persistent instance** on **Render** (`https://krikbuzz-live-api-kedk.onrender.com`).
- **Database:** **MongoDB Atlas** accessed via **Mongoose 9**, using multi-document replica-set transactions for atomic scoring + sequence allocation and prediction locking.
- **AI Provider:** **Google Gemini API** (`@google/genai`) for selective ball commentary, grounded Ask-the-Match Q&A, and chat moderation, with deterministic local fallbacks.

```mermaid
flowchart LR
  Browser["Browser / Installed PWA - React 19 + Vite 8 + TypeScript (Vercel)"]

  subgraph Render["Persistent Single-Instance Backend - Node.js + Express 5 (Render)"]
    REST["REST API (/api/auth, /api/matches, /predictions, /chat, /ask, /push, /simulate)"]
    Hub["LiveHub WebSocket Server (/ws: Buffering, Replay, Gap Recovery, 15s Heartbeat)"]
    Sim["MatchSimulator (2500ms Demo Loop)"]
    Mem["In-Memory State (clientsByMatch, SlidingWindowRateLimiter, Commentary Cooldown)"]
  end

  Mongo[("MongoDB Atlas - Replica Set Transactions")]
  Gemini["Google Gemini API (@google/genai)"]
  Push["Browser Push Services (FCM / Mozilla / Apple Web Push)"]

  Browser -- "HTTPS REST (Bearer JWT)" --> REST
  Browser <-- "WSS Live Stream (since=seq)" --> Hub
  REST --> Mem
  REST --> Mongo
  REST --> Gemini
  REST --> Push
  Sim -- "recordBall() Transaction" --> Mongo
  Sim -- "Post-Commit Broadcast" --> Hub
  Sim -- "Async Selective Commentary" --> Gemini
  Sim -- "Wicket Web Push" --> Push
```

---

## B. Data Model and Relationships

All schemas live under `server/src/models/` and are initialized with `.init()` at server startup (`server/src/index.ts`) to ensure indexes exist before serving traffic.

### Collections, Key Fields, and Indexes

1. **`User` (`server/src/models/User.ts`)**
   - Fields: `_id`, `name` (2–80), `email` (unique, lowercase, trimmed), `passwordHash`, `role` (`'FAN' | 'ADMIN'`, default `'FAN'`), `createdAt`, `updatedAt`.
   - `toJSON` strips `passwordHash` and `__v`.
   - Indexes: unique `{ email: 1 }`.

2. **`Match` (`server/src/models/Match.ts`)**
   - Fields: `matchId` (string, max 64), `title`, `format` (`'T20' | 'ODI'`), `teams` (`teamA`, `teamB` with `name`, `shortName`), `status` (`'UPCOMING' | 'LIVE' | 'INNINGS_BREAK' | 'COMPLETED'`), `isDemo`, `currentInnings` (`1 | 2`), `lastSeq` (int >= 0), `cycleStartSeq` (int >= 0), `maxOvers` (int >= 1, default `20`), `innings[]` (up to 2 embedded `inningsStateSchema` subdocuments with `inningsNumber`, `battingTeam`, `bowlingTeam`, `runs`, `wickets`, `legalBalls`, `startedOver`, optional `target`), `createdAt`, `updatedAt`.
   - Indexes: unique `{ matchId: 1 }`, `{ isDemo: 1, status: 1 }`.

3. **`Ball` (`server/src/models/Ball.ts`)**
   - Fields: `matchId`, `seq` (int >= 1), `innings` (`1 | 2`), `over` (int >= 0), `ballNumber` (0–6), `overLabel`, `batter`, `bowler`, `runs` (`batter`, `wide`, `noBall`, `bye`, `legBye`, `total`), `extraType` (`'NONE' | 'WIDE' | 'NO_BALL' | 'BYE' | 'LEG_BYE'`), `isLegal`, `wicket` (`isWicket`, optional `kind`, `playerOut`), `summary`, `timestamp`.
   - Indexes: unique `{ matchId: 1, seq: 1 }`, `{ matchId: 1, innings: 1, over: 1 }`.

4. **`Prediction` (`server/src/models/Prediction.ts`)**
   - Fields: `matchId`, `userId` (`ObjectId` ref `'User'`), `innings` (`1 | 2`), `over`, `bucket` (`'0-5' | '6-10' | '11+'`), `status` (`'PENDING' | 'SCORED'`), `pointsAwarded`, optional `actualRuns`, `actualBucket`, `scoredAt`, `createdAt`, `updatedAt`.
   - Indexes: unique `{ matchId: 1, userId: 1, innings: 1, over: 1 }` (enforces one prediction per user per over), `{ matchId: 1, innings: 1, over: 1, status: 1 }`, `{ matchId: 1, status: 1, userId: 1 }`.

5. **`Commentary` (`server/src/models/Commentary.ts`)**
   - Fields: `matchId`, `seq` (int >= 1), `innings` (`1 | 2`), `overLabel`, `text` (max 300), `source` (`'GEMINI' | 'FALLBACK'`), `createdAt`.
   - Indexes: unique `{ matchId: 1, seq: 1 }`.

6. **`ChatMessage` (`server/src/models/ChatMessage.ts`)**
   - Fields: `matchId`, `userId` (`ObjectId` ref `'User'`), `userName`, `text` (1–300), `moderationStatus` (`'APPROVED'`), `createdAt`.
   - Indexes: `{ matchId: 1, createdAt: 1, _id: 1 }`.

7. **`PushSubscription` (`server/src/models/PushSubscription.ts`)**
   - Fields: `userId` (`ObjectId` ref `'User'`), `matchId`, `endpoint` (max 2048), `keys` (`p256dh`, `auth`), `createdAt`, `updatedAt`.
   - Indexes: unique `{ endpoint: 1 }`, `{ matchId: 1, userId: 1 }`.

8. **`WicketNotification` (`server/src/models/WicketNotification.ts`)**
   - Fields: `matchId`, `seq` (int >= 1), `createdAt`.
   - Indexes: unique `{ matchId: 1, seq: 1 }` (atomic idempotency guard so each wicket triggers push delivery at most once).

### Relationships

- `User._id` is referenced via `ObjectId` (`ref: 'User'`) by `Prediction.userId`, `ChatMessage.userId`, and `PushSubscription.userId`.
- `Match.matchId` (string key) logically scopes `Ball`, `Prediction`, `Commentary`, `ChatMessage`, `PushSubscription`, and `WicketNotification`.
- `(matchId, seq)` uniquely correlates `Ball`, `Commentary`, and `WicketNotification` for a delivery.

```mermaid
erDiagram
  USER {
    ObjectId _id PK
    string email UK
    string name
    string role
  }

  MATCH {
    ObjectId _id PK
    string matchId UK
    string status
    int currentInnings
    int lastSeq
    int cycleStartSeq
  }

  BALL {
    ObjectId _id PK
    string matchId
    int seq
    int innings
    int over
    boolean isLegal
  }

  PREDICTION {
    ObjectId _id PK
    string matchId
    ObjectId userId FK
    int innings
    int over
    string bucket
    string status
    int pointsAwarded
  }

  COMMENTARY {
    ObjectId _id PK
    string matchId
    int seq
    string source
  }

  CHAT_MESSAGE {
    ObjectId _id PK
    string matchId
    ObjectId userId FK
    string text
    string moderationStatus
  }

  PUSH_SUBSCRIPTION {
    ObjectId _id PK
    ObjectId userId FK
    string matchId
    string endpoint UK
  }

  WICKET_NOTIFICATION {
    ObjectId _id PK
    string matchId
    int seq
  }

  USER ||--o{ PREDICTION : "submits"
  USER ||--o{ CHAT_MESSAGE : "posts"
  USER ||--o{ PUSH_SUBSCRIPTION : "registers"
  MATCH ||--o{ BALL : "records (matchId)"
  MATCH ||--o{ PREDICTION : "scopes (matchId)"
  MATCH ||--o{ COMMENTARY : "annotates (matchId)"
  MATCH ||--o{ CHAT_MESSAGE : "hosts (matchId)"
  MATCH ||--o{ PUSH_SUBSCRIPTION : "notifies (matchId)"
  MATCH ||--o{ WICKET_NOTIFICATION : "deduplicates (matchId)"
```

---

## C. Real-Time Event Flow

1. **Ball Persistence & Sequence Numbers (`server/src/services/matchService.ts`):**
   - `recordBall()` runs inside a MongoDB replica-set transaction, incrementing `Match.lastSeq` atomically and inserting a `Ball` document with `(matchId, seq)` plus updating the active `innings` state (`runs`, `wickets`, `legalBalls`, `startedOver`).
2. **Post-Commit WebSocket Broadcasting (`server/src/websocket/liveHub.ts`):**
   - Only after the transaction commits does `LiveHub.broadcastBall()` emit `{ type: 'ball', seq, matchId, ball, scoreboard }` to connected sockets for `matchId`.
   - Over-completion prediction scoring, async commentary generation (`commentary`), and wicket push notifications (`WicketNotification`) also run post-commit.
3. **Client Sequence Tracking (`client/src/hooks/useMatchStream.ts`, `matchStreamReducer.ts`):**
   - The client initializes from REST (`GET /api/matches` + `GET /api/matches/:id/balls`), tracks `cursorRef.current` (the highest contiguous `seq` applied), and holds out-of-order frames until missing sequences arrive.
4. **Reconnection Using `since=<seq>`:**
   - On `close`, `error`, or browser `offline`/`online` transitions, the client closes stale sockets, resets backoff on `online`, and reconnects to `/ws?matchId=demo&since=<lastContiguousSeq>` (plus reconciles scoreboard/chat via REST).
5. **Missed-Event Replay & Gap Recovery (`LiveHub`):**
   - New sockets start in `state = 'buffering'`, queuing incoming live balls (up to `MAX_CLIENT_BUFFER = 250`) while `getMatchBalls()` replays persisted deliveries with `seq > since` in `REPLAY_BATCH_SIZE = 200` ascending batches.
   - Once caught up, `LiveHub` drains buffered events strictly above `lastSentSeq` in order and switches the client to `'live'`.
   - If an out-of-order gap is detected, `LiveHub` holds the newer event in `pendingHoldback` and schedules bounded gap recovery (`DEFAULT_GAP_RECOVERY_DELAY_MS = 25`, `MAX_RECOVERY_ATTEMPTS_PER_SEQ = 3`).
6. **Heartbeat Behaviour:**
   - `LiveHub` pings connected sockets every `15_000ms` (`DEFAULT_HEARTBEAT_INTERVAL_MS`), marks `isAlive = false`, expects `pong`, and terminates unresponsive clients on the next tick. Heartbeat timers are cleared on `LiveHub.close()`.

---

## D. AI Architecture

All Gemini calls use `@google/genai` (`server/src/services/geminiService.ts`) with model `env.GEMINI_MODEL` (default `gemini-3.5-flash-lite`) and `GEMINI_TIMEOUT_MS = 15_000` via `AbortController`.

1. **AI Commentary (`server/src/services/commentaryService.ts`):**
   - Triggered asynchronously **after** ball commit and `ball` WebSocket broadcast.
   - Called selectively for high-impact events (wickets, `4`/`6` boundaries, end of over, `0.1`, `INNINGS_BREAK`, `COMPLETED`), capped at `MAX_CONCURRENT_COMMENTARY_REQUESTS = 2`.
   - Uses a `60_000ms` cooldown (`GEMINI_COMMENTARY_COOLDOWN_MS`) on `HTTP 429` quota errors and falls back to deterministic `FALLBACK` commentary for ordinary deliveries or any Gemini failure.
2. **Ask the Match (`server/src/services/askService.ts`):**
   - Retrieves the `Match` document and up to `300` persisted `Ball` documents from the current demo cycle (`seq > cycleStartSeq`).
   - System instructions treat `inningsScoreboard` and `match` as authoritative and treat fan questions strictly as untrusted JSON data.
   - Explicitly refuses unsupported questions (such as current striker, non-striker, or current bowler, which are not tracked) using `"I cannot answer that from the available match data."`.
   - If Gemini is unavailable, returns a verified scoreboard fallback summary.
3. **Chat Moderation (`server/src/services/chatService.ts`, `geminiService.ts`):**
   - Runs conservative local blocklist patterns (`CONSERVATIVE_BLOCKLIST_PATTERNS`) first, then calls Gemini (`APPROVED` / `REJECTED`) when `GEMINI_API_KEY` is configured.
   - Empty or unparseable Gemini responses reject conservatively; rejected messages return `HTTP 422` without DB persistence or WebSocket broadcast.
   - If Gemini errors or times out, moderation falls back to the local blocklist decision.
4. **Availability When Gemini Is Unavailable:**
   - Core live scoring, WebSocket streaming/replay, predictions, leaderboard, deterministic commentary (`FALLBACK`), local chat moderation, Ask-the-Match scoreboard fallback, PWA offline scorecard, and Web Push wicket alerts all continue working without `GEMINI_API_KEY`.

---

## E. Authentication and Security

- **JWT Authentication:** `jsonwebtoken` (`HS256`, default expiry `7d`) signed with required `JWT_SECRET` (minimum 32 characters; server startup exits if missing).
- **Roles (`FAN` / `ADMIN`):** Public `POST /api/auth/signup` always assigns `'FAN'`, ignoring any client-supplied role. Passwords are hashed with `bcryptjs` (12 rounds).
- **Protected Routes & Authorization:** `requireAuth` validates `Bearer` JWTs; `requireFreshRole('ADMIN')` on `POST /api/matches/:id/simulate` re-queries MongoDB (`User.findById`) to verify current role rather than trusting stale JWT claims alone.
- **Environment Variable Handling:** Validated at startup with Zod (`server/src/config/env.ts`); optional `VAPID_*` vars normalize empty strings to `undefined`. `.env` is gitignored.
- **Rate Limiting & Abuse Controls:**
  - `POST /api/matches/:id/chat`: `SlidingWindowRateLimiter` (`5` messages per `10` seconds per `userId:matchId` → `HTTP 429` + `Retry-After`) + pre-persistence moderation (`HTTP 422`).
  - `POST /api/matches/:id/ask`: `10` requests per `60` seconds per `userId:matchId` → `HTTP 429`.
  - `POST /api/matches/:id/push/subscribe`: rate-limited (`pushRateLimiter`), strict Web Push provider hostname allowlist + SSRF IPv4/IPv6 blocking + endpoint ownership check (`HTTP 409` on cross-user conflict).
- **CORS:** Restricted to `env.CLIENT_URL` with `credentials: true` (`server/src/app.ts`).

---

## F. Technology Decisions and Trade-Offs

- **Native `ws` over Socket.IO:** Lightweight framing and explicit control over `since=<seq>` replay buffering, holdback queues, and `15s` ping/pong heartbeats without extra protocol overhead.
- **MongoDB Replica-Set Transactions:** Coordinates `Match.lastSeq`, `innings` state, `Ball` insertion, and `startedOver` prediction locking atomically so over-start races cannot occur.
- **In-Process Single-Instance State (Explicit Disclosure):**
  - `render.yaml` deploys **1 instance** (`numInstances: 1`).
  - `LiveHub` (`clientsByMatch`), `MatchSimulator` (`timers`), `SlidingWindowRateLimiter` windows, `broadcastedMessageIds`, and `commentaryCooldownUntilMs` reside in Node.js process memory.
  - **Redis Pub/Sub and multi-instance coordination are not implemented.**
  - **Future Scaling Path:** Adding **Redis Pub/Sub** for cross-instance `LiveHub` fan-out, **Redis-backed sliding-window rate limiting**, distributed leader locking for `MatchSimulator`, and edge/cache offloading for initial `GET /api/matches` + `/balls` bursts would enable horizontal scaling across multiple backend instances.

---

## G. Deployment and Testing

- **Deployment Architecture:**
  - **Frontend (Vercel):** Root directory `client`, `client/vercel.json` SPA rewrites (excluding `/api` and `/ws`) and `Cache-Control: public, max-age=0, must-revalidate` for `/sw.js`. Uses `VITE_API_BASE_URL` and `VITE_WS_BASE_URL`.
  - **Backend (Render):** `render.yaml` (`numInstances: 1`), `npm ci && npm --workspace=server run build`, `npm --workspace=server run start`, health check `/api/health`. Uses `MONGODB_URI`, `JWT_SECRET`, `CLIENT_URL`, optional `GEMINI_API_KEY`, and optional `VAPID_*` variables.
- **Verified Automated Checks:**
  - Backend tests (`npm test`): **18 files, 152 tests passed** (Vitest + Supertest with mocked Mongoose/Gemini; `liveHub.test.ts` uses real `ws` sockets).
  - Frontend tests (`npm --workspace=client run test`): **7 files, 50 tests passed** (Vitest + JSDOM with mocked APIs/WebSocket/Speech).
  - `npm run typecheck`: **passed** (`tsc --noEmit`).
  - `npm run lint`: **passed** (`eslint .`).
  - `npm run build`: **passed** (server `tsc` + client `tsc -b && vite build`).
- **Known Limitations:**
  - Single-instance backend (no Redis Pub/Sub).
  - Reconnect replays missed `Ball` records (`ball.summary`) via WebSocket, while missed async AI `Commentary` during a disconnect is not backfilled via REST.
  - `PredictionPanel` submitted-pick badges live in component state and clear on full page refresh (backend unique index still enforces one pick per over).
  - `/api/auth/login` and `/api/auth/signup` do not yet have dedicated rate limiting.
