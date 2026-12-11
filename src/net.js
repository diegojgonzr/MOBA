// Cliente Colyseus para matchmaking, draft y sincronización en partida.
// La librería se carga solo al conectar: al importarla abre el almacenamiento del navegador,
// y en páginas sin él (vista previa aislada) rompía el juego aunque se jugara solo contra la IA.

export const DEFAULT_SERVER = "wss://moba-1-enhz.onrender.com";
const STORAGE_KEY = "moba.server.v3";

export function defaultServerUrl() {
  try {
    return localStorage.getItem(STORAGE_KEY) || DEFAULT_SERVER;
  } catch {
    return DEFAULT_SERVER; // página sin almacenamiento
  }
}

export async function connectMatch({ url, mode, name }) {
  const serverUrl = (url || defaultServerUrl()).trim();
  try {
    localStorage.setItem(STORAGE_KEY, serverUrl);
  } catch {}
  const { Client } = await import("@colyseus/sdk");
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
    setSpell(spell) {
      room.send("setSpell", { spell });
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
    connectTikTok(username) {
      room.send("tiktokConnect", { username });
    },
    disconnectTikTok() {
      room.send("tiktokDisconnect");
    },
    testTikTok(type, team) {
      room.send("tiktokTest", { type, team });
    },
    leave() {
      clearInterval(pingTimer);
      return room.leave();
    },
  };
}
