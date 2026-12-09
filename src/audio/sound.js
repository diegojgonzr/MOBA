// Sonido de Leyendas del Carril: efectos hechos en código (presets medidos de sfx_synth.js) y la
// música de batalla en bucle. Todo suena por los buses del runtime (music, sfx, ui), así que el
// volumen y el silencio de la página se aplican.
import { play } from "./sfx_synth.js";
import presets from "./synth_presets.json";
import { assetUrl } from "../../core/paths.js";
import { settings } from "../settings.js";

// Lista de música: suenan en orden, una tras otra, y al acabar la quinta vuelve la primera.
// Cada canción se carga mientras suena la anterior y se enlaza con un fundido corto.
const PLAYLIST = [
  "audio/musica-batalla.mp3",
  "audio/musica-2-aventura.mp3",
  "audio/musica-3-selva.mp3",
  "audio/musica-4-rio.mp3",
  "audio/musica-5-asalto.mp3",
];
const MUSIC = { fade: 1.2, gain: 0.26 }; // gain: volumen de la música con el ajuste al 100%

// Cada momento del juego y el sonido que lo acompaña (ver public/audio/cues.json).
const CUES = {
  swing: { preset: "whoosh", gain: 0.5, rate: 1.25 },
  hit: { preset: "hit", gain: 0.9 },
  dash: { preset: "dash", gain: 0.9 },
  spin: { preset: "whip_crack", gain: 0.8 },
  leap: { preset: "jump", gain: 0.8, rate: 0.8 },
  slam: { preset: "hit_heavy", gain: 1 },
  towerShot: { preset: "magic_cast", gain: 0.45, rate: 1.4 },
  towerHit: { preset: "hit", gain: 0.6, rate: 0.7 },
  hurt: { preset: "hurt", gain: 0.6 },
  heroDown: { preset: "body_fall", gain: 1 },
  respawn: { preset: "teleport", gain: 0.7 },
  minionDown: { preset: "body_fall", gain: 0.45, rate: 1.4 },
  rivalDown: { preset: "body_fall", gain: 1, rate: 0.85 },
  structureDown: { preset: "explosion", gain: 1 },
  gold: { preset: "coin_bell", gain: 0.55 },
  buy: { preset: "cash_register", gain: 0.9, bus: "ui" },
  shopOpen: { preset: "ui_open", gain: 0.6, bus: "ui" },
  shopClose: { preset: "ui_close", gain: 0.6, bus: "ui" },
  wave: { preset: "warning_rise", gain: 0.7 },
  denied: { preset: "ui_error_soft", gain: 0.5, bus: "ui" },
  click: { preset: "ui_click", gain: 0.5, bus: "ui" },
  tick: { preset: "countdown_beep", gain: 0.5, bus: "ui" },
  found: { preset: "notification", gain: 0.8, bus: "ui" },
  lock: { preset: "ui_confirm", gain: 0.7, bus: "ui" },
  bolt: { preset: "magic_cast", gain: 0.7 },
  arrow: { preset: "whoosh", gain: 0.45, rate: 1.6 },
  shieldUp: { preset: "powerup_sweep", gain: 0.7 },
  heroKill: { preset: "alert_ping", gain: 0.8, bus: "ui" },
  win: { preset: "win_jingle", gain: 1, bus: "ui" },
  lose: { preset: "lose_jingle", gain: 1, bus: "ui" },
};

