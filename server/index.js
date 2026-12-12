// Servidor multijugador en tiempo real con Colyseus para Leyendas del Carril.
// Ejecuta matchmaking, sala de espera, draft por turnos y retransmisión de entradas/estado.
import http from "node:http";
import os from "node:os";
import { Server, Room } from "@colyseus/core";
import { WebSocketTransport } from "@colyseus/ws-transport";
import { TikTokLiveConnection, WebcastEvent } from "tiktok-live-connector";
import { MODES } from "../src/map.js";
import { HEROES, ROLES } from "../src/heroes.js";

const PORT = Number(process.env.PORT) || 2567;
const ROLES_LIST = Object.keys(ROLES);

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

class MobaRoom extends Room {
  onCreate(options) {
    this.mode = MODES[options?.mode] ? options.mode : "classic";
    this.purpose = options?.purpose === "tiktok" ? "tiktok" : "match";
    this.teamSize = MODES[this.mode].teamSize;
    this.maxClients = this.purpose === "tiktok" ? 1 : this.teamSize * 2;
    // La conexión de TikTok de una partida contra bots no es una sala multijugador.
    if (this.purpose === "tiktok") this.setPrivate(true);
    this.phase = "waiting"; // waiting | pick | playing
    this.players = new Map(); // sessionId -> { sessionId, name, team, index }
    this.disconnected = new Set();
    this.hostId = null;
    this.teams = null;
    this.order = [];
    this.turnIndex = -1;
    this.turnTimer = null;
    this.turnLeft = 15;
    this.waitTimer = null;
    this.tiktok = null;
    this.tiktokUser = "";
    this.tiktokLikes = 0;
    this.tiktokGifts = {};
    this.matchStarted = false;

    this.setMetadata({ mode: this.mode, purpose: this.purpose, phase: this.phase });

    // El cliente pide el estado después de instalar sus oyentes, incluso si ya empezó el draft.
    this.onMessage("requestLobbyState", (client) => {
      this.sendCurrentLobby(client);
      if (this.phase === "playing") client.send("hostConnection", this.hostConnection());
    });

    this.onMessage("startWithBots", (client) => {
      if (this.phase === "waiting" && client.sessionId === this.hostId) {
        this.beginPick();
      }
    });

    this.onMessage("pickHero", (client, data) => {
      if (this.phase !== "pick") return;
      const slot = this.order[this.turnIndex];
      if (!slot || slot.sessionId !== client.sessionId) return;
      const id = data?.heroId;
      if (!HEROES.some((h) => h.id === id)) return;
      if (this.teams[slot.team].some((s) => s !== slot && s.heroId === id)) return;
      this.lockIn(slot, id);
    });

    this.onMessage("setSpell", (client, data) => {
      if (!this.teams) return;
      const slot = [...this.teams.blue, ...this.teams.red].find((s) => s.sessionId === client.sessionId);
      if (slot && typeof data?.spell === "string") slot.spell = data.spell;
    });

    this.onMessage("input", (client, data) => {
      if (this.phase !== "playing" || !this.hostId) return;
      if (client.sessionId === this.hostId) return;
      const hostClient = this.clients.find((c) => c.sessionId === this.hostId);
      hostClient?.send("remoteInput", { sessionId: client.sessionId, input: data });
    });

    this.onMessage("state", (client, snapshot) => {
      if (this.phase !== "playing" || client.sessionId !== this.hostId) return;
      this.broadcast("state", snapshot, { except: client });
    });

    this.onMessage("fxEvent", (client, ev) => {
      if (this.phase !== "playing" || client.sessionId !== this.hostId) return;
      this.broadcast("fxEvent", ev, { except: client });
    });

    this.onMessage("ping", (client, t) => {
      client.send("pong", t);
    });

    this.onMessage("tiktokConnect", (client, data) => {
      if (this.hostId && client.sessionId !== this.hostId) return;
      const username = String(data?.username || "").trim().replace(/^@+/, "");
      if (!username) return;
      this.connectTikTok(username);
    });

    this.onMessage("setTikTokGifts", (client, map) => {
      if (this.hostId && client.sessionId !== this.hostId) return;
      if (map && typeof map === "object") this.tiktokGifts = map;
    });

    this.onMessage("tiktokDisconnect", (client) => {
      if (this.hostId && client.sessionId !== this.hostId) return;
      this.disconnectTikTok();
    });

    this.onMessage("tiktokTest", (client, data) => {
      if (client.sessionId !== this.hostId) return;
      const kind = data?.type || "minions";
      this.broadcast("tiktokEvent", { type: kind, team: data?.team || "blue", user: "TikTokDemo", gift: data?.gift || "Rosa" });
    });
  }

