const { API_URL, WS_URL } = window.CHAT_CONFIG;

// ---------- State ----------
let token = localStorage.getItem("uc_token");
let refreshToken = localStorage.getItem("uc_refresh");
let user = JSON.parse(localStorage.getItem("uc_user") || "null"); // { id, displayName }

let ws = null;
let ready = false;          // true after the server sends "ready"
let signingOut = false;
let reconnectAttempt = 0;
let reconnectTimer = null;

let rooms = [];             // [{ id, name, members, joined }]
let currentRoomId = null;
const messages = new Map();     // roomId -> Map(seq -> message)
const loadedRooms = new Set();  // rooms whose history has been fetched
const unread = new Set();       // rooms that got messages while another room was open
const pending = new Map();      // msgId -> { roomId, text }  sent but not acked yet

// ---------- Elements ----------
const $ = (id) => document.getElementById(id);
const statusEl = $("status");
const meEl = $("me");
const dropBtn = $("drop-btn");
const signoutBtn = $("signout-btn");
const authView = $("auth-view");
const authForm = $("auth-form");
const nameField = $("name-field");
const emailInput = $("email");
const nameInput = $("display-name");
const passwordInput = $("password");
const authError = $("auth-error");
const authBtn = $("auth-btn");
const chatView = $("chat-view");
const myRoomsEl = $("my-rooms");
const otherRoomsEl = $("other-rooms");
const createForm = $("create-form");
const roomNameInput = $("room-name");
const roomError = $("room-error");
const roomTitle = $("room-title");
const roomSub = $("room-sub");
const leaveBtn = $("leave-btn");
const messageList = $("messages");
const sendForm = $("send-form");
const messageInput = $("message-input");
const sendBtn = $("send-btn");
const sendError = $("send-error");

// ---------- Helpers ----------
function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  // Fallback for older browsers
  return "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) =>
    (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16)
  );
}

// ---------- Network log ----------
const netLogEl = $("net-log");
const logList = $("log-list");
const LOG_MAX = 300;

function roomName(id) {
  return rooms.find((r) => r.id === id)?.name ?? id.slice(0, 8);
}

// dir: "out" (→ sent), "in" (← received), "event" (•)
function netLog(dir, text, bad = false) {
  const li = document.createElement("li");
  li.className = dir + (bad ? " bad" : "");
  const now = new Date();
  const time = now.toLocaleTimeString([], { hour12: false }) + "." + String(now.getMilliseconds()).padStart(3, "0");
  const arrow = dir === "out" ? "→" : dir === "in" ? "←" : "•";

  for (const [cls, value] of [["t", time], ["d", arrow], ["x", text]]) {
    const span = document.createElement("span");
    span.className = cls;
    span.textContent = value;
    li.append(span);
  }

  const atBottom = logList.scrollHeight - logList.scrollTop - logList.clientHeight < 40;
  logList.append(li);
  while (logList.children.length > LOG_MAX) logList.firstChild.remove();
  if (atBottom) logList.scrollTop = logList.scrollHeight;
}

// Short readable summary of a WebSocket frame
function describeFrame(f) {
  const id = f.msgId ? ` msgId ${String(f.msgId).slice(0, 8)}` : "";
  switch (f.type) {
    case "hello": return "hello (token)";
    case "ready": return "ready";
    case "msg": return `msg #${roomName(f.roomId)}${f.seq ? ` seq ${f.seq}` : ""}${id}${f.from ? ` from ${f.from}` : ""}`;
    case "ack": return `ack seq ${f.seq}${id}`;
    case "error": return `error ${f.code}${id}`;
    default: return f.type;
  }
}

function closeReason(code) {
  switch (code) {
    case 1000: return "normal close";
    case 1006: return "connection lost (no close frame)";
    case 4000: return "manual drop";
    case 4002: return "bad/expired token";
    case 4004: return "no hello within 5s";
    default: return "closed";
  }
}

