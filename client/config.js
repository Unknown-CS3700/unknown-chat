// Picks which backend the frontend talks to, so nobody has to edit this file.
//
// Default:
//   Opened with Live Server / a local dev server  -> mock server (npm run mock)
//   Served by the backend itself (e.g. deployed)  -> the same server that served the page
//
// Override by adding ?server=... to the URL (it's remembered until you change it):
//   ?server=mock                     -> http://localhost:8080   (mock, no database)
//   ?server=real                     -> https://localhost:8443  (real server on this computer)
//   ?server=https://your-host.com    -> any other backend
//   ?server=auto                     -> forget the override, go back to the default
(function () {
  const PRESETS = {
    mock: "http://localhost:8080",
    real: "https://localhost:8443",
  };
  const DEV_PORTS = ["5500", "5501", "5173", "3000"]; // Live Server, Vite, `npx serve`

  const params = new URLSearchParams(location.search);
  let choice = params.get("server");
  try {
    if (choice === "auto") localStorage.removeItem("uc_server");
    else if (choice) localStorage.setItem("uc_server", choice);
    else choice = localStorage.getItem("uc_server");
  } catch {
    // storage blocked: just use the URL parameter for this visit
  }
  if (choice === "auto") choice = null;

  let api;
  let label;
  if (choice) {
    api = PRESETS[choice] || choice;
    label = PRESETS[choice] ? choice : "custom";
  } else if (location.protocol === "file:" || DEV_PORTS.includes(location.port)) {
    api = PRESETS.mock;
    label = "mock (default for local dev)";
  } else {
    api = location.origin;
    label = "same server as this page";
  }

  api = api.replace(/\/+$/, "");
  window.CHAT_CONFIG = {
    API_URL: api,
    WS_URL: api.replace(/^http/, "ws") + "/ws", // http -> ws, https -> wss
    LABEL: label,
  };
})();