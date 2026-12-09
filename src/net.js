// Cliente Colyseus para matchmaking, draft y sincronización en partida.
import { Client } from "@colyseus/sdk";

export const DEFAULT_SERVER = "wss://moba-1-enhz.onrender.com";
const STORAGE_KEY = "moba.server.v3";

export function defaultServerUrl() {
  return localStorage.getItem(STORAGE_KEY) || DEFAULT_SERVER;
}

export async function connectMatch({ url, mode, name }) {
  const serverUrl = (url || defaultServerUrl()).trim();
  localStorage.setItem(STORAGE_KEY, serverUrl);
  const client = new Client(serverUrl);
  const room = await client.joinOrCreate("moba", { mode, name });

  let ping = null;
  room.onMessage("pong", (t0) => {
    ping = Math.max(1, Math.round(performance.now() - t0));
  });
  const sendPing = () => {
    try {
      room.send("ping", performance.now());
    } catch {}
  };
  sendPing();
  const pingTimer = setInterval(sendPing, 2000);

  return {
    room,
    get sessionId() {
      return room.sessionId;
    },
    get ping() {
      return ping;
    },
    startWithBots() {
      room.send("startWithBots");
    },
    pickHero(heroId) {
      room.send("pickHero", { heroId });
    },
    sendInput(input) {
      room.send("input", input);
    },
    sendState(snapshot) {
      room.send("state", snapshot);
    },
    sendFx(ev) {
      room.send("fxEvent", ev);
    },
    leave() {
      clearInterval(pingTimer);
      return room.leave();
    },
  };
}