// Log every request to the backend by wrapping fetch.
// This catches api() calls plus anything else (like token refresh and sign-out)
// without having to edit each request.
const rawFetch = window.fetch.bind(window);
window.fetch = async (input, init = {}) => {
  const url = typeof input === "string" ? input : input.url;
  if (!url.startsWith(API_URL)) return rawFetch(input, init);

  const method = (init.method || "GET").toUpperCase();
  // Show room names instead of long room ids in the log
  const shown = url.slice(API_URL.length).replace(/[0-9a-f]{8}-[0-9a-f-]{27}/i, (id) => "#" + roomName(id));
  netLog("out", `HTTP ${method} ${shown}`);
  const started = performance.now();

  try {
    const res = await rawFetch(input, init);
    const ms = Math.round(performance.now() - started);
    netLog("in", `HTTP ${res.status} ${method} ${shown} (${ms} ms)`, !res.ok);
    return res;
  } catch (err) {
    netLog("in", `HTTP ${method} ${shown} failed (server unreachable)`, true);
    throw err;
  }
};

let logOpen = false;
try { logOpen = localStorage.getItem("uc_log") === "1"; } catch {}
function setLogOpen(open) {
  logOpen = open;
  netLogEl.hidden = !open;
  document.body.classList.toggle("log-open", open);
  try { localStorage.setItem("uc_log", open ? "1" : "0"); } catch {}
}
$("log-btn").addEventListener("click", () => setLogOpen(!logOpen));
$("log-clear").addEventListener("click", () => (logList.innerHTML = ""));
setLogOpen(logOpen);
netLog("event", `backend: ${window.CHAT_CONFIG.LABEL} (${API_URL})`);

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function saveSession(data) {
  token = data.token;
  refreshToken = data.refreshToken;
  localStorage.setItem("uc_token", token);
  localStorage.setItem("uc_refresh", refreshToken);
  if (data.user) {
    user = data.user;
    localStorage.setItem("uc_user", JSON.stringify(user));
  }
}

let refreshing = null;
function refreshSession() {
  if (!refreshToken) return Promise.resolve(false);
  refreshing ??= fetch(API_URL + "/refresh", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ refreshToken: localStorage.getItem("uc_refresh") || refreshToken }),
  })
    .then(async (res) => {
      if (!res.ok) return false;
      saveSession(await res.json());
      return true;
    })
    .catch(() => null)
    .finally(() => (refreshing = null));
  return refreshing;
}

async function api(path, { method = "GET", body } = {}, retried = false) {
  const res = await fetch(API_URL + path, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && token) {
    if (!retried) {
      const ok = await refreshSession();
      if (ok) return api(path, { method, body }, true);
      if (ok === null) throw new ApiError(0, "Can't reach the server.");
    }
    signOut("Your session expired. Please sign in again.");
  }
  if (!res.ok) throw new ApiError(res.status, data.message || `Request failed (${res.status})`);
  return data;
}

function setStatus(state) {
  statusEl.textContent = state;
  statusEl.className = `status status-${state}`;
  updateBanner();
}

// ---------- Connection-lost banner ----------
const banner = $("conn-banner");
const bannerText = $("conn-banner-text");
let bannerTimer = null;
let reconnectAt = 0; // when the next reconnect attempt happens (set by scheduleReconnect)

function updateBanner() {
  const show = statusEl.classList.contains("status-reconnecting") && !chatView.hidden;
  banner.classList.toggle("show", show);
  banner.setAttribute("aria-hidden", String(!show));
  clearInterval(bannerTimer);
  if (!show) return;

  // Live countdown until the next attempt
  const tick = () => {
    const left = reconnectAt - Date.now();
    bannerText.textContent = left > 0
      ? `Connection lost. Reconnecting in ${Math.ceil(left / 1000)}s...`
      : "Connection lost. Reconnecting...";
  };
  tick();
  bannerTimer = setInterval(tick, 250);
}

// Skip the wait and try right away
$("retry-btn").addEventListener("click", () => {
  if (token && !ws) {
    netLog("event", "manual retry");
    connect();
  }
});

function lastSeq(roomId) {
  const map = messages.get(roomId);
  return map && map.size ? Math.max(...map.keys()) : 0;
}

function isJoined(roomId) {
  return rooms.some((r) => r.id === roomId && r.joined);
}

// ---------- Sign in / sign up ----------
let mode = "signin";

