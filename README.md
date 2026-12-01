# Unknown Chat

A real-time chat application built for **CS 3700-002: Networking & Distributed Computing** (MSU Denver, Fall 2026).

Users sign in, join chat rooms, and exchange messages instantly over a persistent WebSocket connection. The system is designed so messages are **never lost, duplicated, or shown out of order**, even when a user's connection drops and reconnects.

## Team

| Member | Role |
|---|---|
| Naod Berhane | Backend: server, database, WebSocket protocol, API |
| Trevor Strong | Backend: rate limiting, refresh tokens |
| Saran Sukumar | Testing: concurrent-client load test |
| Erik Porter | Frontend: web client, UI, network log; repository setup |

> Commits from `erikp94000` and `erikppersonal94000` are both Erik Porter.

## Architecture

```
┌────────────────────────┐   HTTPS (JSON)            ┌──────────────────────────┐        ┌────────────┐
│  Browser client        │ ─ sign in, rooms, ──────► │  Node.js server          │        │ PostgreSQL │
│  (client/)             │   message history         │  Express + ws            │ ─────► │  users,    │
│                        │                           │  (server/)               │        │  rooms,    │
│  HTML / CSS / JS       │ ◄═══ WebSocket (WSS) ═══► │  - auth (JWT + refresh)  │ ◄───── │  messages, │
│                        │   live messages, acks     │  - rooms & membership    │        │  tokens    │
└────────────────────────┘                           │  - message sequencing    │        └────────────┘
                                                     │  - rate limiting         │
                                                     └──────────────────────────┘
```

1. The client signs in over HTTPS and receives a short-lived **access token** and a **refresh token**.
2. It opens a **WebSocket** to `/ws` (an HTTP request upgraded via `101 Switching Protocols`) and sends `hello` with the token.
3. After the server replies `ready`, the client fetches any messages it missed, then sends and receives live messages.
4. The server saves each message, gives it a global **sequence number** (`seq`), sends it to every member of the room, and **acks** the sender.

The full protocol is documented in [`server/docs/API.md`](server/docs/API.md).

## Quick start

**Requirements:** Node.js 20+ (and PostgreSQL for the real server).

### Option 1: Mock server (no database, fastest)

```bash
cd server
npm install
npm run mock          # http://localhost:8080
```

Then open `client/index.html` with VS Code **Live Server** (or run `npx serve client -l 5173`).
Sign in with `alice@test.com` / `password123`. Use an Incognito window to sign in as `bob@test.com` at the same time.

### Option 2: Real server (PostgreSQL)

```bash
cd server
npm install
cp .env.example .env  # set DATABASE_URL, JWT_SECRET, CORS_ORIGINS
createdb chatapp
npm run db:setup      # create tables + demo data
npm run dev           # https://localhost:8443
```

Open the client with `?server=real` added to the URL (for example `http://127.0.0.1:5500/client/index.html?server=real`).
`CORS_ORIGINS` in `.env` must include the address the client is opened from.

See [`server/README.md`](server/README.md) for HTTPS certificates, database commands, and the terminal test client, and [`client/README.md`](client/README.md) for how the frontend chooses which server to use.

### Tests

```bash
cd server
npm run smoke         # end-to-end checks against a running server
```

## Networking and distributed-systems concepts

| Concept | Where it shows up |
|---|---|
| **WebSockets over TCP** | One persistent, full-duplex connection per client instead of repeated HTTP polling. Starts as an HTTP request and upgrades (`101 Switching Protocols`). |
| **Secure transport** | HTTPS/WSS (TLS) so tokens and messages are encrypted in transit. |
| **Concurrency** | One server handles many simultaneous sockets; each message is delivered to every connected member of its room. A load test opens many concurrent clients. |
| **Synchronization / ordering** | The server assigns each message a global, increasing `seq`. Clients always display by `seq`, never by local time, so everyone sees the same order. |
| **Reliable delivery** | Each message has a client-generated `msgId`. The client shows it as pending until the server's `ack`, and resends unacked messages after reconnecting. A unique database constraint makes resends harmless (no duplicates). |
| **Fault tolerance** | On disconnect, the client reconnects with exponential backoff + jitter, then requests only what it missed (`GET /rooms/:id/messages?after=<lastSeq>`). Dead connections are detected with periodic pings. |
| **Rate limiting** | Sign-in, sign-up, and token refresh are limited per IP; each socket may send 10 messages per 10 seconds. The client paces itself to stay under the limit. |
| **Authentication** | JWT access tokens (15 minutes) plus refresh tokens (7 days, rotated on every use and stored hashed). The client refreshes automatically when the access token expires. |

**Known limitation:** the server runs as a single instance, because the list of connected sockets is kept in memory. Running several instances would need a shared message broker (for example Redis pub/sub).

## Repository layout

```
unknown-chat/
├── README.md              this file
├── client/                browser frontend (HTML/CSS/JS)
│   └── README.md          frontend details
└── server/                Node.js backend (TypeScript, Express, ws, PostgreSQL via Drizzle)
    ├── README.md          backend setup and commands
    ├── docs/API.md        HTTP + WebSocket protocol
    └── drizzle/           database migrations
```

## Demo

The client includes a **Network log** panel (button in the header) that shows every HTTP request and WebSocket frame as it happens, plus a **Drop connection** button to demonstrate reconnecting. See the demo walkthrough in [`client/README.md`](client/README.md#demo-walkthrough).