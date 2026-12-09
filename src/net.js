// Cliente Colyseus para matchmaking, draft y sincronización en partida.
import { Client } from "@colyseus/sdk";

export function defaultServerUrl() {
  const saved = localStorage.getItem("moba.server");
  if (saved) return saved;
  const host = typeof location !== "undefined" && location.hostname && location.hostname !== "localhost" ? location.hostname : "192.168.0.186";
  return `ws://${host}:2567`;
}

export async function connectMatch({ url, mode, name }) {
  const serverUrl = (url || defaultServerUrl()).trim();
  localStorage.setItem("moba.server", serverUrl);
  const client = new Client(serverUrl);
  const room = await client.joinOrCreate("moba", { mode, name });
  return {
    room,
    get sessionId() {
      return room.sessionId;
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
      return room.leave();
    },
  };
}