document.querySelectorAll(".tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    mode = tab.dataset.mode;
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t === tab));
    nameField.hidden = mode !== "signup";
    authBtn.textContent = mode === "signup" ? "Create account" : "Sign in";
    $("auth-title").textContent = mode === "signup" ? "Create an account" : "Welcome back";
    $("auth-sub").textContent = mode === "signup"
      ? "Pick a display name. That's all anyone will know about you."
      : "Sign in to join the conversation.";
    passwordInput.autocomplete = mode === "signup" ? "new-password" : "current-password";
    authError.textContent = "";
  });
});

authForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  authError.textContent = "";

  const body = { email: emailInput.value.trim(), password: passwordInput.value };
  if (mode === "signup") {
    body.displayName = nameInput.value.trim();
    if (!body.displayName) return (authError.textContent = "Pick a display name.");
  }

  authBtn.disabled = true;
  try {
    const data = await api(`/${mode}`, { method: "POST", body });
    saveSession(data);
    passwordInput.value = "";
    startChat();
  } catch (err) {
    if (err.status === 401) authError.textContent = "Wrong email or password.";
    else if (err.status === 409) authError.textContent = "That email is already registered.";
    else if (err.status === 429) authError.textContent = err.message;
    else if (err instanceof TypeError) authError.textContent = "Can't reach the server. Is it running?";
    else authError.textContent = err.message;
  } finally {
    authBtn.disabled = false;
  }
});

function startChat() {
  signingOut = false;
  authView.hidden = true;
  chatView.hidden = false;
  meEl.replaceChildren(avatar(user.displayName, 24), document.createTextNode(user.displayName));
  meEl.hidden = dropBtn.hidden = signoutBtn.hidden = false;
  connect();
}

function signOut(reason = "") {
  signingOut = true;
  clearTimeout(reconnectTimer);
  if (refreshToken) {
    fetch(API_URL + "/signout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ refreshToken }),
    }).catch(() => {});
  }
  refreshToken = null;
  localStorage.removeItem("uc_refresh");
  if (ws) ws.close(1000, "sign out");
  ws = null;
  ready = false;
  token = null;
  user = null;
  localStorage.removeItem("uc_token");
  localStorage.removeItem("uc_user");

  rooms = [];
  currentRoomId = null;
  messages.clear();
  loadedRooms.clear();
  unread.clear();
  pending.clear();

  chatView.hidden = true;
  authView.hidden = false;
  meEl.hidden = dropBtn.hidden = signoutBtn.hidden = true;
  setStatus("offline");
  authError.textContent = reason;
}

signoutBtn.addEventListener("click", () => signOut());

// ---------- WebSocket ----------
function connect() {
  clearTimeout(reconnectTimer);
  setStatus(reconnectAttempt ? "reconnecting" : "connecting");
  netLog("event", `opening WebSocket ${WS_URL}${reconnectAttempt ? ` (attempt ${reconnectAttempt + 1})` : ""}`);

  const socket = new WebSocket(WS_URL);
  ws = socket;
  ready = false;

  // First frame must be hello with the token
  socket.onopen = () => {
    netLog("event", "socket open (HTTP 101 Switching Protocols)");
    const hello = { type: "hello", token };
    socket.send(JSON.stringify(hello));
    netLog("out", describeFrame(hello));
  };

  socket.onmessage = (event) => {
    let frame;
    try {
      frame = JSON.parse(event.data);
    } catch {
      netLog("in", "unreadable frame (bad JSON)", true);
      return;
    }
    netLog("in", describeFrame(frame), frame.type === "error");
    handleFrame(frame);
  };

  socket.onclose = (event) => {
    if (ws !== socket) return; // an old socket we already replaced
    netLog("event", `socket closed: code ${event.code} (${closeReason(event.code)})`, event.code !== 1000);
    ws = null;
    ready = false;
    updateComposer();
    if (signingOut) return;
    if (event.code === 4002) {
      refreshSession().then((ok) => {
        if (ok) connect();
        else if (ok === false) signOut("Your session expired. Please sign in again.");
        else scheduleReconnect();
      });
      return;
    }
    scheduleReconnect();
  };
}

// Exponential backoff with jitter: ~1s, 2s, 4s ... capped at 30s
function scheduleReconnect() {
  setStatus("reconnecting");
  const base = Math.min(30000, 1000 * 2 ** reconnectAttempt);
  const delay = base / 2 + Math.random() * (base / 2);
  reconnectAttempt++;
  netLog("event", `reconnecting in ${(delay / 1000).toFixed(1)}s (backoff step ${reconnectAttempt})`);
  reconnectAt = Date.now() + delay;
  updateBanner();
  reconnectTimer = setTimeout(connect, delay);
}