  async connectTikTok(username) {
    this.disconnectTikTok();
    this.tiktokUser = username;
    this.tiktokLikes = 0;
    this.broadcast("tiktokStatus", { status: "connecting", username });
    const conn = new TikTokLiveConnection(username, { processInitialData: false });
    this.tiktok = conn;

    conn.on(WebcastEvent.CHAT, (data) => {
      const text = String(data?.comment || "").trim().toLowerCase();
      const user = data?.user?.nickname || data?.user?.uniqueId || "Espectador";
      if (text.includes("!azul")) this.broadcast("tiktokEvent", { type: "minions", team: "blue", user });
      else if (text.includes("!rojo")) this.broadcast("tiktokEvent", { type: "minions", team: "red", user });
      else if (text.includes("!curar") || text.includes("!heal")) this.broadcast("tiktokEvent", { type: "heal", user });
      else if (text.includes("!hielo")) this.broadcast("tiktokEvent", { type: "iceAge", user, dur: 30 });
      else if (text.includes("!escudo")) this.broadcast("tiktokEvent", { type: "shieldWall", user, dur: 25 });
      else if (text.includes("!xp")) this.broadcast("tiktokEvent", { type: "xpBoost", user });
    });

    conn.on(WebcastEvent.LIKE, (data) => {
      const user = data?.user?.nickname || data?.user?.uniqueId || "Fan";
      this.tiktokLikes += Number(data?.likeCount || 1);
      if (this.tiktokLikes >= 25) {
        this.tiktokLikes = 0;
        this.broadcast("tiktokEvent", { type: "like", user, count: 25 });
      }
    });

    conn.on(WebcastEvent.FOLLOW, (data) => {
      const user = data?.user?.nickname || data?.user?.uniqueId || "Nuevo seguidor";
      this.broadcast("tiktokEvent", { type: "heal", user, follow: true });
    });

    conn.on(WebcastEvent.GIFT, (data) => {
      if (data?.giftType === 1 && !data?.repeatEnd) return;
      const user = data?.user?.nickname || data?.user?.uniqueId || "Espectador";
      const gift = data?.giftName || "Regalo";
      const gLow = gift.toLowerCase();
      const diamonds = Number(data?.diamondCount || 1) * Number(data?.repeatCount || 1);
      // Revisar asignación por valor en monedas (primero coincidencia exacta; si no, el mayor umbral <= monedas)
      const entries = Object.entries(this.tiktokGifts || {}).filter(([, c]) => Number(c) > 0);
      if (entries.length) {
        const exact = entries.filter(([, c]) => Number(c) === diamonds);
        if (exact.length) {
          const [evKey] = exact[Math.floor(Math.random() * exact.length)];
          this.broadcast("tiktokEvent", { type: evKey, user, gift, diamonds });
          return;
        }
        const under = entries.filter(([, c]) => Number(c) <= diamonds).sort((a, b) => Number(b[1]) - Number(a[1]));
        if (under.length) {
          const topCoins = Number(under[0][1]);
          const tied = under.filter(([, c]) => Number(c) === topCoins);
          const [evKey] = tied[Math.floor(Math.random() * tied.length)];
          this.broadcast("tiktokEvent", { type: evKey, user, gift, diamonds });
          return;
        }
      }
      if (gLow.includes("meteor") || (diamonds >= 15 && diamonds < 25)) {
        this.broadcast("tiktokEvent", { type: "meteorRain", user, gift, diamonds, dur: 120 });
      } else if (gLow.includes("terremoto") || gLow.includes("earth") || (diamonds >= 8 && diamonds < 15)) {
        this.broadcast("tiktokEvent", { type: "earthquake", user, gift, diamonds, dur: 60 });
      } else if (diamonds >= 50) {
        const big = ["boss", "nuke", "titanMode", "chaosWave"];
        const pick = big[Math.floor(Math.random() * big.length)];
        this.broadcast("tiktokEvent", { type: pick, user, gift, diamonds, dur: 30 });
      } else if (diamonds >= 25) {
        const mid = ["lightningStorm", "noCooldown", "reviveAll", "vampire"];
        const pick = mid[Math.floor(Math.random() * mid.length)];
        this.broadcast("tiktokEvent", { type: pick, user, gift, diamonds, dur: 30 });
      } else if (diamonds >= 2) {
        const low = ["goldRush", "frenzy", "iceAge", "shieldWall", "xpBoost"];
        const pick = low[Math.floor(Math.random() * low.length)];
        this.broadcast("tiktokEvent", { type: pick, user, gift, diamonds, dur: 35 });
      } else {
        this.broadcast("tiktokEvent", { type: "buff", user, gift, diamonds });
      }
    });

    conn.on(WebcastEvent.STREAM_END, () => {
      this.disconnectTikTok();
    });

    try {
      await conn.connect();
      if (this.tiktok === conn) {
        this.broadcast("tiktokStatus", { status: "connected", username });
      }
    } catch (err) {
      if (this.tiktok === conn) {
        this.tiktok = null;
        this.broadcast("tiktokStatus", { status: "error", username, error: err?.message || "No se pudo conectar (¿está en directo?)" });
      }
    }
  }

