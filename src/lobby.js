// Pantallas antes de la partida: inicio → buscar partida → partida encontrada → selección de
// héroes por turnos (15 s cada uno) con 2 aliados y 3 rivales controlados por la IA.
// Al terminar llama a onDone(lineup) con { blue: [...], red: [...] }, cada puesto
// { heroId, role, label, isPlayer }.
import { HEROES, ROLES, heroForRole } from "./heroes.js";
import { BATTLE_SPELLS, defaultSpellFor } from "./spells.js";
import { assetUrl } from "../core/paths.js";
import { MODES } from "./map.js";
import { connectMatch, defaultServerUrl } from "./net.js";
import { loadItem, saveItem } from "./store.js";

const TURN = 15;
const CSS = `
html.lobby-on #touch{display:none !important}
#ui .lobby{position:absolute;inset:0;z-index:20;display:none;color:#fff;font-family:system-ui,sans-serif;background:#0b1630 center/cover no-repeat;overflow:hidden}
#ui .lobby.on{display:block}
#ui .lobby::before{content:"";position:absolute;inset:0;background:linear-gradient(180deg,#0b163055,#0b1630ee 75%)}
#ui .lobby .pane{position:absolute;inset:0;display:none;flex-direction:column;align-items:center;justify-content:center;gap:18px;padding:16px;text-align:center}
#ui .lobby .pane.on{display:flex}
#ui .lobby .logo{font:900 clamp(34px,8vw,76px)/1 system-ui,sans-serif;color:#ffe08a;text-shadow:0 4px 0 #a5641a,0 0 30px #ffc83d99;letter-spacing:.03em}
#ui .lobby .sub{font:700 clamp(14px,2.4vw,18px) system-ui,sans-serif;color:#dff0ff;text-shadow:0 2px 3px #000}
#ui .lobby .big{font:900 clamp(18px,3vw,24px) system-ui,sans-serif;padding:14px 44px;border-radius:40px;border:3px solid #ffc83d;background:radial-gradient(circle at 35% 30%,#ffd76b,#d17a12);color:#3a1a00;cursor:pointer;box-shadow:0 6px 0 #7a3f06,0 10px 20px #0008;text-shadow:0 1px 0 #fff6}
#ui .lobby .big:active{transform:translateY(3px);box-shadow:0 3px 0 #7a3f06}
#ui .lobby .big.blue{background:radial-gradient(circle at 35% 30%,#7fc4ff,#1d55b8);color:#fff;box-shadow:0 6px 0 #0d2b66,0 10px 20px #0008;text-shadow:0 2px 2px #0008}
#ui .lobby .ghost{font:800 14px system-ui,sans-serif;padding:8px 20px;border-radius:20px;border:2px solid #dff0ff66;background:#0b1630aa;color:#dff0ff;cursor:pointer}
#ui .lobby .modes{display:flex;gap:14px;flex-wrap:wrap;justify-content:center}
#ui .lobby .mode{width:min(240px,42vw);padding:14px 12px;border-radius:18px;border:3px solid #ffffff44;background:#0b1630dd;color:#fff;cursor:pointer;font-family:inherit;text-align:center;box-shadow:0 6px 14px #0008}
#ui .lobby .mode.sel{border-color:#ffc83d;box-shadow:0 0 22px #ffc83d99;background:#16367add}
#ui .lobby .mode svg{display:block;margin:0 auto 8px;width:96px;height:96px}
#ui .lobby .mode b{display:block;font:900 20px system-ui,sans-serif;color:#ffe08a}
#ui .lobby .mode span{display:block;font:700 13px system-ui,sans-serif;color:#dff0ff;margin-top:2px}
#ui .lobby .spin{width:64px;height:64px;border-radius:50%;border:6px solid #ffffff22;border-top-color:#ffc83d;animation:lobbySpin 1s linear infinite}
@keyframes lobbySpin{to{transform:rotate(360deg)}}
#ui .lobby .found{font:900 clamp(28px,6vw,52px) system-ui,sans-serif;color:#7dffa1;text-shadow:0 3px 0 #0a5a2a,0 0 24px #7dffa199;animation:lobbyPop .5s}
@keyframes lobbyPop{0%{transform:scale(.4);opacity:0}70%{transform:scale(1.1)}}
#ui .lobby .pick{justify-content:flex-start;gap:10px;padding-top:calc(12px + env(safe-area-inset-top))}
#ui .lobby .top{display:flex;align-items:center;gap:14px;justify-content:center;flex-wrap:wrap}
#ui .lobby .clock{width:62px;height:62px;border-radius:50%;display:grid;place-items:center;font:900 26px system-ui,sans-serif;border:4px solid #ffc83d;background:#0b1630;box-shadow:0 0 18px #ffc83d66}
#ui .lobby .clock.low{border-color:#ff6b5b;color:#ffb0a6;box-shadow:0 0 18px #ff6b5b99}
#ui .lobby .turn{font:900 clamp(15px,2.6vw,20px) system-ui,sans-serif;text-shadow:0 2px 2px #000}
#ui .lobby .myrole{font:800 14px system-ui,sans-serif;color:#dff0ff}
#ui .lobby .myrole b{padding:2px 10px;border-radius:10px;color:#111}
#ui .lobby .board{display:flex;gap:12px;width:min(1100px,100%);flex:1;min-height:0;align-items:stretch}
#ui .lobby .team{display:flex;flex-direction:column;gap:8px;width:clamp(120px,22vw,230px);flex:none}
#ui .lobby .team h3{margin:0;font:900 14px system-ui,sans-serif;letter-spacing:.1em}
#ui .lobby .team.blue h3{color:#7fc4ff}
#ui .lobby .team.red h3{color:#ff9a8a}
#ui .lobby .slot{display:flex;align-items:center;gap:8px;padding:6px;border-radius:12px;background:#0b1630cc;border:2px solid #ffffff22;text-align:left;min-height:54px}
#ui .lobby .team.blue .slot{border-color:#3b8bff66}
#ui .lobby .team.red .slot{border-color:#e5483b66;flex-direction:row-reverse;text-align:right}
#ui .lobby .slot.now{border-color:#ffc83d;box-shadow:0 0 14px #ffc83d88;animation:lobbyGlow 1s infinite alternate}
@keyframes lobbyGlow{to{box-shadow:0 0 4px #ffc83d44}}
#ui .lobby .slot img,#ui .lobby .slot .empty{width:46px;height:46px;border-radius:10px;flex:none;object-fit:cover;background:#16223d;border:2px solid #ffffff33}
#ui .lobby .slot .who{font:800 13px system-ui,sans-serif;line-height:1.2;min-width:0}
#ui .lobby .slot .who small{display:block;font-size:11px;font-weight:700;opacity:.85}
#ui .lobby .slot .tag{display:inline-block;padding:1px 7px;border-radius:8px;font-size:10px;font-weight:900;color:#111;margin-top:2px}
#ui .lobby .slot.me .who{color:#ffe08a}
#ui .lobby .center{flex:1;display:flex;flex-direction:column;gap:8px;min-width:0;min-height:0}
#ui .lobby .tabs{display:flex;gap:6px;justify-content:center;flex-wrap:wrap}
#ui .lobby .tab{font:900 13px system-ui,sans-serif;padding:6px 14px;border-radius:18px;border:2px solid #ffffff33;background:#0b1630cc;color:#dff0ff;cursor:pointer;display:flex;align-items:center;gap:6px}
#ui .lobby .tab i{width:10px;height:10px;border-radius:50%;display:inline-block}
#ui .lobby .tab.on{border-color:#ffc83d;background:#16367a;color:#ffe08a;box-shadow:0 0 12px #ffc83d66}
#ui .lobby .pick > canvas{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:0}
#ui .lobby .pick > :not(canvas){position:relative;z-index:1}
#ui .lobby .cards{display:flex;flex-wrap:wrap;justify-content:center;gap:12px;padding:8px 6px;overflow-x:hidden;overflow-y:auto}
#ui .lobby .card{position:relative;display:flex;flex-direction:column;align-items:center;gap:4px;width:78px;border:0;background:none;cursor:pointer;padding:0;color:#fff;font-family:inherit}
#ui .lobby .card .ring{position:relative;width:68px;height:68px;border-radius:50%;padding:3px;background:var(--rc,#ffffff44);box-shadow:0 4px 10px #0009;transition:transform .15s}
#ui .lobby .card img{display:block;width:100%;height:100%;border-radius:50%;object-fit:cover;background:#16223d}
#ui .lobby .card .nm{font:900 13px system-ui,sans-serif;text-shadow:0 2px 2px #000}
#ui .lobby .card .tag{position:absolute;left:50%;bottom:-4px;transform:translateX(-50%);padding:0 6px;border-radius:8px;font:900 9px system-ui,sans-serif;color:#111;white-space:nowrap}
#ui .lobby .card:hover .ring{transform:scale(1.06)}
#ui .lobby .card.sel .ring{background:#ffc83d;box-shadow:0 0 0 3px #fff6,0 0 22px #ffc83d;transform:scale(1.1)}
#ui .lobby .card.mine .ring::after{content:"★";position:absolute;right:-4px;top:-4px;width:20px;height:20px;border-radius:50%;background:#ffc83d;color:#3a1a00;font:900 12px/20px system-ui;text-align:center}
#ui .lobby .card.taken{filter:grayscale(1) brightness(.5);cursor:not-allowed}
#ui .lobby .info{padding:10px 12px;border-radius:14px;background:#0b1630dd;border:2px solid #ffc83d55;text-align:left;font-size:13px;color:#dff0ff}
#ui .lobby .info b{font-size:16px;color:#fff}
#ui .lobby .info ul{margin:6px 0 0;padding-left:18px}
#ui .lobby .lock{align-self:center}
#ui .lobby .lock:disabled{filter:grayscale(1);opacity:.5;cursor:default}
#ui .lobby .cfg{position:absolute;right:calc(14px + env(safe-area-inset-right));top:calc(14px + env(safe-area-inset-top));z-index:2;width:46px;height:46px;border-radius:50%;border:2px solid #ffc83d;background:#0b1630dd;color:#ffe08a;font:900 24px/1 system-ui;cursor:pointer;box-shadow:0 4px 10px #0008}
#ui .lobby .mp-box{display:flex;flex-wrap:wrap;gap:8px;justify-content:center;align-items:center;margin:2px 0}
#ui .lobby .mp-box input{font:700 13px system-ui,sans-serif;padding:7px 12px;border-radius:12px;border:2px solid #ffffff33;background:#0b1630dd;color:#fff;width:210px;text-align:center}
#ui .lobby .vs{justify-content:space-between;gap:0;padding:calc(18px + env(safe-area-inset-top)) 10px calc(18px + env(safe-area-inset-bottom));background:linear-gradient(180deg,#123a8acc 0%,#0b1630ee 48%,#0b1630ee 52%,#8a1f1acc 100%)}
#ui .lobby .vs .row{display:flex;gap:clamp(6px,1.4vw,16px);justify-content:center;width:100%}
#ui .lobby .vs .hero{position:relative;width:clamp(74px,16vw,170px);aspect-ratio:3/4;border-radius:16px;overflow:hidden;border:3px solid var(--tc);box-shadow:0 0 18px var(--tc),0 8px 16px #0009;background:#16223d;opacity:0;animation:vsIn .45s ease-out forwards;animation-delay:var(--d)}
#ui .lobby .vs .hero img{width:100%;height:100%;object-fit:cover;display:block}
#ui .lobby .vs .hero .cap{position:absolute;left:0;right:0;bottom:0;padding:18px 4px 6px;background:linear-gradient(transparent,#000d);text-align:center}
#ui .lobby .vs .hero .cap b{display:block;font:900 clamp(13px,2vw,18px) system-ui,sans-serif}
#ui .lobby .vs .hero .cap small{display:block;font:800 clamp(9px,1.4vw,12px) system-ui,sans-serif;opacity:.9}
#ui .lobby .vs .hero .rl{position:absolute;top:6px;left:50%;transform:translateX(-50%);padding:1px 8px;border-radius:8px;font:900 clamp(8px,1.3vw,11px) system-ui,sans-serif;color:#111;white-space:nowrap}
#ui .lobby .vs .hero.me{outline:3px solid #ffe08a;outline-offset:3px}
#ui .lobby .spell-modal{position:absolute;inset:0;z-index:12;display:none;align-items:center;justify-content:center;background:#071024e6;padding:12px}
#ui .lobby .spell-modal.on{display:flex}
#ui .lobby .spell-card-box{width:min(780px,96vw);max-height:92vh;overflow-y:auto;background:#0f1f44;border:2.5px solid #ffc83d;border-radius:16px;padding:12px 14px;display:flex;flex-direction:column;gap:8px;box-shadow:0 12px 34px #000c}
#ui .lobby .spell-head{display:flex;align-items:center;gap:10px;text-align:left}
#ui .lobby .spell-head h3{margin:0;font:900 16px system-ui,sans-serif;color:#ffe08a}
#ui .lobby .spell-head small{color:#b7d4f8;font:700 12px system-ui,sans-serif}
#ui .lobby .spell-head .clock{margin-left:auto;width:38px;height:38px;font-size:16px}
#ui .lobby .spell-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:6px}
#ui .lobby .sp-item{display:flex;flex-direction:column;gap:3px;padding:7px 8px;border-radius:10px;border:2px solid #ffffff28;background:#162d5d;color:#fff;text-align:left;cursor:pointer;font-family:system-ui,sans-serif}
#ui .lobby .sp-item.on{border-color:#ffc83d;background:#24488f;box-shadow:0 0 12px #ffc83d66}
#ui .lobby .sp-item.locked{opacity:.42;cursor:not-allowed}
#ui .lobby .sp-item b{font-size:12px;display:flex;justify-content:space-between;gap:4px}
#ui .lobby .sp-item b span{color:#ffe08a;font-size:10px}
#ui .lobby .sp-item small{font-size:10px;color:#cfe3ff;line-height:1.25}
@media (max-height:540px){#ui .lobby .spell-card-box{padding:8px 10px}#ui .lobby .spell-grid{grid-template-columns:repeat(auto-fill,minmax(145px,1fr));gap:4px}#ui .lobby .sp-item{padding:5px 6px}}
#ui .lobby .vs .top-row .hero{--from:-60px}
#ui .lobby .vs .bot-row .hero{--from:60px}
@keyframes vsIn{from{opacity:0;transform:translateY(var(--from)) scale(.85)}to{opacity:1;transform:none}}
#ui .lobby .vs .mid{display:flex;align-items:center;gap:14px;width:100%}
#ui .lobby .vs .mid i{flex:1;height:4px;background:linear-gradient(90deg,transparent,#ffc83d,transparent)}
#ui .lobby .vs .mid b{font:900 clamp(44px,10vw,96px)/1 system-ui,sans-serif;color:#ffe08a;text-shadow:0 5px 0 #a5641a,0 0 34px #ffc83d;animation:vsBoom .6s .5s both}
@keyframes vsBoom{0%{transform:scale(3);opacity:0}70%{transform:scale(.9);opacity:1}100%{transform:scale(1)}}
#ui .lobby .vs .tname{font:900 14px system-ui,sans-serif;letter-spacing:.12em;margin:4px 0}
@media (max-width:700px){#ui .lobby .team{width:96px}#ui .lobby .slot .who small,#ui .lobby .slot .tag{display:none}#ui .lobby .info ul{display:none}#ui .lobby .card{width:62px}#ui .lobby .card .ring{width:54px;height:54px}}
@media (max-height:540px){
  #ui .lobby .pane{gap:8px;padding:10px 14px}
  #ui .lobby .logo{font-size:clamp(22px,6vh,32px) !important}
  #ui .lobby .sub{font-size:12px}
  #ui .lobby .big{font-size:15px;padding:9px 28px}
  #ui .lobby .ghost{font-size:12px;padding:6px 16px}
  #ui .lobby .modes{gap:10px}
  #ui .lobby .mode{width:min(175px,36vw);padding:8px 10px;border-radius:14px;border-width:2px}
  #ui .lobby .mode svg{width:48px;height:48px;margin-bottom:4px}
  #ui .lobby .mode b{font-size:15px}
  #ui .lobby .mode span{font-size:11px}
  #ui .lobby .mp-box{gap:6px}
  #ui .lobby .mp-box input{padding:5px 10px;font-size:12px;width:190px}
  #ui .lobby .spin{width:40px;height:40px;border-width:4px}
  #ui .lobby .pick{gap:4px;padding:calc(6px + env(safe-area-inset-top)) calc(12px + env(safe-area-inset-right)) calc(8px + env(safe-area-inset-bottom)) calc(12px + env(safe-area-inset-left))}
  #ui .lobby .top{gap:8px}
  #ui .lobby .clock{width:40px;height:40px;font-size:18px;border-width:3px}
  #ui .lobby .turn{font-size:14px}
  #ui .lobby .myrole{font-size:12px}
  #ui .lobby .board{gap:8px}
  #ui .lobby .team{width:132px;gap:4px;overflow-y:auto}
  #ui .lobby .team h3{font-size:11px}
  #ui .lobby .slot{min-height:36px;padding:4px;gap:6px;border-radius:9px}
  #ui .lobby .slot img,#ui .lobby .slot .empty{width:30px;height:30px;border-radius:7px}
  #ui .lobby .slot .who{font-size:11px}
  #ui .lobby .slot .who small{font-size:9px}
  #ui .lobby .slot .tag{display:none}
  #ui .lobby .center{gap:4px}
  #ui .lobby .info{padding:6px 10px;font-size:11px}
  #ui .lobby .info b{font-size:13px}
  #ui .lobby .info ul{display:none}
  #ui .lobby .tabs{gap:4px}
  #ui .lobby .tab{padding:3px 10px;font-size:11px}
  #ui .lobby .cards{gap:8px;padding:4px}
  #ui .lobby .card{width:56px;gap:2px}
  #ui .lobby .card .ring{width:48px;height:48px;padding:2px}
  #ui .lobby .card .nm{font-size:11px}
  #ui .lobby .card .tag{font-size:8px}
  #ui .lobby .lock{padding:8px 20px;font-size:14px}
  #ui .lobby .vs{padding:6px 10px}
  #ui .lobby .vs .tname{font-size:11px;margin:1px 0}
  #ui .lobby .vs .row{gap:8px}
  #ui .lobby .vs .hero{width:clamp(54px,16vh,76px);border-radius:10px;border-width:2px}
  #ui .lobby .vs .hero .cap{padding:10px 2px 3px}
  #ui .lobby .vs .hero .cap b{font-size:11px}
  #ui .lobby .vs .hero .cap small{font-size:8px}
  #ui .lobby .vs .hero .rl{top:3px;font-size:8px;padding:1px 5px}
  #ui .lobby .vs .mid{gap:8px}
  #ui .lobby .vs .mid b{font-size:32px}
}
`;