// Reconnect right away when the computer gets its network back
window.addEventListener("online", () => {
  if (token && !ws && !signingOut) {
    reconnectAttempt = 0;
    connect();
  }
});

// Demo button: cut the connection to show reconnect + catch-up
dropBtn.addEventListener("click", () => {
  if (ws) ws.close(4000, "manual drop");
});

async function handleFrame(frame) {
  // Server said we're sending too fast: keep the message queued and retry shortly
  if (frame.type === "error" && frame.code === "rate_limited") {
    const p = pending.get(frame.msgId);
    if (p) {
      p.sent = false;
      clearTimeout(pumpTimer);
      pumpTimer = setTimeout(pumpQueue, 2000);
    }
    sendError.textContent = RATE_MSG;
    return;
  }

  switch (frame.type) {
    case "ready":
      ready = true;
      reconnectAttempt = 0;
      setStatus("connected");
      updateComposer();
      await catchUp();
      resendPending();
      break;

    case "msg":
      if (frame.userId === user.id) pending.delete(frame.msgId); // our own echo
      addMessages(frame.roomId, [frame]);
      if (frame.roomId !== currentRoomId) {
        unread.add(frame.roomId);
        renderRooms();
      }
      break;

    case "ack":
      if (pending.delete(frame.msgId)) renderMessages();
      break;

    case "error":
      // Only temporary errors stay queued; permanent errors (including rate_limited) are dropped.
      if (frame.msgId && frame.code !== "unavailable") pending.delete(frame.msgId);
      sendError.textContent = errorText(frame.code);
      renderMessages();
      break;
  }
}

function errorText(code) {
  switch (code) {
    case "not_member": return "You're not a member of that room anymore.";
    case "invalid_msg": return "That message couldn't be sent (1-2000 characters).";
    case "rate_limited": return "You're sending messages too fast.";
    case "unavailable": return "Server is busy. Your message will be resent.";
    default: return "Something went wrong sending that message.";
  }
}

// After every (re)connect: refresh rooms, then fetch anything missed
async function catchUp() {
  try {
    await loadRooms();

    for (const roomId of [...loadedRooms]) {
      if (isJoined(roomId)) await fetchMessages(roomId);
      else forgetRoom(roomId);
    }

    if (!currentRoomId || !isJoined(currentRoomId)) {
      const first = rooms.find((r) => r.joined);
      if (first) await openRoom(first.id);
      else showNoRoom();
    } else if (!loadedRooms.has(currentRoomId)) {
      await openRoom(currentRoomId);
    }

    renderRooms();
    renderMessages();
  } catch (err) {
    if (!signingOut) sendError.textContent = `Couldn't load messages: ${err.message}`;
  }
}

// The server allows 10 messages per 10 seconds per socket.
// We stay just under that, so a big queue after reconnecting goes out in waves instead of getting rejected.
const SEND_LIMIT = 9;
const SEND_WINDOW_MS = 10000;
const RATE_MSG = "Sending a bit slower to stay under the server's rate limit...";
let sendTimes = [];
let pumpTimer = null;

// New socket: everything not yet acked gets sent again (the server ignores duplicates by msgId)
function resendPending() {
  sendTimes = []; // the limit is per socket, so a new socket starts fresh
  for (const p of pending.values()) p.sent = false;
  pumpQueue();
}

function sendFrame() {
  pumpQueue();
}

// Sends queued messages in order, as fast as the rate limit allows
function pumpQueue() {
  clearTimeout(pumpTimer);
  pumpTimer = null;
  if (!ws || !ready) return;

  const now = Date.now();
  sendTimes = sendTimes.filter((t) => now - t < SEND_WINDOW_MS);

  for (const [msgId, p] of pending) {
    if (p.sent) continue;
    if (sendTimes.length >= SEND_LIMIT) {
      const wait = SEND_WINDOW_MS - (now - sendTimes[0]) + 50;
      netLog("event", `throttling: next send in ${(wait / 1000).toFixed(1)}s`);
      sendError.textContent = RATE_MSG;
      pumpTimer = setTimeout(pumpQueue, wait);
      return;
    }
    const frame = { type: "msg", roomId: p.roomId, msgId, text: p.text };
    ws.send(JSON.stringify(frame));
    netLog("out", describeFrame(frame));
    p.sent = true;
    sendTimes.push(now);
  }

  if (sendError.textContent === RATE_MSG) sendError.textContent = "";
}