  disconnectTikTok() {
    if (this.tiktok) {
      try {
        this.tiktok.disconnect();
      } catch {}
      this.tiktok = null;
    }
    if (this.tiktokUser) {
      this.tiktokUser = "";
      this.broadcast("tiktokStatus", { status: "disconnected", username: "" });
    }
  }

  onJoin(client, options) {
    if (this.phase !== "waiting") {
      throw new Error("La partida ya ha comenzado");
    }
    const blueCount = [...this.players.values()].filter((p) => p.team === "blue").length;
    const redCount = [...this.players.values()].filter((p) => p.team === "red").length;
    const team = blueCount <= redCount ? "blue" : "red";
    const usedIndices = new Set([...this.players.values()].filter((p) => p.team === team).map((p) => p.index));
    let index = 0;
    while (usedIndices.has(index)) index++;

    const name = String(options?.name || `Jugador ${this.players.size + 1}`).slice(0, 16);
    const info = { sessionId: client.sessionId, name, team, index };
    this.players.set(client.sessionId, info);
    if (!this.hostId) this.hostId = client.sessionId;

    this.broadcastLobby();

    if (this.purpose === "tiktok") return;
    if (this.players.size >= this.maxClients) {
      this.beginPick();
    } else if (!this.waitTimer) {
      // Espera hasta 20s por más jugadores; el anfitrión puede pulsar "Empezar ya" antes.
      this.waitTimer = this.clock.setTimeout(() => {
        if (this.phase === "waiting") this.beginPick();
      }, 20000);
    }
  }

  onDrop(client) {
    // Reservar la misma plaza durante cortes breves; no cambiar de anfitrión todavía.
    this.disconnected.add(client.sessionId);
    this.broadcast("playerConnection", { sessionId: client.sessionId, hostId: this.hostId, connected: false });
    if (client.sessionId === this.hostId) this.broadcast("hostConnection", this.hostConnection());
    this.allowReconnection(client, 45).catch(() => {});
  }

  onReconnect(client) {
    this.disconnected.delete(client.sessionId);
    this.broadcast("playerConnection", { sessionId: client.sessionId, hostId: this.hostId, connected: true });
    if (client.sessionId === this.hostId) this.broadcast("hostConnection", this.hostConnection());
    client.send("hostConnection", this.hostConnection());
    // Un jugador que cayó durante el draft necesita el turno más reciente.
    if (this.phase !== "playing" || !this.matchStarted) this.sendCurrentLobby(client);
  }

  onLeave(client) {
    if (!this.players.has(client.sessionId)) return;
    this.disconnected.delete(client.sessionId);
    this.players.delete(client.sessionId);
    if (this.hostId === client.sessionId) {
      this.hostId = this.players.keys().next().value ?? null;
    }
    if (this.phase === "waiting") {
      this.broadcastLobby();
    } else if (this.phase === "playing") {
      this.broadcast("playerLeft", { sessionId: client.sessionId, hostId: this.hostId });
      this.broadcast("hostConnection", this.hostConnection());
    }
  }

  hostConnection() {
    return { hostId: this.hostId, connected: !!this.hostId && !this.disconnected.has(this.hostId) };
  }

  onDispose() {
    this.disconnectTikTok();
    this.turnTimer?.clear();
    this.waitTimer?.clear();
  }

  lobbyData() {
    return { mode: this.mode, maxClients: this.maxClients, hostId: this.hostId, players: [...this.players.values()] };
  }

  sendCurrentLobby(client) {
    if (this.phase === "waiting") client.send("lobbyState", this.lobbyData());
    else if (this.phase === "pick") client.send("pickState", this.pickData());
    else if (this.phase === "playing" && this.teams) {
      if (this.matchStarted) client.send("startMatch", { mode: this.mode, hostId: this.hostId, blue: this.teams.blue, red: this.teams.red });
      else client.send("pickState", { teams: this.teams, turnIndex: this.turnIndex, turnLeft: 0, done: true, hostId: this.hostId });
    }
  }

