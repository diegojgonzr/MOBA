// Configuración del jugador: sonido, música, voces, FPS y temblor de cámara. Se guarda en este
// navegador y se aplica al momento. settings.on(fn) avisa de cada cambio.
import { storageKey } from "../core/paths.js";

const KEY = storageKey("settings");
const isTouch = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
const DEFAULTS = {
  music: true, // música encendida
  musicVol: 0.6, // 0…1
  sfx: true, // efectos de sonido
  sfxVol: 0.9,
  voices: true, // frases de los héroes
  voiceLang: "es", // idioma del locutor y de los anuncios: "es" o "en"
  quality: isTouch ? "low" : "high", // "low" | "medium" | "high"
  fps: false, // contador de FPS
  shake: true, // temblor de cámara en los golpes
};

export function qualityPace(q = values?.quality ?? DEFAULTS.quality) {
  if (q === "low") return { pixelRatio: 0.85, frameRate: "thirty", shadows: false };
  if (q === "medium") return { pixelRatio: 1.15, frameRate: "display", shadows: false };
  return { pixelRatio: 2, frameRate: "display", shadows: true };
}

function read() {
  try {
    return { ...DEFAULTS, ...JSON.parse(globalThis.localStorage?.getItem(KEY) ?? "{}") };
  } catch {
    return { ...DEFAULTS };
  }
}

const values = read();
const listeners = new Set();

