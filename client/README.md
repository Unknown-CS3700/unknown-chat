# Unknown Chat: Frontend

The browser client for Unknown Chat. It's plain HTML, CSS, and JavaScript, with no build step and no framework. It talks to the backend in `server/` over HTTP (sign in, rooms, message history) and a WebSocket (live messages).

```
client/
├── index.html   page layout: sign-in screen, chat screen, network log panel
├── style.css    all styling (dark "network" theme)
├── config.js    picks which backend to connect to
└── app.js       all client logic: auth, rooms, WebSocket, reliability, rendering
```

## Running it

The frontend needs a backend running. The easiest is the **mock server** (no database):

```
cd server
npm install
npm run mock
```

Then serve the `client` folder with any static server:

- **VS Code Live Server:** right-click `client/index.html` → *Open with Live Server*
- **or** `npx serve client -l 5173` and open http://localhost:5173

Mock accounts: `alice@test.com` / `password123` and `bob@test.com` / `password123`.
To test two users at once, use a normal window and an Incognito window. Two tabs in the same window share one login.

## Choosing the backend

`config.js` picks the backend automatically, so it never needs to be edited:

| How the page is opened | Backend used |
|---|---|
| Live Server, `npx serve`, or the file directly | Mock server, `http://localhost:8080` |
| Served by the backend itself (e.g. deployed) | The same server that served the page |

To override, add `?server=` to the page URL. The choice is remembered until changed:

| URL parameter | Backend |
|---|---|
| `?server=mock` | `http://localhost:8080` (mock) |
| `?server=real` | `https://localhost:8443` (real server on this computer) |
| `?server=https://example.com` | Any other backend |
| `?server=auto` | Clear the override |

The first line of the network log always shows which backend is in use.

**Using the real server:** its `CORS_ORIGINS` setting must include the page's address (for example `http://127.0.0.1:5500`), or the browser blocks requests. If it runs HTTPS with `mkcert`, the computer opening the page must trust that certificate.

## Features

- **Sign in / sign up**, with the session kept across page reloads
- **Rooms:** list your rooms, browse and join others, create rooms, leave rooms
- **Real-time chat** over one WebSocket that carries messages for all of your rooms
- **Unread dots** on rooms that get messages while another room is open
- **Generated avatars:** each user gets a unique pattern and color from their name
- **Message grouping and date dividers**
- **Delivery status:** "sending" while waiting for the server, then ✓ and the message's sequence number once saved
- **Connection status pill and a "connection lost" banner** with a reconnect countdown and a *Retry now* button
- **Network log panel** showing every HTTP request and WebSocket frame live
- **Drop connection** button to demonstrate reconnecting

## How the client stays reliable

The client follows the rules in [`server/docs/API.md`](../server/docs/API.md). This is what makes messages arrive once, in order, even across disconnects.

**Connecting.** The client signs in over HTTP and receives a token. It then opens a WebSocket (an HTTP request upgraded with `101 Switching Protocols`) and sends `{type: "hello", token}` as the first frame. It waits for `{type: "ready"}` before sending anything.

**Catching up.** For each room, the client remembers the highest sequence number (`seq`) it has seen. After every connect or reconnect, it requests `GET /rooms/:id/messages?after=<lastSeq>`, so it only downloads messages it missed. If the server reports a `headSeq` lower than what the client has, the server's data was reset, so the client clears that room and reloads it.

**Ordering.** Messages are stored by `seq` and always displayed sorted by `seq`, never by timestamp. The server assigns `seq`, so every client shows the same order.

**No lost or duplicate messages.** Each outgoing message gets a random `msgId` (UUID). It stays in a pending queue, shown as "sending", until the server's `ack` or the message's own echo arrives. After a reconnect, everything still pending is sent again. The server ignores duplicate `msgId`s, so a resend never creates a second copy. Messages typed while offline are queued and sent once the connection is back.

**Rate limiting.** The server allows 10 messages per 10 seconds per connection. The client paces itself at 9 per 10 seconds, so a large queue (for example after a reconnect) goes out in waves instead of being rejected. If the server still answers `rate_limited`, the message stays queued and is retried shortly after.

**Reconnecting.** When the socket closes unexpectedly, the client retries with exponential backoff plus random jitter (about 1s, 2s, 4s, … up to 30s), and resets the backoff once it's connected again. It also reconnects immediately when the browser reports the network is back online. Close code `4002` means the token is invalid or expired. The client then refreshes the token if the server supports it, and otherwise returns to the sign-in screen.

**Safety.** Message text is always inserted as plain text (`textContent`), never as HTML, so users can't inject markup or scripts.

## Network log

Click **Network log** in the header to open the panel:

- `→` blue: sent by the browser (HTTP request or WebSocket frame)
- `←` green: received from the server
- `•` amber: connection events (socket opened or closed, reconnect delay, throttling)
- Red rows: errors (failed requests, error frames, unexpected closes)

HTTP lines include the status code and response time. WebSocket close lines include the close code and its meaning (for example `4000` manual drop, `1006` connection lost, `4002` bad token).

## Demo walkthrough

1. Sign in as **alice** in one window and **bob** in an Incognito window. Open the network log in alice's window.
2. Send a few messages from each. Both windows show the same `#seq` numbers, and alice's log shows `→ msg`, `← msg seq N`, `← ack seq N`.
3. In alice's window, click **Drop connection**. The log shows the close, the backoff delay, a new `hello` → `ready`, and a catch-up request with `?after=N`.
4. Stop the backend for a few seconds. The banner slides down with a countdown. Send a message from alice (it shows "sending"), restart the backend, and it's delivered with a ✓.
5. Send 12+ messages quickly. The log shows the client throttling itself to stay under the server's rate limit.

## Troubleshooting

| Problem | Fix |
|---|---|
| "Can't reach the server. Is it running?" | Start the backend (`npm run mock` in `server/`) |
| Signed out right after switching backends | Expected: a token from one server isn't valid on another. Sign in again. |
| Requests blocked (CORS error in the browser console) | Add the page's address to the real server's `CORS_ORIGINS` |
| Page still uses the wrong backend | Open it once with `?server=auto` (or `?server=mock` / `?server=real`) |
| Old styles showing | Hard refresh with Ctrl + Shift + R |