  broadcastLobby() {
    this.broadcast("lobbyState", this.lobbyData());
  }

  beginPick() {
    if (this.phase !== "waiting") return;
    this.waitTimer?.clear();
    this.phase = "pick";
    this.lock();
    this.setMetadata({ mode: this.mode, purpose: this.purpose, phase: this.phase });

    const n = this.teamSize;
    const makeTeam = (team) => {
      const roles = shuffle([...ROLES_LIST]).slice(0, n);
      return roles.map((role, i) => {
        const human = [...this.players.values()].find((p) => p.team === team && p.index === i);
        return {
          team,
          role,
          heroId: null,
          sessionId: human ? human.sessionId : null,
          isPlayer: !!human,
          label: human ? human.name : `${team === "blue" ? "Aliado" : "Rival"} ${i + 1}`,
        };
      });
    };

    this.teams = { blue: makeTeam("blue"), red: makeTeam("red") };
    this.order = [];
    const next = { blue: 0, red: 0 };
    let side = "blue";
    let take = 1;
    while (this.order.length < n * 2) {
      for (let k = 0; k < take && next[side] < n; k++) this.order.push(this.teams[side][next[side]++]);
      side = side === "blue" ? "red" : "blue";
      take = 2;
    }

    this.turnIndex = -1;
    this.nextTurn();
  }

  nextTurn() {
    this.turnTimer?.clear();
    this.turnIndex++;
    const slot = this.order[this.turnIndex];
    if (!slot) {
      this.phase = "playing";
      this.broadcast("pickState", { teams: this.teams, turnIndex: this.turnIndex, turnLeft: 0, done: true, hostId: this.hostId });
      this.clock.setTimeout(() => {
        this.matchStarted = true;
        this.broadcast("startMatch", {
          mode: this.mode,
          hostId: this.hostId,
          blue: this.teams.blue,
          red: this.teams.red,
        });
      }, 12800);
      return;
    }

    this.turnLeft = 15;
    this.broadcastPick();

    if (!slot.sessionId) {
      this.clock.setTimeout(() => {
        const want = HEROES.find((h) => h.role === slot.role) ?? HEROES[0];
        const pool = HEROES.filter((h) => !this.teams[slot.team].some((s) => s !== slot && s.heroId === h.id));
        const pick = pool.includes(want) ? want : pool[Math.floor(Math.random() * pool.length)];
        this.lockIn(slot, pick.id);
      }, 900 + Math.random() * 1000);
    } else {
      this.turnTimer = this.clock.setInterval(() => {
        this.turnLeft -= 1;
        this.broadcast("turnTick", { turnLeft: Math.max(0, this.turnLeft) });
        if (this.turnLeft <= 0) {
          const want = HEROES.find((h) => h.role === slot.role) ?? HEROES[0];
          const pool = HEROES.filter((h) => !this.teams[slot.team].some((s) => s !== slot && s.heroId === h.id));
          const pick = pool.includes(want) ? want : pool[0];
          this.lockIn(slot, pick.id);
        }
      }, 1000);
    }
  }

  lockIn(slot, heroId) {
    if (slot.heroId) return;
    slot.heroId = heroId;
    this.nextTurn();
  }

  pickData() {
    return {
      teams: this.teams,
      turnIndex: this.turnIndex,
      turnLeft: this.turnLeft,
      orderSlot: this.order[this.turnIndex] ?? null,
      done: false,
      hostId: this.hostId,
    };
  }

  broadcastPick() {
    this.broadcast("pickState", this.pickData());
  }
}

const server = http.createServer();

const gameServer = new Server({
  // El límite predeterminado de 4 KiB cierra una sala 5v5 al crecer sus instantáneas.
  // Sigue existiendo un límite para evitar mensajes arbitrariamente grandes.
  transport: new WebSocketTransport({ server, perMessageDeflate: false, maxPayload: 128 * 1024, pingInterval: 10000, pingMaxRetries: 3 }),
});

// Una sala 3v3 nunca debe aceptar un jugador que buscaba 5v5 (ni al revés).
gameServer.define("moba", MobaRoom).filterBy(["mode", "purpose"]);

gameServer.listen(PORT, "0.0.0.0").then(() => {
  const ips = Object.values(os.networkInterfaces())
    .flat()
    .filter((i) => i && i.family === "IPv4" && !i.internal)
    .map((i) => i.address);
  console.log(`\n[Colyseus] Servidor multijugador escuchando en:`);
  console.log(`  - Local:  ws://127.0.0.1:${PORT}`);
  for (const ip of ips) console.log(`  - Red Wi-Fi (móvil): ws://${ip}:${PORT}`);
});