const shuffle = (a) => {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

export function createLobby({ ui, sound, onDone, preview, openSettings }) {
  const style = document.createElement("style");
  style.textContent = CSS;
  document.head.append(style);
  const root = document.createElement("div");
  root.className = "lobby hit";
  root.style.backgroundImage = `url(${assetUrl("ui/key-art.jpg")})`;
  root.innerHTML = `
    <button class="cfg" data-el="cfg" title="Configuración">⚙</button>
    <div class="pane start">
      <div class="logo">Leyendas del Carril</div>
      <div class="sub">MOBA 3 contra 3 · un carril · tú y tu equipo contra la IA</div>
      <button class="big" data-go="menu">Comenzar</button>
    </div>
    <div class="pane menu">
      <div class="logo" style="font-size:clamp(26px,5vw,48px)">Leyendas del Carril</div>
      <div class="sub">Elige el modo de juego</div>
      <div class="modes">
        <button class="mode" data-mode="classic"><svg viewBox="0 0 100 100"><rect x="8" y="8" width="84" height="84" rx="14" fill="#2f6b2a"/><path d="M20 80 L80 20" stroke="#d8b673" stroke-width="12" stroke-linecap="round"/><circle cx="20" cy="80" r="9" fill="#3b8bff"/><circle cx="80" cy="20" r="9" fill="#e5483b"/></svg><b>Clásico</b><span>1 carril · 3 contra 3</span></button>
        <button class="mode" data-mode="battle"><svg viewBox="0 0 100 100"><rect x="8" y="8" width="84" height="84" rx="14" fill="#2f6b2a"/><path d="M20 80 L80 20 M20 80 L20 20 L80 20 M20 80 L80 80 L80 20" stroke="#d8b673" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" fill="none"/><circle cx="20" cy="80" r="9" fill="#3b8bff"/><circle cx="80" cy="20" r="9" fill="#e5483b"/></svg><b>Batalla</b><span>3 carriles · 5 contra 5</span></button>
      </div>
      <div class="mp-box">
        <button class="tab on" data-net="online">Multijugador</button>
        <button class="tab" data-net="offline">Solo vs IA</button>
        <input data-el="server" type="text" placeholder="wss://moba-1-enhz.onrender.com" />
        <input data-el="tiktok" type="text" placeholder="TikTok @usuario (opcional)" />
      </div>
      <button class="big blue" data-go="search">Buscar partida</button>
      <button class="ghost" data-go="start">Volver</button>
    </div>
    <div class="pane search">
      <div class="spin"></div>
      <div class="big-text sub" style="font-size:22px;font-weight:900" data-el="searchtitle">Buscando partida…</div>
      <div class="sub" data-el="modename"></div>
      <div class="sub" data-el="waitinfo"></div>
      <div class="sub" data-el="elapsed">0:00</div>
      <button class="big" data-el="startnow" style="display:none;padding:10px 22px;font-size:15px">Empezar ahora (con bots)</button>
      <button class="ghost" data-go="menu">Cancelar</button>
    </div>
    <div class="pane foundp">
      <div class="found">¡Partida encontrada!</div>
      <div class="sub">Preparando la selección de héroes…</div>
    </div>
    <div class="pane pick">
      <div class="top"><div class="clock" data-el="clock">15</div><div><div class="turn" data-el="turn"></div><div class="myrole" data-el="myrole"></div></div></div>
      <div class="board">
        <div class="team blue"><h3>EQUIPO AZUL</h3><div data-el="blue"></div></div>
        <div class="center"><div class="info" data-el="info"></div><div class="tabs" data-el="tabs"></div><div class="cards" data-el="cards"></div><button class="big lock" data-el="lock">Confirmar</button></div>
        <div class="team red"><h3>EQUIPO ROJO</h3><div data-el="red"></div></div>
      </div>
      <div class="spell-modal" data-el="spellmodal"></div>
    </div>
    <div class="pane vs" data-el="vs"></div>`;
  ui.append(root);
  const el = (name) => root.querySelector(`[data-el="${name}"]`);
  const panes = Object.fromEntries([...root.querySelectorAll(".pane")].map((p) => [p.classList[1], p]));
  el("cfg").addEventListener("click", () => {
    sound.cue("click");
    openSettings?.();
  });
  // El botón de configuración solo en el inicio y el menú, no durante la selección ni el VS
  const cfgFor = (name) => el("cfg").style.display = name === "start" || name === "menu" ? "" : "none";

  let mode = "classic";
  let online = true;
  let net = null;
  el("server").value = defaultServerUrl();
  el("tiktok").value = loadItem("moba.tiktok") || "";
  function drawModes() {
    for (const b of root.querySelectorAll("[data-mode]")) b.classList.toggle("sel", b.dataset.mode === mode);
    for (const b of root.querySelectorAll("[data-net]")) b.classList.toggle("on", (b.dataset.net === "online") === online);
    el("server").style.display = online ? "" : "none";
    el("tiktok").style.display = "";
    el("modename").textContent = `${MODES[mode].name} · ${MODES[mode].desc}`;
  }
  drawModes();
  root.addEventListener("click", (e) => {
    const m = e.target.closest("[data-mode]")?.dataset.mode;
    if (m) {
      mode = m;
      sound.cue("click");
      drawModes();
    }
    const n = e.target.closest("[data-net]")?.dataset.net;
    if (n) {
      online = n === "online";
      sound.cue("click");
      drawModes();
    }
  });
  let timers = [];
  const later = (fn, ms) => timers.push(setTimeout(fn, ms));
  const clearTimers = () => {
    timers.forEach(clearTimeout);
    timers = [];
    clearInterval(tick);
  };
  let tick = 0;

  function go(name) {
    clearTimers();
    if (name === "menu" && net) {
      net.leave();
      net = null;
    }
    for (const p of Object.values(panes)) p.classList.toggle("on", p === panes[name]);
    cfgFor(name);
    if (name === "search") startSearch();
  }
  root.addEventListener("click", (e) => {
    const to = e.target.closest("[data-go]")?.dataset.go;
    if (to) {
      sound.cue("click");
      go(to);
    }
  });

  el("startnow").addEventListener("click", () => {
    sound.cue("click");
    net?.startWithBots();
  });

  function startSearch() {
    const t0 = performance.now();
    el("searchtitle").textContent = "Buscando partida…";
    el("waitinfo").textContent = online ? "Conectando al servidor…" : "";
    el("startnow").style.display = "none";
    tick = setInterval(() => {
      const s = Math.floor((performance.now() - t0) / 1000);
      el("elapsed").textContent = `0:${String(s).padStart(2, "0")}`;
    }, 250);

    if (!online) {
      saveItem("moba.tiktok", el("tiktok").value.trim());
      const wait = 2500 + Math.random() * 2500;
      later(() => {
        clearInterval(tick);
        for (const p of Object.values(panes)) p.classList.toggle("on", p === panes.foundp);
        sound.cue("found");
        later(startPick, 1800);
      }, wait);
      return;
    }

    connectMatch({ url: el("server").value, mode, name: "Jugador" })
      .then((conn) => {
        net = conn;
        let pickStarted = false;
        conn.room.onMessage("lobbyState", (data) => {
          el("searchtitle").textContent = `Esperando jugadores (${data.players.length}/${data.maxClients})`;
          el("waitinfo").textContent = data.players.map((p) => `${p.name} (${p.team === "blue" ? "Azul" : "Rojo"})`).join(" · ");
          el("startnow").style.display = data.hostId === conn.sessionId ? "" : "none";
        });
        conn.room.onMessage("turnTick", ({ turnLeft: tl }) => {
          const c = el("clock");
          c.textContent = tl;
          c.classList.toggle("low", tl <= 5);
          if (order?.[turnIndex]?.isPlayer && tl <= 5 && tl > 0) sound.cue("tick");
        });
        conn.room.onMessage("pickState", (data) => {
          clearInterval(tick);
          teams = {
            blue: data.teams.blue.map((s) => ({ ...s, isPlayer: s.sessionId === conn.sessionId })),
            red: data.teams.red.map((s) => ({ ...s, isPlayer: s.sessionId === conn.sessionId })),
          };
          player = [...teams.blue, ...teams.red].find((s) => s.isPlayer);
          turnIndex = data.turnIndex;
          order = [];
          order[turnIndex] = data.orderSlot ? { ...data.orderSlot, isPlayer: data.orderSlot.sessionId === conn.sessionId } : null;
          if (!pickStarted) {
            pickStarted = true;
            selected = heroForRole(player.role).id;
            tab = "all";
            for (const p of Object.values(panes)) p.classList.toggle("on", p === panes.pick);
            preview?.mount(panes.pick, anchorOf);
            preview?.clear();
            const myTeam = player.team;
            el("myrole").innerHTML = `Bando: <b style="background:${myTeam === "blue" ? "#3b8bff" : "#e5483b"};color:#fff">${myTeam === "blue" ? "Azul" : "Rojo"}</b> · Tu rol: <b style="background:${ROLES[player.role].color}">${ROLES[player.role].name}</b>`;
          }
          for (const s of [...teams.blue, ...teams.red]) {
            if (s.heroId) preview?.set(keyOf(s), s.heroId, { flourish: false });
          }
          const cur = order[turnIndex];
          drawSlots();
          drawCards();
          if (data.done) {
            el("turn").textContent = "¡Elige tu hechizo de batalla!";
            startSpellPhase(() => {
              el("turn").textContent = "¡Que comience la batalla!";
              showVersus();
            }, 10);
            return;
          }
          el("clock").textContent = data.turnLeft;
          el("turn").textContent = cur?.isPlayer ? "¡Tu turno! Elige tu héroe" : `Turno de ${cur?.label} (${cur?.team === "blue" ? "azul" : "rojo"})`;
          el("lock").disabled = !cur?.isPlayer;
          if (cur?.isPlayer) {
            if (takenBy(player, selected)) selected = available(player)[0].id;
            preview?.set(keyOf(player), selected, { flourish: true });
            drawCards();
          }
        });
        conn.room.onMessage("startMatch", (lineup) => {
          const tiktokUser = el("tiktok").value.trim();
          saveItem("moba.tiktok", tiktokUser);
          hide();
          onDone({
            mode: lineup.mode,
            net: conn,
            tiktokUser,
            isHost: lineup.hostId === conn.sessionId,
            sessionId: conn.sessionId,
            blue: lineup.blue.map((s) => ({ ...s, isPlayer: s.sessionId === conn.sessionId })),
            red: lineup.red.map((s) => ({ ...s, isPlayer: s.sessionId === conn.sessionId })),
          });
        });
      })
      .catch((err) => {
        clearInterval(tick);
        el("searchtitle").textContent = "Sin conexión al servidor";
        el("waitinfo").textContent = `${err?.message || "No se pudo conectar"} · Inicia 'npm run server' en tu PC o usa 'Solo vs IA'`;
      });
  }

  /* ---------- selección ---------- */
  let teams, order, turnIndex, turnLeft, selected, player;
  function startPick() {
    clearTimers();
    for (const p of Object.values(panes)) p.classList.toggle("on", p === panes.pick);
    const roles = Object.keys(ROLES);
    const n = MODES[mode].teamSize;
    const me = Math.floor(Math.random() * n);
    const myTeam = Math.random() < 0.5 ? "blue" : "red";
    const allyLabel = (i) => (i === me ? "Tú" : `Aliado ${i < me ? i + 1 : i}`);
    teams = {
      blue: shuffle([...roles]).slice(0, n).map((role, i) => ({
        team: "blue",
        role,
        heroId: null,
        isPlayer: myTeam === "blue" && i === me,
        label: myTeam === "blue" ? allyLabel(i) : `Rival ${i + 1}`,
      })),
      red: shuffle([...roles]).slice(0, n).map((role, i) => ({
        team: "red",
        role,
        heroId: null,
        isPlayer: myTeam === "red" && i === me,
        label: myTeam === "red" ? allyLabel(i) : `Rival ${i + 1}`,
      })),
    };
    player = teams[myTeam][me];
    // Turnos 1-2-2-…-1: azul, rojo, rojo, azul, azul, rojo…
    order = [];
    const next = { blue: 0, red: 0 };
    let side = "blue";
    let take = 1;
    while (order.length < n * 2) {
      for (let k = 0; k < take && next[side] < n; k++) order.push(teams[side][next[side]++]);
      side = side === "blue" ? "red" : "blue";
      take = 2;
    }
    turnIndex = -1;
    spellDone = false;
    el("spellmodal")?.classList.remove("on");
    selected = heroForRole(player.role).id;
    tab = "all";
    // Héroes en 3D bajo la lista de cada equipo: aparecen al elegirlos
    preview?.mount(panes.pick, anchorOf);
    preview?.clear();
    el("myrole").innerHTML = `Bando: <b style="background:${myTeam === "blue" ? "#3b8bff" : "#e5483b"};color:#fff">${myTeam === "blue" ? "Azul" : "Rojo"}</b> · Tu rol: <b style="background:${ROLES[player.role].color}">${ROLES[player.role].name}</b>`;
    drawCards();
    nextTurn();
    tick = setInterval(() => {
      turnLeft -= 0.25;
      const n = Math.max(0, Math.ceil(turnLeft));
      const c = el("clock");
      if (c.textContent !== String(n)) {
        c.textContent = n;
        if (order[turnIndex]?.isPlayer && n <= 5 && n > 0) sound.cue("tick");
      }
      c.classList.toggle("low", n <= 5);
      if (turnLeft <= 0) timeOut();
    }, 250);
  }
  const takenBy = (slot, id) => teams[slot.team].some((s) => s !== slot && s.heroId === id);
  function available(slot) {
    return HEROES.filter((h) => !takenBy(slot, h.id));
  }
  function lockIn(slot, id) {
    if (slot.heroId || takenBy(slot, id)) return;
    slot.heroId = id;
    sound.cue("lock");
    preview?.set(keyOf(slot), id, { flourish: !slot.isPlayer });
    nextTurn();
  }
  function timeOut() {
    const slot = order[turnIndex];
    if (!slot) return;
    // Sin elección: el héroe de su rol, o el primero libre si ya lo tiene un compañero.
    const role = heroForRole(slot.role);
    lockIn(slot, takenBy(slot, role.id) ? available(slot)[0].id : role.id);
  }
  function nextTurn() {
    turnIndex++;
    drawSlots();
    drawCards();
    const slot = order[turnIndex];
    if (!slot) {
      clearInterval(tick);
      el("turn").textContent = "¡Elige tu hechizo de batalla!";
      el("clock").textContent = "10";
      el("lock").disabled = true;
      startSpellPhase(() => {
        preview?.stop();
        showVersus();
        later(() => {
          hide();
          onDone({
            mode,
            tiktokUser: el("tiktok").value.trim(),
            serverUrl: el("server").value.trim(),
            blue: teams.blue.map(pub),
            red: teams.red.map(pub),
          });
        }, 4600);
      }, 10);
      return;
    }
    turnLeft = TURN;
    el("clock").textContent = TURN;
    el("turn").textContent = slot.isPlayer ? "¡Tu turno! Elige tu héroe" : `Turno de ${slot.label} (${slot.team === "blue" ? "azul" : "rojo"})`;
    el("lock").disabled = !slot.isPlayer;
    if (slot.isPlayer) {
      if (takenBy(slot, selected)) selected = available(slot)[0].id;
      preview?.set(keyOf(player), selected, { flourish: true });
    } else {
      // Los bots eligen el héroe de su rol tras pensarlo un momento.
      later(() => {
        const want = heroForRole(slot.role);
        const pool = available(slot);
        lockIn(slot, pool.includes(want) ? want.id : pool[Math.floor(Math.random() * pool.length)].id);
      }, 1500 + Math.random() * 2500);
    }
    drawCards();
  }
  const pub = (s) => ({ heroId: s.heroId, role: s.role, label: s.label, isPlayer: s.isPlayer, spell: s.spell || defaultSpellFor(s.role) });
  let spellDone = false;
  function startSpellPhase(onComplete, seconds = 10) {
    if (spellDone) return;
    spellDone = true;
    const myHero = HEROES.find((x) => x.id === player?.heroId);
    const isJungle = (myHero?.role || player?.role) === "assassin";
    if (!player.spell) player.spell = defaultSpellFor(myHero?.role || player?.role);
    if (player.spell === "retribution" && !isJungle) player.spell = "execute";
    if (net) net.setSpell?.(player.spell);
    const modal = el("spellmodal");
    let left = seconds;
    const render = () => {
      modal.innerHTML = `<div class="spell-card-box">
        <div class="spell-head">
          <div><h3>⚔️ Hechizo de Batalla</h3><small>Elige 1 hechizo antes de empezar${isJungle ? " · Rol Jungla: Retribución disponible" : ""}</small></div>
          <div class="clock" data-sp-clock>${left}</div>
        </div>
        <div class="spell-grid">${BATTLE_SPELLS.map((sp) => {
          const locked = sp.jungleOnly && !isJungle;
          const active = player.spell === sp.id;
          return `<button type="button" class="sp-item${active ? " on" : ""}${locked ? " locked" : ""}" data-sp="${sp.id}" ${locked ? "disabled" : ""}>
            <b><span>${sp.icon} ${sp.name} (${sp.en})</span><span>${sp.cd}s</span></b>
            <small>${sp.desc}</small>
          </button>`;
        }).join("")}</div>
        ${!net ? `<button type="button" class="big" data-sp-go style="padding:8px 26px;font-size:15px;align-self:center">Listo ✓</button>` : ""}
      </div>`;
    };
    render();
    modal.classList.add("on");
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearInterval(spTick);
      modal.classList.remove("on");
      onComplete();
    };
    modal.onclick = (e) => {
      const btn = e.target.closest("[data-sp]");
      if (btn && !btn.disabled) {
        player.spell = btn.dataset.sp;
        if (net) net.setSpell?.(player.spell);
        sound.cue("click");
        render();
      } else if (e.target.closest("[data-sp-go]")) {
        sound.cue("click");
        finish();
      }
    };
    const spTick = setInterval(() => {
      left--;
      const clk = modal.querySelector("[data-sp-clock]");
      if (clk) clk.textContent = Math.max(0, left);
      if (left <= 0) finish();
    }, 1000);
    timers.push(() => clearInterval(spTick));
  }
  const keyOf = (s) => `${s.team}${teams[s.team].indexOf(s)}`;
  // Dónde se pone cada héroe en 3D, en píxeles del panel: en una fila bajo la selección, el equipo
  // azul a la izquierda y el rojo a la derecha, alternando atrás y delante para que quepan.
  // x, y son los pies; h, la altura; front, si va delante.
  function anchorOf(key) {
    const team = key.startsWith("blue") ? "blue" : "red";
    const i = Number(key.slice(team.length));
    const n = teams[team].length;
    const pane = panes.pick.getBoundingClientRect();
    const top = Math.max(el("lock").getBoundingClientRect().bottom, el("blue").getBoundingClientRect().bottom, el("red").getBoundingClientRect().bottom) - pane.top + 6;
    const bottom = pane.height - 6;
    const availH = Math.max(80, bottom - top);
    const W = pane.width;
    const [x0, x1] = team === "blue" ? [W * 0.02, W * 0.48] : [W * 0.52, W * 0.98];
    const step = (x1 - x0) / n;
    // El azul empieza por fuera y el rojo por dentro, así los dos equipos se miran desde los lados
    const x = x0 + step * (i + 0.5);
    const front = i % 2 === 1;
    const h = Math.min(availH * 0.82, 340, step * 2.8);
    const y = front ? bottom : bottom - h * 0.16;
    return { x, y, h: front ? h : h * 0.92, front, team };
  }

  function drawSlots() {
    for (const team of ["blue", "red"]) {
      el(team).innerHTML = teams[team]
        .map((s) => {
          const h = s.heroId && HEROES.find((x) => x.id === s.heroId);
          const cur = order[turnIndex];
          const now = !!cur && (cur === s || (s.team === cur.team && s.role === cur.role && s.label === cur.label));
          return `<div class="slot${now ? " now" : ""}${s.isPlayer ? " me" : ""}">${h ? `<img src="${assetUrl(h.portrait)}" alt="">` : `<div class="empty"></div>`}<div class="who">${s.label}<small>${h ? h.name : now ? "Eligiendo…" : "Esperando"}</small><span class="tag" style="background:${ROLES[s.role].color}">${ROLES[s.role].name}</span></div></div>`;
        })
        .join("");
    }
  }
  // Pestañas: Todos y una por rol
  let tab = "all";
  function drawTabs() {
    const tabs = [["all", "Todos", "#ffe08a"], ...Object.entries(ROLES).map(([id, r]) => [id, r.name, r.color])];
    el("tabs").innerHTML = tabs.map(([id, name, color]) => `<button class="tab${tab === id ? " on" : ""}" data-tab="${id}"><i style="background:${color}"></i>${name}</button>`).join("");
  }
  function drawCards() {
    const myTurn = order[turnIndex]?.isPlayer;
    drawTabs();
    el("cards").innerHTML = HEROES.filter((h) => tab === "all" || h.role === tab)
      .map((h) => {
        const taken = takenBy(player, h.id) || (player.heroId && player.heroId !== h.id);
        return `<button class="card${h.id === selected ? " sel" : ""}${h.role === player.role ? " mine" : ""}${taken ? " taken" : ""}" data-hero="${h.id}"><span class="ring" style="--rc:${ROLES[h.role].color}"><img src="${assetUrl(h.portrait)}" alt=""><span class="tag" style="background:${ROLES[h.role].color}">${ROLES[h.role].name}</span></span><span class="nm">${h.name}</span></button>`;
      })
      .join("");
    const h = HEROES.find((x) => x.id === selected);
    el("info").innerHTML = `<b>${h.name}</b> · ${ROLES[h.role].name}${h.role === player.role ? " (tu rol)" : ""}<br>${h.blurb}<ul>${h.skills.map((s, i) => `<li><b style="font-size:13px">${"QER"[i]} · ${s.name}</b></li>`).join("")}</ul>`;
    el("lock").disabled = !myTurn || !!player.heroId;
    el("lock").textContent = player.heroId ? "Elegido" : myTurn ? `Confirmar ${h.name}` : "Espera tu turno";
  }
  el("cards").addEventListener("click", (e) => {
    const id = e.target.closest("[data-hero]")?.dataset.hero;
    if (!id || player.heroId || takenBy(player, id)) return;
    selected = id;
    sound.cue("click");
    drawCards();
    // Tu héroe aparece en 3D en tu puesto solo cuando es tu turno
    if (order[turnIndex]?.isPlayer) {
      preview?.set(keyOf(player), id, { flourish: true });
      const name = HEROES.find((x) => x.id === id).name.toLowerCase();
      sound.voice?.(name, ["q", "e", "r"][Math.floor(Math.random() * 3)], { mine: true });
    }
  });
  el("tabs").addEventListener("click", (e) => {
    const id = e.target.closest("[data-tab]")?.dataset.tab;
    if (!id || id === tab) return;
    tab = id;
    sound.cue("click");
    drawCards();
  });
  el("lock").addEventListener("click", () => {
    if (!order[turnIndex]?.isPlayer) return;
    if (net) net.pickHero(selected);
    else lockIn(player, selected);
  });

  function showVersus() {
    const card = (s, i) => {
      const h = HEROES.find((x) => x.id === s.heroId);
      const tc = s.team === "blue" ? "#3b8bff" : "#e5483b";
      return `<div class="hero${s.isPlayer ? " me" : ""}" style="--tc:${tc};--d:${0.12 * i}s"><img src="${assetUrl(h.portrait)}" alt=""><span class="rl" style="background:${ROLES[h.role].color}">${ROLES[h.role].name}</span><div class="cap"><b>${h.name}</b><small>${s.label}</small></div></div>`;
    };
    el("vs").innerHTML = `
      <div><div class="tname" style="color:#7fc4ff">EQUIPO AZUL</div><div class="row top-row">${teams.blue.map(card).join("")}</div></div>
      <div class="mid"><i></i><b>VS</b><i></i></div>
      <div><div class="row bot-row">${teams.red.map(card).join("")}</div><div class="tname" style="color:#ff9a8a">EQUIPO ROJO</div></div>`;
    for (const p of Object.values(panes)) p.classList.toggle("on", p === panes.vs);
    cfgFor("vs");
    sound.cue("found");
    later(() => sound.cue("slam"), 550);
  }

  function show(pane = "start") {
    root.classList.add("on");
    document.documentElement.classList.add("lobby-on");
    go(pane);
  }
  function hide() {
    clearTimers();
    preview?.stop();
    root.classList.remove("on");
    document.documentElement.classList.remove("lobby-on");
  }
  return {
    show,
    hide,
    get visible() {
      return root.classList.contains("on");
    },
    dispose() {
      hide();
      root.remove();
      style.remove();
    },
  };
}