export function createSound(audio) {
  const context = audio.context;
  const last = {};
  let musicOn = false;
  let musicTimer = 0;
  let musicGain = null;
  const sources = [];

  /** Toca un momento; uno que se repite muy seguido suena como mucho cada 50 ms. */
  function cue(name, { rate = 1, gain = 1 } = {}) {
    const c = CUES[name];
    if (!c || context.state === "closed") return;
    const now = context.currentTime;
    if (last[name] && now - last[name] < 0.05) return;
    last[name] = now;
    const vary = 0.95 + Math.random() * 0.1;
    play(context, audio.bus(c.bus ?? "sfx"), presets[c.preset], { rate: (c.rate ?? 1) * rate * vary, gain: (c.gain ?? 1) * gain });
  }

  // Voces de los héroes al lanzar un poder: audio/voces/<héroe>-<q|e|r>.mp3. Se cargan la primera
  // vez que se necesitan; si falta un archivo, ese poder no dice nada.
  const voices = new Map();
  let voiceUntil = 0;
  // Frases que existen en public/audio/voces: solo se piden estas, así no hay peticiones fallidas.
  // Al añadir las de Q y E, basta con añadir aquí sus teclas.
  const ALL = ["q", "e", "r"];
  const VOICE_KEYS = { kael: ALL, elian: ALL, gorrak: ALL, vexa: ALL, lira: ALL };
  const hasVoice = (name, key) => VOICE_KEYS[name]?.includes(key) ?? false;
  function loadVoice(file) {
    if (!voices.has(file)) {
      voices.set(file, null);
      fetch(assetUrl(file))
        .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject()))
        .then((data) => context.decodeAudioData(data))
        .then((buffer) => voices.set(file, buffer))
        .catch(() => {});
    }
    return voices.get(file);
  }
  /** Precarga las voces de unos héroes (sus tres poderes). */
  function preloadVoices(names) {
    for (const n of names) for (const k of VOICE_KEYS[n] ?? []) loadVoice(`audio/voces/${n}-${k}.mp3`);
  }
  /** Dice la frase de un poder; la del jugador puede cortar a la de un bot, nunca al revés. */
  function voice(name, key, { gain = 1, mine = false } = {}) {
    if (context.state === "closed" || !hasVoice(name, key) || !settings.get("voices")) return;
    const buffer = loadVoice(`audio/voces/${name}-${key}.mp3`);
    const now = context.currentTime;
    if (!buffer || (now < voiceUntil && !mine)) return;
    const source = context.createBufferSource();
    const g = context.createGain();
    g.gain.value = 1.1 * gain;
    source.buffer = buffer;
    source.connect(g).connect(audio.bus("sfx"));
    source.start();
    voiceUntil = now + buffer.duration;
  }

  // Silencio al principio y al final de cada pista (las generadas pueden traer colas mudas)
  function audibleRange(buffer) {
    const d = buffer.getChannelData(0);
    const th = 0.004;
    let i = 0;
    while (i < d.length && Math.abs(d[i]) < th) i++;
    let j = d.length - 1;
    while (j > i && Math.abs(d[j]) < th) j--;
    return [i / buffer.sampleRate, Math.max(i + 1, j) / buffer.sampleRate];
  }
  async function loadSong(i) {
    const data = await (await fetch(assetUrl(PLAYLIST[i]))).arrayBuffer();
    return context.decodeAudioData(data);
  }
  let track = 0;
  function applyVolumes() {
    audio.setVolume?.("music", settings.get("music") ? MUSIC.gain * settings.get("musicVol") : 0);
    const fx = settings.get("sfx") ? settings.get("sfxVol") : 0;
    audio.setVolume?.("sfx", fx);
    audio.setVolume?.("ui", fx);
  }
  settings.on(applyVolumes);
  applyVolumes();

  async function startMusic() {
    if (musicOn) return;
    musicOn = true;
    musicGain = context.createGain();
    musicGain.connect(audio.bus("music"));
    applyVolumes();
    let when = context.currentTime + 0.05;
    const playOne = (buffer) => {
      if (!musicOn) return;
      const [start, end] = audibleRange(buffer);
      const length = end - start;
      when = Math.max(when, context.currentTime + 0.05);
      const source = context.createBufferSource();
      const gain = context.createGain();
      source.buffer = buffer;
      source.connect(gain).connect(musicGain);
      gain.gain.setValueAtTime(0, when);
      gain.gain.linearRampToValueAtTime(1, when + 0.3);
      gain.gain.setValueAtTime(1, when + length - MUSIC.fade);
      gain.gain.linearRampToValueAtTime(0, when + length);
      source.start(when, start, length);
      sources.push(source);
      source.onended = () => sources.splice(sources.indexOf(source), 1);
      when += length - MUSIC.fade;
      // La siguiente se carga mientras suena esta y entra durante el fundido
      track = (track + 1) % PLAYLIST.length;
      const idx = track;
      const next = loadSong(idx).catch(() => null);
      musicTimer = setTimeout(async () => {
        const b = await next;
        if (b) playOne(b);
        else {
          // Si una canción no carga, se salta a la siguiente
          track = idx;
          loadSong((idx + 1) % PLAYLIST.length).then((x) => ((track = (idx + 1) % PLAYLIST.length), playOne(x)), () => {});
        }
      }, Math.max(0, (when - context.currentTime - 2) * 1000));
    };
    try {
      playOne(await loadSong(track));
    } catch {
      // Sin música si el archivo no carga: el juego sigue igual.
      musicOn = false;
    }
  }

  /** Música más suave y apagada en la tienda o la pantalla final. */
  function softMusic(soft) {
    if (!musicGain) return;
    musicGain.gain.setTargetAtTime(soft ? 0.5 : 1, context.currentTime, 0.25);
  }

  function dispose() {
    musicOn = false;
    clearTimeout(musicTimer);
    for (const s of [...sources]) {
      try {
        s.stop();
      } catch {
        // ya parado
      }
    }
    musicGain?.disconnect();
  }

  return { cue, voice, preloadVoices, startMusic, softMusic, dispose };
}
