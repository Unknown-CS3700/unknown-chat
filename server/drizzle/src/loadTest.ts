import WebSocket from "ws";

const CLIENT_COUNT = 25;

let connected = 0;

for (let i = 0; i < CLIENT_COUNT; i++) {
  const ws = new WebSocket("ws://localhost:8080/ws");

  ws.on("open", () => {
    connected++;
    console.log(`Client ${i} connected`);

    if (connected === CLIENT_COUNT) {
      console.log(
        `Successfully connected ${CLIENT_COUNT} concurrent clients`
      );
    }
  });

  ws.on("error", (err) => {
    console.error(`Client ${i} failed:`, err);
  });
}