// ---------- Rooms ----------
async function loadRooms() {
  const data = await api("/rooms");
  rooms = data.rooms;
  renderRooms();
}

async function fetchMessages(roomId) {
  // First load of a room: last 50 messages. After that: only what's new.
  const after = loadedRooms.has(roomId) ? lastSeq(roomId) : 0;
  const data = await api(`/rooms/${roomId}/messages?after=${after}`);

  // Our lastSeq is ahead of the server: the server's data was reset
  if (after > data.headSeq) {
    messages.delete(roomId);
    loadedRooms.delete(roomId);
    return fetchMessages(roomId);
  }

  addMessages(roomId, data.messages);
  loadedRooms.add(roomId);
}

function addMessages(roomId, list) {
  if (!messages.has(roomId)) messages.set(roomId, new Map());
  const map = messages.get(roomId);
  for (const m of list) map.set(m.seq, m); // keyed by seq, so duplicates can't appear twice
  if (roomId === currentRoomId) renderMessages();
}

async function openRoom(roomId) {
  currentRoomId = roomId;
  unread.delete(roomId);
  sendError.textContent = "";
  renderRooms();
  renderMessages();

  if (!loadedRooms.has(roomId)) {
    try {
      await fetchMessages(roomId);
    } catch (err) {
      sendError.textContent = err.message;
    }
    renderMessages();
  }
  messageInput.focus();
}

function showNoRoom() {
  currentRoomId = null;
  renderRooms();
  renderMessages();
}

function forgetRoom(roomId) {
  messages.delete(roomId);
  loadedRooms.delete(roomId);
  unread.delete(roomId);
  for (const [msgId, p] of pending) if (p.roomId === roomId) pending.delete(msgId);
}

async function joinRoom(roomId) {
  roomError.textContent = "";
  try {
    await api(`/rooms/${roomId}/join`, { method: "POST" });
    await loadRooms();
    await openRoom(roomId);
  } catch (err) {
    roomError.textContent = err.message;
  }
}

leaveBtn.addEventListener("click", async () => {
  const roomId = currentRoomId;
  if (!roomId) return;
  try {
    await api(`/rooms/${roomId}/leave`, { method: "POST" });
    forgetRoom(roomId);
    currentRoomId = null;
    await loadRooms();
    const first = rooms.find((r) => r.joined);
    if (first) await openRoom(first.id);
    else showNoRoom();
  } catch (err) {
    sendError.textContent = err.message;
  }
});

createForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  roomError.textContent = "";
  const name = roomNameInput.value.trim().toLowerCase();

  if (!/^[a-z0-9][a-z0-9 _-]{0,29}$/.test(name)) {
    roomError.textContent = "1-30 characters: letters, numbers, spaces, - or _";
    return;
  }

  try {
    const data = await api("/rooms", { method: "POST", body: { name } });
    roomNameInput.value = "";
    await loadRooms();
    await openRoom(data.room.id);
  } catch (err) {
    roomError.textContent = err.status === 409 ? "A room with that name already exists." : err.message;
  }
});

// ---------- Rendering ----------
function renderRooms() {
  myRoomsEl.innerHTML = "";
  otherRoomsEl.innerHTML = "";

  const sorted = [...rooms].sort((a, b) => a.name.localeCompare(b.name));
  for (const room of sorted) {
    const li = document.createElement("li");

    if (room.joined) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "room" + (room.id === currentRoomId ? " active" : "") + (unread.has(room.id) ? " unread" : "");
      const hash = document.createElement("span");
      hash.className = "hash";
      hash.textContent = "#";
      const label = document.createElement("span");
      label.className = "name";
      label.textContent = room.name;
      btn.append(hash, label);
      if (unread.has(room.id)) {
        const dot = document.createElement("span");
        dot.className = "dot";
        btn.append(dot);
      }
      btn.addEventListener("click", () => openRoom(room.id));
      li.append(btn);
      myRoomsEl.append(li);
    } else {
      li.className = "browse";
      const name = document.createElement("span");
      const hash = document.createElement("span");
      hash.className = "hash";
      hash.textContent = "#";
      const count = document.createElement("span");
      count.className = "count";
      count.textContent = `${room.members} ${room.members === 1 ? "member" : "members"}`;
      name.append(hash, room.name, count);

      const join = document.createElement("button");
      join.type = "button";
      join.className = "small";
      join.textContent = "Join";
      join.addEventListener("click", () => joinRoom(room.id));

      li.append(name, join);
      otherRoomsEl.append(li);
    }
  }

  if (!otherRoomsEl.children.length) {
    const li = document.createElement("li");
    li.className = "muted";
    li.textContent = "You're in every room.";
    otherRoomsEl.append(li);
  }
}