export const settings = {
  get: (k) => values[k],
  all: () => ({ ...values }),
  set(k, v) {
    values[k] = v;
    try {
      globalThis.localStorage?.setItem(KEY, JSON.stringify(values));
    } catch {
      // Sin almacenamiento: el ajuste dura esta sesión.
    }
    for (const fn of listeners) fn(k, v);
  },
  on(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};

const CSS = `
#ui .settings{position:absolute;inset:0;z-index:60;display:none;place-items:center;background:#0008;font-family:system-ui,sans-serif;color:#fff}
#ui .settings.on{display:grid}
#ui .settings .box{width:min(420px,92vw);max-height:90vh;overflow:auto;padding:16px 18px;border-radius:18px;background:linear-gradient(180deg,#16367a,#0b1630);border:3px solid #ffc83d;box-shadow:0 10px 30px #000a}
#ui .settings h2{margin:0 0 10px;font:900 22px system-ui,sans-serif;color:#ffe08a;text-align:center;text-shadow:0 2px 0 #a5641a}
#ui .settings .row{display:flex;align-items:center;gap:10px;padding:9px 4px;border-bottom:1px solid #ffffff1a}
#ui .settings .row span{flex:1;font:800 15px system-ui,sans-serif}
#ui .settings .row small{display:block;font-weight:600;font-size:11px;opacity:.75}
#ui .settings .tg{position:relative;width:50px;height:28px;border-radius:14px;border:0;background:#55607a;cursor:pointer;flex:none;transition:background .15s}
#ui .settings .tg::after{content:"";position:absolute;left:3px;top:3px;width:22px;height:22px;border-radius:50%;background:#fff;transition:left .15s}
#ui .settings .tg.on{background:#3fbf6a}
#ui .settings .tg.on::after{left:25px}
#ui .settings input[type=range]{width:min(150px,36vw);accent-color:#ffc83d}
#ui .settings input[type=range]:disabled{opacity:.35}
#ui .settings .seg{display:flex;border-radius:14px;overflow:hidden;border:2px solid #ffc83d;flex:none}
#ui .settings .seg button{border:0;padding:5px 12px;font:800 13px system-ui,sans-serif;background:#0b1630;color:#fff;cursor:pointer}
#ui .settings .seg button.on{background:#ffc83d;color:#3a1a00}
#ui .settings .pct{width:38px;text-align:right;font:800 13px system-ui;opacity:.85}
#ui .settings .close{display:block;margin:14px auto 0;font:900 17px system-ui,sans-serif;padding:10px 40px;border-radius:24px;border:3px solid #ffc83d;background:radial-gradient(circle at 35% 30%,#ffd76b,#d17a12);color:#3a1a00;cursor:pointer}
#ui .fps{position:absolute;left:50%;bottom:calc(4px + env(safe-area-inset-bottom));transform:translateX(-50%);z-index:70;padding:2px 8px;border-radius:8px;background:#000a;color:#7dffa1;font:800 12px ui-monospace,monospace;pointer-events:none;display:none}
#ui .fps.on{display:block}
#ui .fps.low{color:#ffb0a6}
`;

/** Ventana de configuración y contador de FPS. Devuelve { open, close, toggle }. */
export function createSettingsPanel({ ui, onClick = () => {} }) {
  const style = document.createElement("style");
  style.textContent = CSS;
  document.head.append(style);
  const root = document.createElement("div");
  root.className = "settings hit";
  const toggle = (k, label, hint) => `<div class="row"><span>${label}${hint ? `<small>${hint}</small>` : ""}</span><button class="tg" data-k="${k}" aria-label="${label}"></button></div>`;
  const slider = (k, label, needs) => `<div class="row"><span>${label}</span><input type="range" min="0" max="100" step="5" data-v="${k}" data-needs="${needs}"><b class="pct" data-p="${k}"></b></div>`;
  root.innerHTML = `<div class="box">
    <h2>⚙ Configuración</h2>
    ${toggle("music", "Música", "Lista de 5 canciones en orden")}
    ${slider("musicVol", "Volumen de música", "music")}
    ${toggle("sfx", "Efectos de sonido")}
    ${slider("sfxVol", "Volumen de efectos", "sfx")}
    ${toggle("voices", "Voces", "Héroes, locutor y anuncios")}
    <div class="row"><span>Idioma de las voces<small>Locutor de kills y anuncios de eventos</small></span><div class="seg" data-seg="voiceLang"><button data-o="es">Español</button><button data-o="en">English</button></div></div>
    <div class="row"><span>Calidad gráfica<small>Bajo mejora mucho los FPS en móviles</small></span><div class="seg" data-seg="quality"><button data-o="low">Bajo</button><button data-o="medium">Medio</button><button data-o="high">Alto</button></div></div>
    ${toggle("fps", "Mostrar FPS")}
    ${toggle("shake", "Temblor de cámara", "Sacudida en golpes fuertes")}
    <button class="close">Cerrar</button>
  </div>`;
  ui.append(root);
  const fps = document.createElement("div");
  fps.className = "fps";
  ui.append(fps);

  function draw() {
    for (const b of root.querySelectorAll("[data-k]")) b.classList.toggle("on", !!settings.get(b.dataset.k));
    for (const r of root.querySelectorAll("[data-v]")) {
      const v = Math.round(settings.get(r.dataset.v) * 100);
      r.value = v;
      r.disabled = !settings.get(r.dataset.needs);
      root.querySelector(`[data-p="${r.dataset.v}"]`).textContent = `${v}%`;
    }
    fps.classList.toggle("on", !!settings.get("fps"));
    for (const s of root.querySelectorAll("[data-seg]")) for (const b of s.querySelectorAll("[data-o]")) b.classList.toggle("on", settings.get(s.dataset.seg) === b.dataset.o);
  }
  root.addEventListener("click", (e) => {
    const k = e.target.closest("[data-k]")?.dataset.k;
    const opt = e.target.closest("[data-o]");
    if (opt) {
      settings.set(opt.closest("[data-seg]").dataset.seg, opt.dataset.o);
      onClick();
      draw();
    } else if (k) {
      settings.set(k, !settings.get(k));
      onClick();
      draw();
    } else if (e.target.closest(".close") || e.target === root) close();
    e.stopPropagation();
  });
  root.addEventListener("input", (e) => {
    const k = e.target.dataset?.v;
    if (!k) return;
    settings.set(k, Number(e.target.value) / 100);
    draw();
  });
  // No dejar que las teclas o toques de la ventana muevan al héroe
  for (const ev of ["pointerdown", "keydown", "touchstart"]) root.addEventListener(ev, (e) => e.stopPropagation());

  // Contador de FPS: media de medio segundo
  let frames = 0;
  let t0 = performance.now();
  const loop = (now) => {
    requestAnimationFrame(loop);
    if (!settings.get("fps")) return;
    frames++;
    if (now - t0 >= 500) {
      const v = Math.round((frames * 1000) / (now - t0));
      fps.textContent = `${v} FPS`;
      fps.classList.toggle("low", v < 30);
      frames = 0;
      t0 = now;
    }
  };
  requestAnimationFrame(loop);

  function open() {
    draw();
    root.classList.add("on");
  }
  function close() {
    root.classList.remove("on");
    onClick();
  }
  draw();
  return { open, close, toggle: () => (root.classList.contains("on") ? close() : open()), get isOpen() { return root.classList.contains("on"); } };
}