// ---------- Avatars (generated from the name, so every user gets their own pattern) ----------
function hashString(s) {
  let h = 2166136261;
  for (const ch of s) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function userHue(name) {
  return hashString(name.toLowerCase()) % 360;
}

// 5x5 mirrored pattern (like GitHub's default avatars), drawn as an SVG
function avatar(name, size = 34) {
  const NS = "http://www.w3.org/2000/svg";
  const hue = userHue(name);
  const bits = hashString(name.toLowerCase() + "#pattern");

  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 5 5");
  svg.setAttribute("width", size);
  svg.setAttribute("height", size);
  svg.setAttribute("class", "avatar");
  svg.setAttribute("aria-hidden", "true");

  const bg = document.createElementNS(NS, "rect");
  bg.setAttribute("width", 5);
  bg.setAttribute("height", 5);
  bg.setAttribute("fill", `hsl(${hue} 35% 16%)`);
  svg.append(bg);

  let filled = 0;
  for (let x = 0; x < 3; x++) {
    for (let y = 0; y < 5; y++) {
      if (!((bits >> (x * 5 + y)) & 1)) continue;
      filled++;
      for (const col of x === 2 ? [2] : [x, 4 - x]) {
        const cell = document.createElementNS(NS, "rect");
        cell.setAttribute("x", col);
        cell.setAttribute("y", y);
        cell.setAttribute("width", 1);
        cell.setAttribute("height", 1);
        cell.setAttribute("fill", `hsl(${hue} 70% 62%)`);
        svg.append(cell);
      }
    }
  }
  if (!filled) {
    const dot = document.createElementNS(NS, "rect");
    dot.setAttribute("x", 2);
    dot.setAttribute("y", 2);
    dot.setAttribute("width", 1);
    dot.setAttribute("height", 1);
    dot.setAttribute("fill", `hsl(${hue} 70% 62%)`);
    svg.append(dot);
  }
  return svg;
}

// ---------- Messages ----------
const GROUP_GAP_MS = 5 * 60 * 1000; // messages within 5 minutes from the same person are grouped
const seenKeys = new Set();          // msgIds already on screen (only new ones animate in)
let lastRenderedRoom = null;

function dayLabel(date) {
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return "Today";
  if (date.toDateString() === yesterday.toDateString()) return "Yesterday";
  return date.toLocaleDateString([], { weekday: "long", month: "short", day: "numeric" });
}

function renderMessages() {
  const room = rooms.find((r) => r.id === currentRoomId);
  roomTitle.textContent = room ? `#${room.name}` : "Pick a room";
  roomSub.textContent = room
    ? `${room.members} ${room.members === 1 ? "member" : "members"} · ordered by seq`
    : "";
  leaveBtn.hidden = !room;
  updateComposer();

  messageList.innerHTML = "";
  if (!room) return;

  // Switching rooms: don't animate the whole history in
  const animate = lastRenderedRoom === room.id;
  lastRenderedRoom = room.id;

  // Always sort by seq, never by time
  const saved = [...(messages.get(room.id)?.values() ?? [])].sort((a, b) => a.seq - b.seq);
  const savedIds = new Set(saved.filter((m) => m.userId === user.id).map((m) => m.msgId));

  const items = saved.map((m) => ({
    key: m.msgId,
    userId: m.userId,
    from: m.from,
    text: m.text,
    time: new Date(m.serverTs),
    seq: m.seq,
    pending: false,
  }));

  // Messages we sent that the server hasn't confirmed yet go at the end
  for (const [msgId, p] of pending) {
    if (p.roomId === room.id && !savedIds.has(msgId)) {
      items.push({ key: msgId, userId: user.id, from: user.displayName, text: p.text, time: new Date(), seq: null, pending: true });
    }
  }

  if (!items.length) {
    const li = document.createElement("li");
    li.className = "empty";
    li.innerHTML =
      '<svg class="logo-mark" viewBox="0 0 32 32" aria-hidden="true">' +
      '<path d="M6 5h20a3 3 0 0 1 3 3v13a3 3 0 0 1-3 3H14l-6 5v-5H6a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3z" />' +
      '<path d="M13 11.5a3 3 0 1 1 4.2 2.7c-.8.4-1.2 1-1.2 1.8v.5" /><circle cx="16" cy="19.6" r="1.1" /></svg>' +
      "<strong>No messages yet</strong><span>Be the first to say something.</span>";
    messageList.append(li);
    return;
  }

  let prev = null;
  for (const item of items) {
    // Date divider when the day changes
    const day = item.time.toDateString();
    if (!prev || prev.time.toDateString() !== day) {
      const divider = document.createElement("li");
      divider.className = "divider";
      divider.textContent = dayLabel(item.time);
      messageList.append(divider);
      prev = null;
    }

    // Same person, within 5 minutes, same day -> continue the group (no avatar/name)
    const continued = prev && prev.userId === item.userId && item.time - prev.time < GROUP_GAP_MS;
    const li = messageRow(item, continued);
    if (animate && !seenKeys.has(item.key)) li.classList.add("fresh");
    seenKeys.add(item.key);
    messageList.append(li);
    prev = item;
  }

  messageList.scrollTop = messageList.scrollHeight;
}

function messageRow(item, continued) {
  const mine = item.userId === user.id;
  const timeText = item.time.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

  const li = document.createElement("li");
  li.className = "msg" + (mine ? " mine" : "") + (continued ? " cont" : "") + (item.pending ? " pending" : "");
  li.title = item.pending ? "Waiting for the server to confirm" : `${timeText} · seq ${item.seq}`;

  const slot = document.createElement("div");
  slot.className = "av-slot";
  if (!continued && !mine) slot.append(avatar(item.from));

  const body = document.createElement("div");
  body.className = "msg-body";

  if (!continued || item.pending) {
    const head = document.createElement("div");
    head.className = "msg-head";

    if (!mine) {
      const from = document.createElement("span");
      from.className = "from";
      from.style.color = `hsl(${userHue(item.from)} 70% 68%)`;
      from.textContent = item.from;
      head.append(from);
    }

    if (item.pending) {
      const sending = document.createElement("span");
      sending.className = "sending";
      sending.textContent = "sending";
      head.append(sending);
    } else {
      const time = document.createElement("span");
      time.className = "time";
      time.textContent = timeText;
      const seq = document.createElement("span");
      seq.className = "seq";
      seq.textContent = `#${item.seq}`;
      head.append(time, seq);
      if (mine) {
        const check = document.createElement("span");
        check.className = "check";
        check.textContent = "✓";
        check.title = "Saved by the server";
        head.append(check);
      }
    }
    body.append(head);
  }

  const bubble = document.createElement("div");
  bubble.className = "bubble";
  bubble.textContent = item.text; // textContent, not innerHTML, so users can't inject HTML
  body.append(bubble);

  li.append(slot, body);
  return li;
}

function updateComposer() {
  const room = rooms.find((r) => r.id === currentRoomId);
  // You can type even while offline: messages queue up and send after reconnecting
  messageInput.disabled = sendBtn.disabled = !room;
  if (room) {
    messageInput.placeholder = ready
      ? `Message #${room.name}`
      : "Offline - messages will send when reconnected";
  }
}

// ---------- Sending ----------
sendForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const text = messageInput.value.trim();
  if (!text || !currentRoomId) return;

  const msgId = uuid();
  pending.set(msgId, { roomId: currentRoomId, text });
  messageInput.value = "";
  sendError.textContent = "";
  renderMessages();
  sendFrame(msgId); // if offline, resendPending() sends it after reconnecting
});

// ---------- Start ----------
if (token && user) startChat();