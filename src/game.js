// Leyendas del Carril: MOBA 3v3 de un carril contra la IA.
// Pantallas de inicio y selección (lobby.js), cinco héroes (heroes.js), aliados y rivales con IA,
// torres, núcleos, oleadas de minions, oro y tienda, minimapa, marcador y tiempo de partida.
import * as THREE from "three";
import { damp } from "../core/motion.js";
import { t, onLanguage } from "../core/text.js";
import { placeModel } from "../core/assets.js";
import { assetUrl } from "../core/paths.js";
import { createSound } from "./audio/sound.js";
import { createNotificationQueue } from "./notifications.js";
import { createLobby } from "./lobby.js";
import { connectMatch } from "./net.js";
import { settings, createSettingsPanel, qualityPace } from "./settings.js";
import { loadItem, saveItem } from "./store.js";
import { HEROES, ROLES, heroById, BUILDS } from "./heroes.js";
import { BATTLE_SPELLS, spellById, defaultSpellFor } from "./spells.js";
import { MODES, CORE_Z, FIELD, CAMPS, BOSS_PIT, TURTLE_PIT, RIVER, riverPoints, riverHalf, riverZ, buildScenery, clampToMap, pointAt, laneSpot, progressOf, dirAt } from "./map.js";

const BLUE = "#3b8bff";
const RED = "#e5483b";
const GOLD = "#ffc83d";
const CAM_YAW = Math.PI / 4; // el carril se ve en diagonal: base propia abajo a la izquierda
const CAM_DIR = new THREE.Vector3(Math.sin(CAM_YAW), 0, Math.cos(CAM_YAW));
const SCREEN_RIGHT = new THREE.Vector3(Math.cos(CAM_YAW), 0, -Math.sin(CAM_YAW));
const SCREEN_UP = CAM_DIR.clone().negate();
function setCameraYaw(yaw) {
  CAM_DIR.set(Math.sin(yaw), 0, Math.cos(yaw));
  SCREEN_RIGHT.set(Math.cos(yaw), 0, -Math.sin(yaw));
  SCREEN_UP.copy(CAM_DIR).negate();
}
const SPAWN_Z = { blue: 52.5, red: -52.5 };

/* ---------- utilidades de figuras ---------- */
function mat(color, extra = {}) {
  return new THREE.MeshStandardMaterial({ color, roughness: 0.65, ...extra });
}
function shadowed(mesh) {
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}
// Figura provisional mientras carga el modelo
function buildPawn(color, height = 1.7) {
  const g = new THREE.Group();
  const body = shadowed(new THREE.Mesh(new THREE.CapsuleGeometry(0.4, height * 0.45, 6, 12), mat(color)));
  body.position.y = height * 0.45;
  const head = shadowed(new THREE.Mesh(new THREE.SphereGeometry(0.3, 14, 10), mat("#ffd9b0")));
  head.position.y = height * 0.92;
  g.add(body, head);
  return g;
}

/* ---------- personajes animados ---------- */
// base(nombre) fija el bucle (reposo/carrera); once(nombre, dur) toca un golpe y vuelve al bucle.
function animated(path, parent, fallback, { idle = "Combat_Stance", onModel } = {}) {
  const placed = placeModel(path, parent);
  const ctl = { placed, actions: {}, mixer: null, baseName: null, current: null, until: 0, locked: false, time: 0 };
  placed.ready.then(({ model, animations }) => {
    if (!model) return;
    if (fallback) fallback.visible = false;
    ctl.mixer = new THREE.AnimationMixer(model);
    for (const clip of animations) ctl.actions[clip.name] = ctl.mixer.clipAction(clip);
    model.traverse((o) => {
      if (o.isMesh) o.castShadow = true;
    });
    onModel?.(model);
    const b = ctl.baseName;
    ctl.baseName = null;
    if (ctl.locked && ctl.lockedName) {
      ctl.locked = false;
      ctl.once(ctl.lockedName, 0.01, { lock: true });
    } else ctl.base(b ?? idle);
  });
  function fadeTo(action) {
    if (ctl.current === action) return;
    action.enabled = true;
    action.setEffectiveWeight(1);
    if (ctl.current) action.crossFadeFrom(ctl.current, 0.15, false);
    action.play();
    ctl.current = action;
  }
  ctl.base = (name) => {
    if (ctl.baseName === name && (ctl.time < ctl.until || ctl.locked)) return;
    ctl.baseName = name;
    if (ctl.locked || ctl.time < ctl.until) return;
    const a = ctl.actions[name];
    if (!a) return;
    a.setLoop(THREE.LoopRepeat, Infinity);
    a.timeScale = 1;
    if (ctl.current !== a) a.reset();
    fadeTo(a);
  };
  ctl.once = (name, duration, { lock = false } = {}) => {
    if (lock) ctl.lockedName = name;
    const a = ctl.actions[name];
    if (!a) {
      if (lock) ctl.locked = true;
      return;
    }
    const clipLen = a.getClip().duration;
    a.reset();
    a.setLoop(THREE.LoopOnce, 1);
    a.clampWhenFinished = true;
    a.timeScale = duration ? clipLen / duration : 1;
    if (ctl.current === a) ctl.current = null;
    fadeTo(a);
    ctl.until = ctl.time + (duration ?? clipLen);
    ctl.locked = lock;
  };
  ctl.unlock = () => {
    ctl.locked = false;
    ctl.lockedName = null;
    ctl.until = 0;
    const b = ctl.baseName;
    ctl.baseName = null;
    ctl.base(b ?? idle);
  };
  ctl.update = (delta) => {
    ctl.time += delta;
    ctl.mixer?.update(delta);
    if (!ctl.locked && ctl.until && ctl.time >= ctl.until) {
      ctl.until = 0;
      const b = ctl.baseName;
      ctl.baseName = null;
      ctl.base(b ?? idle);
    }
  };
  ctl.dispose = () => {
    ctl.mixer?.stopAllAction();
    placed.holder?.removeFromParent();
  };
  return ctl;
}

/* ---------- armas hechas en código (van sujetas a los huesos de las manos) ---------- */
function part(geo, material, z = 0) {
  const m = new THREE.Mesh(geo, material);
  m.position.z = z;
  m.castShadow = true;
  return m;
}
const WEAPONS = {
  sword() {
    const g = new THREE.Group();
    const grip = part(new THREE.CylinderGeometry(0.028, 0.032, 0.24, 8), mat("#4a2d18"), -0.02);
    grip.rotation.x = Math.PI / 2;
    g.add(
      grip,
      part(new THREE.BoxGeometry(0.07, 0.03, 1.0), mat("#e8f3ff", { metalness: 0.8, roughness: 0.25, emissive: new THREE.Color("#3bd1ff"), emissiveIntensity: 0.6 }), 0.6),
      part(new THREE.BoxGeometry(0.28, 0.05, 0.06), mat(GOLD, { metalness: 0.6 }), 0.1),
    );
    return g;
  },
  staff() {
    const g = new THREE.Group();
    const shaft = part(new THREE.CylinderGeometry(0.03, 0.035, 1.7, 8), mat("#5a3b22"), 0.35);
    shaft.rotation.x = Math.PI / 2;
    const crystal = part(new THREE.OctahedronGeometry(0.16, 0), mat("#c58bff", { emissive: new THREE.Color("#a66bff"), emissiveIntensity: 1.4, roughness: 0.2 }), 1.3);
    crystal.scale.set(1, 1, 1.6);
    const ring = part(new THREE.TorusGeometry(0.13, 0.025, 6, 16), mat(GOLD, { metalness: 0.7 }), 1.2);
    g.add(shaft, crystal, ring);
    return g;
  },
  mace() {
    const g = new THREE.Group();
    const handle = part(new THREE.CylinderGeometry(0.035, 0.035, 0.8, 8), mat("#5a3b22"), 0.12);
    handle.rotation.x = Math.PI / 2;
    const head = part(new THREE.BoxGeometry(0.3, 0.3, 0.36), mat("#9aa3ad", { metalness: 0.7, roughness: 0.35 }), 0.56);
    const band = part(new THREE.BoxGeometry(0.33, 0.33, 0.08), mat("#c77d3a", { metalness: 0.6 }), 0.56);
    g.add(handle, head, band);
    return g;
  },
  shield() {
    const g = new THREE.Group();
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 0.07, 24), mat("#3f8a4f", { roughness: 0.5 }));
    disc.rotation.z = Math.PI / 2;
    disc.castShadow = true;
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.5, 0.04, 6, 24), mat("#c77d3a", { metalness: 0.6 }));
    rim.rotation.y = Math.PI / 2;
    const boss = new THREE.Mesh(new THREE.SphereGeometry(0.12, 12, 8), mat("#c77d3a", { metalness: 0.6 }));
    boss.position.x = -0.05;
    g.add(disc, rim, boss);
    g.position.x = -0.12;
    return g;
  },
  dagger() {
    const g = new THREE.Group();
    const grip = part(new THREE.CylinderGeometry(0.024, 0.026, 0.18, 8), mat("#3d2514"), -0.02);
    grip.rotation.x = Math.PI / 2;
    g.add(
      grip,
      part(new THREE.BoxGeometry(0.05, 0.02, 0.45), mat("#dfe8f0", { metalness: 0.85, roughness: 0.25, emissive: new THREE.Color("#3fd0c9"), emissiveIntensity: 0.3 }), 0.3),
      part(new THREE.BoxGeometry(0.16, 0.04, 0.04), mat(GOLD, { metalness: 0.6 }), 0.06),
    );
    return g;
  },
  bow() {
    const g = new THREE.Group();
    const body = new THREE.Group();
    // Mantener el arco anterior hasta que el modelo nuevo termine de cargar.
    const fallback = new THREE.Group();
    const arc = new THREE.Mesh(new THREE.TorusGeometry(0.56, 0.03, 6, 20, Math.PI), mat("#7a4a22"));
    arc.rotation.y = Math.PI / 2;
    arc.castShadow = true;
    const string = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, 1.12, 4), mat("#f3ead2"));
    fallback.add(arc, string);
    body.add(fallback);
    const placed = placeModel("models/arco-lira.glb", body);
    // El recurso normalizado se apoya en y=0; centrar la empuñadura en la mano y orientar la madera hacia adelante.
    placed.holder.position.set(0.04, -0.58, 0.06);
    placed.holder.rotation.y = Math.PI;
    placed.holder.visible = false;
    placed.ready.then(({ model }) => {
      if (!model) return;
      fallback.visible = false;
      placed.holder.visible = true;
    });
    g.add(body);
    return g;
  },
  spear() {
    const g = new THREE.Group();
    const shaft = part(new THREE.CylinderGeometry(0.025, 0.025, 1.3, 6), mat("#8a5a35"), 0.35);
    shaft.rotation.x = Math.PI / 2;
    const tip = part(new THREE.ConeGeometry(0.06, 0.22, 6), mat("#cfd8e0", { metalness: 0.7 }), 1.05);
    tip.rotation.x = Math.PI / 2;
    g.add(shaft, tip);
    return g;
  },
};
const LOADOUT = {
  sword: [["RightHand", "sword"]],
  staff: [["RightHand", "staff"]],
  mace: [["RightHand", "mace"], ["LeftHand", "shield"]],
  daggers: [["RightHand", "dagger"], ["LeftHand", "dagger"]],
  bow: [["LeftHand", "bow"]],
  spear: [["RightHand", "spear"]],
};
function arm(model, loadout, rot) {
  const held = [];
  for (const [bone, kind] of LOADOUT[loadout] ?? []) {
    const hand = model.getObjectByName(bone);
    if (!hand) continue;
    const w = WEAPONS[kind]();
    hand.updateWorldMatrix(true, false);
    const s = 1 / hand.getWorldScale(new THREE.Vector3()).x;
    w.scale.multiplyScalar(s);
    w.position.multiplyScalar(s);
    // Desplazar el agarre de la muñeca hacia el centro de la palma
    w.position.y += (kind === "mace" ? 0.2 : 0.12) * s;
    if (kind !== "shield") w.position.z += (kind === "mace" ? -0.02 : 0.03) * s;
    w.rotation.set(rot.x, rot.y, rot.z);
    if (bone === "LeftHand" && kind === "dagger") w.scale.x *= -1;
    hand.add(w);
    held.push(w);
  }
  return held;
}


/* ---------- objetos de la tienda ---------- */
const ICON = {
  coin: `<svg width="24" height="24" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="#ffc83d" stroke="#a5641a" stroke-width="2"/><circle cx="12" cy="12" r="5.5" fill="none" stroke="#a5641a" stroke-width="2"/></svg>`,
  sword: `<path d="M30 6 L34 6 L34 30 L32 34 L30 30 Z" fill="#dfe8f0" stroke="#556" stroke-width="1.5"/><rect x="24" y="30" width="16" height="4" rx="2" fill="#ffc83d"/><rect x="30" y="34" width="4" height="10" fill="#8a5a35"/>`,
  boots: `<path d="M20 8 h12 v22 l12 6 v8 h-24 z" fill="#8a5a35" stroke="#4a2e18" stroke-width="2"/><path d="M44 22 l6 -6 M44 28 l8 -4" stroke="#7fd0ff" stroke-width="3" stroke-linecap="round"/>`,
  leather: `<path d="M14 12 l10 -4 h16 l10 4 v14 c0 12 -8 20 -18 24 c-10 -4 -18 -12 -18 -24 z" fill="#a8743f" stroke="#5a3b22" stroke-width="2"/><path d="M32 14 v32" stroke="#5a3b22" stroke-width="2"/>`,
  dragon: `<path d="M28 4 L38 4 L36 34 L32 40 L28 34 Z" fill="#ff6b4a" stroke="#7a1f10" stroke-width="1.5"/><path d="M22 34 q10 -6 20 0 l-3 4 h-14 z" fill="#ffc83d"/><rect x="30" y="38" width="4" height="10" fill="#5a3b22"/>`,
  plate: `<path d="M12 10 l20 -6 l20 6 v16 c0 14 -10 22 -20 26 c-10 -4 -20 -12 -20 -26 z" fill="#cfd8e0" stroke="#ffc83d" stroke-width="3"/><path d="M32 14 l4 8 h8 l-6 6 l2 8 l-8 -4 l-8 4 l2 -8 l-6 -6 h8 z" fill="#ffc83d"/>`,
  clock: `<circle cx="32" cy="30" r="18" fill="#5b3cc4" stroke="#ffc83d" stroke-width="3"/><path d="M32 18 v12 l8 6" stroke="#fff" stroke-width="3" stroke-linecap="round" fill="none"/>`,
};
const svg = (body, size = 44) => `<svg width="${size}" height="${size}" viewBox="0 0 64 56">${body}</svg>`;
const ITEMS = [
  { id: "sword", price: 300, damage: 20 },
  { id: "boots", price: 250, speed: 1 },
  { id: "leather", price: 300, hp: 300 },
  { id: "dragon", price: 800, damage: 50 },
  { id: "plate", price: 900, hp: 600, armor: 0.2 },
  { id: "clock", price: 700, cdr: 0.25 },
];

/* ---------- estilos del HUD ---------- */
const CSS = `
#ui .bar{position:absolute;width:54px;height:7px;margin-left:-27px;border-radius:3px;background:#1b1f2a;border:1.5px solid #0b0e15;box-shadow:0 2px 3px #0006;transform:translateY(-14px)}
#ui .bar i{display:block;height:100%;border-radius:2px;transition:width .12s}
#ui .bar.blue i{background:linear-gradient(#7fd0ff,${BLUE})}
#ui .bar.red i{background:linear-gradient(#ff9a8a,${RED})}
#ui .bar.me i{background:linear-gradient(#b8ff9a,#3fbf4a)}
#ui .bar.hero{width:62px;margin-left:-31px;height:7px;transform:translateY(-18px)}
#ui .bar b{position:absolute;left:0;right:0;top:-14px;font:800 10px system-ui,sans-serif;color:#fff;text-align:center;text-shadow:0 1px 2px #000,0 0 3px #000;white-space:nowrap}
#ui .bar.me b{color:#ffe08a}
#ui .bar u{position:absolute;left:0;top:0;bottom:0;background:#ffffffcc;border-radius:2px;text-decoration:none}
#ui .dmg{position:absolute;font:900 20px system-ui,sans-serif;color:#fff;text-shadow:0 2px 0 #000,0 0 4px #000;pointer-events:none;transform:translate(-50%,-50%)}
#ui .dmg.big{font-size:28px;color:${GOLD}}
#ui .dmg.hurt{color:#ff6b5b}
#ui .skills{position:absolute;right:calc(20px + env(safe-area-inset-right));bottom:calc(20px + env(safe-area-inset-bottom));width:190px;height:190px}
#ui .skills .sk{position:absolute}
#ui .skills .sk[data-action=attack]{right:0;bottom:0}
#ui .skills .sk[data-action=skill1]{right:100px;bottom:2px}
#ui .skills .sk[data-action=skill2]{right:84px;bottom:76px}
#ui .skills .sk[data-action=skill3]{right:12px;bottom:100px;width:70px;height:70px}
#ui .sk{position:relative;width:64px;height:64px;border-radius:50%;border:3px solid ${GOLD};background:radial-gradient(circle at 35% 30%,#5aa8ff,#16367a);color:#fff;display:grid;place-items:center;font:900 10px system-ui,sans-serif;text-shadow:0 1px 2px #000;box-shadow:0 3px 6px #0008;overflow:hidden}
#ui .sk.atk{width:84px;height:84px;font-size:13px;background:radial-gradient(circle at 35% 30%,#ff9d6b,#8a2a16)}
#ui .sk span{position:relative;z-index:1;text-align:center;line-height:1.1;padding:0 4px}
#ui .sk .pips,#touch .touch-button .pips{position:absolute;left:50%;bottom:5px;transform:translateX(-50%);display:flex;gap:2px;z-index:2;pointer-events:none}
#ui .sk .pips i,#touch .touch-button .pips i{width:4px;height:4px;border-radius:50%;background:#ffffff44;display:block}
#ui .sk .pips i.on,#touch .touch-button .pips i.on{background:${GOLD};box-shadow:0 0 4px ${GOLD}}
#ui .sk.locked,#touch .touch-button.locked{filter:grayscale(1) brightness(.55);opacity:.72}
.lvlup{position:absolute;z-index:4;width:24px;height:24px;border-radius:50%;border:2px solid #fff;background:radial-gradient(circle at 35% 30%,#ffe885,#d98a16);color:#2b1500;font:900 16px/1 system-ui,sans-serif;display:none;place-items:center;cursor:pointer;pointer-events:auto;padding:0;box-shadow:0 2px 6px #000a;animation:lvlPulse 1s infinite alternate}
@keyframes lvlPulse{from{transform:scale(1)}to{transform:scale(1.14)}}
#ui .skills .lvlup[data-skill="0"]{right:120px;bottom:56px}
#ui .skills .lvlup[data-skill="1"]{right:104px;bottom:130px}
#ui .skills .lvlup[data-skill="2"]{right:35px;bottom:160px}
#touch .touch-buttons .lvlup[data-skill="0"]{right:102px;bottom:48px}
#touch .touch-buttons .lvlup[data-skill="1"]{right:88px;bottom:114px}
#touch .touch-buttons .lvlup[data-skill="2"]{right:27px;bottom:138px}
#ui .sk kbd{display:block;font-size:11px;opacity:.85}
#ui .sk::after,#touch .touch-button::after{content:"";position:absolute;inset:0;border-radius:50%;background:conic-gradient(#000a calc(var(--cd,0)*360deg),transparent 0)}
#ui .sk em,#touch .touch-button em{position:absolute;inset:0;display:grid;place-items:center;z-index:2;font:900 20px system-ui,sans-serif;font-style:normal;color:#fff;text-shadow:0 2px 2px #000}
#ui .hint{position:absolute;left:calc(12px + env(safe-area-inset-left));bottom:calc(12px + env(safe-area-inset-bottom));padding:6px 12px;border-radius:14px;background:#0b1630cc;color:#dff0ff;font:700 12px system-ui,sans-serif;max-width:46vw}
html[data-input=touch] #ui .skills,html[data-input=touch] #ui .hint{display:none}
#ui .dead{position:absolute;left:50%;top:40%;transform:translate(-50%,-50%);font:900 26px system-ui,sans-serif;color:#fff;text-shadow:0 3px 0 #000,0 0 10px ${RED};display:none;text-align:center}
#ui .bar.mini{width:40px;height:6px;margin-left:-20px;border-width:1px}
#ui .dmg.info{font-size:14px;color:#ffe08a}
#ui .banner{position:absolute;left:50%;top:22%;transform:translate(-50%,-50%);padding:7px 14px;border-radius:14px;background:#0b1630cc;border:2px solid ${GOLD};color:#fff;font:900 14px system-ui,sans-serif;text-align:center;opacity:0;transition:opacity .4s;max-width:min(360px,72vw);width:fit-content}
  #ui .killfx{position:absolute;left:50%;top:30%;transform:translate(-50%,-50%);display:none;flex-direction:column;align-items:center;gap:4px;pointer-events:none;z-index:5;--c:#ffd34d;--g:#ff8a00}
  #ui .killfx.on{display:flex;animation:killIn 2.6s ease-out forwards}
  #ui .killfx .row{position:relative;display:flex;align-items:center;gap:10px;padding:6px 18px;background:linear-gradient(90deg,transparent,#0b1630e6 18%,#0b1630e6 82%,transparent);border-top:2px solid var(--c);border-bottom:2px solid var(--c)}
  #ui .killfx .row::before{content:"";position:absolute;inset:-14px -30px;background:radial-gradient(closest-side,var(--g),transparent);opacity:.55;z-index:-1;animation:killGlow 2.6s ease-out forwards}
  #ui .killfx img{width:54px;height:54px;border-radius:50%;object-fit:cover;object-position:top;border:3px solid var(--k,#4da3ff);background:#0b1630;box-shadow:0 0 12px var(--k,#4da3ff)}
  #ui .killfx img.vic{border-color:var(--v,#ff5050);box-shadow:0 0 12px var(--v,#ff5050);filter:grayscale(.85) brightness(.75)}
  #ui .killfx .x{font:900 26px system-ui,sans-serif;color:var(--c);text-shadow:0 0 10px var(--g)}
  #ui .killfx .t{font:italic 900 30px system-ui,sans-serif;letter-spacing:1px;color:#fff;-webkit-text-stroke:1.5px var(--g);text-shadow:0 0 14px var(--g),0 3px 0 #000;white-space:nowrap}
  #ui .killfx .s{font:800 12px system-ui,sans-serif;color:#e8eefc;text-shadow:0 1px 2px #000;white-space:nowrap}
  @keyframes killIn{0%{opacity:0;transform:translate(-50%,-50%) scale(2.2)}10%{opacity:1;transform:translate(-50%,-50%) scale(.92)}16%{transform:translate(-50%,-50%) scale(1.04)}22%,100%{opacity:1;transform:translate(-50%,-50%) scale(1)}}
  @keyframes killGlow{0%{opacity:1;transform:scale(.6)}20%{opacity:.8;transform:scale(1.2)}100%{opacity:.35;transform:scale(1)}}
  @media (max-height:520px){#ui .killfx{top:27%}#ui .killfx img{width:40px;height:40px}#ui .killfx .t{font-size:22px}}
#ui .end{z-index:6;position:absolute;inset:0;display:none;place-items:center;background:radial-gradient(circle,#0b1630aa,#0b1630ee)}
#ui .end .box{text-align:center;padding:24px}
#ui .end h1{margin:0;font:900 clamp(40px,10vw,84px) system-ui,sans-serif;color:#ffe08a;text-shadow:0 4px 0 #a5641a,0 0 30px #ffc83d99}
#ui .end.lose h1{color:#ffb0a6;text-shadow:0 4px 0 #6d1a14,0 0 30px #e5483b99}
#ui .end p{margin:8px 0 22px;font:700 16px system-ui,sans-serif;color:#dff0ff}
#ui .end button{font:900 18px system-ui,sans-serif;padding:12px 28px;border-radius:30px;border:3px solid ${GOLD};background:radial-gradient(circle at 35% 30%,#5aa8ff,#16367a);color:#fff;cursor:pointer}
#ui .gold{position:absolute;right:calc(12px + env(safe-area-inset-right));top:calc(12px + env(safe-area-inset-top));display:flex;align-items:center;gap:8px;padding:6px 14px 6px 8px;border-radius:22px;background:#0b1630dd;border:2px solid ${GOLD};color:#ffe08a;font:900 18px system-ui,sans-serif;cursor:pointer}
#ui .gold small{font-size:11px;color:#dff0ff;font-weight:800}
#ui .gold svg,#ui .item svg{flex:none}
#ui .gold.pulse{animation:goldPulse .5s}
@keyframes goldPulse{50%{transform:scale(1.12)}}
#ui .dmg.goldgain{font-size:13px;color:${GOLD};white-space:nowrap}
#ui .shop{z-index:5;position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:min(560px,94vw);max-height:84vh;overflow:auto;display:none;padding:14px;border-radius:18px;background:#0b1630f2;border:3px solid ${GOLD};box-shadow:0 10px 30px #000a;color:#fff;font-family:system-ui,sans-serif}
#ui .shop.open{display:block}
#ui .shop header{display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;font:900 22px system-ui,sans-serif;color:#ffe08a}
#ui .shop header button{font:800 14px system-ui,sans-serif;padding:6px 14px;border-radius:16px;border:2px solid #dff0ff55;background:#1b2f5a;color:#fff;cursor:pointer}
#ui .shop .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:10px}
#ui .item{display:flex;flex-direction:column;align-items:center;gap:4px;padding:10px;border-radius:14px;background:#16367a;border:2px solid #3b8bff;text-align:center}
#ui .item b{font-size:14px}
#ui .item span{font-size:12px;color:#bfe0ff;min-height:30px}
#ui .item button{font:900 14px system-ui,sans-serif;padding:6px 12px;border-radius:14px;border:2px solid ${GOLD};background:#2a5bc4;color:#ffe08a;cursor:pointer;width:100%}
#ui .item button:disabled{opacity:.45;cursor:default}
#ui .item.owned{border-color:${GOLD};background:#2b4a2a}
#ui .slots{position:absolute;right:calc(12px + env(safe-area-inset-right));top:calc(56px + env(safe-area-inset-top));display:flex;gap:4px}
#ui .slots i{width:30px;height:30px;border-radius:8px;background:#0b1630cc;border:2px solid #ffc83d88;display:grid;place-items:center}
#ui .bar p{position:absolute;left:-2px;right:-2px;margin:0;background:#1b1f2a;border:1px solid #0b0e15;border-radius:2px;overflow:hidden}
#ui .bar p i{display:block;height:100%}
#ui .bar p.mp{top:calc(100% + 1.5px);height:3.5px}
#ui .bar p.mp i{background:linear-gradient(#a6e2ff,#2a7bff)}
#ui .bar p.xp{top:calc(100% + 6.5px);height:2px}
#ui .bar p.xp i{background:linear-gradient(90deg,#ffd76a,#ff9a2a)}
#ui .bar.hero:not(.me) p.xp{display:none}
#ui .bar b s{display:inline-block;min-width:11px;margin-right:3px;padding:0 2px;border-radius:4px;background:#2b2f45;border:1px solid #ffd76a;color:#ffd76a;text-decoration:none;font-size:9px;line-height:11px}
#ui .bar.mini p{display:none}
#ui .sk.nomana,#touch .touch-button.nomana{filter:grayscale(.8) brightness(.7)}
#ui .recall{position:absolute;right:calc(226px + env(safe-area-inset-right));bottom:calc(24px + env(safe-area-inset-bottom));width:54px;height:54px;border-radius:50%;border:3px solid ${GOLD};background:radial-gradient(circle at 35% 30%,#7fe0b0,#1d6b4a);color:#fff;display:grid;place-items:center;font:900 9px system-ui,sans-serif;text-shadow:0 1px 2px #000;box-shadow:0 3px 6px #0008;cursor:pointer;line-height:1.1;text-align:center}
#ui .recall svg{width:22px;height:22px;display:block;margin:0 auto}
html[data-input=touch] #ui .recall{right:calc(184px + env(safe-area-inset-right));bottom:calc(12px + env(safe-area-inset-bottom));width:44px;height:44px;font-size:8px}
#ui .recall.on{background:radial-gradient(circle at 35% 30%,#ffe08a,#c98a1a)}
#ui .spell-btn{position:absolute;right:calc(302px + env(safe-area-inset-right));bottom:calc(28px + env(safe-area-inset-bottom));width:54px;height:54px;border-radius:50%;border:2.5px solid #25f4ee;background:radial-gradient(circle at 35% 30%,#2a5bc4,#0d214f);color:#fff;font:800 10px system-ui,sans-serif;display:grid;place-items:center;text-align:center;cursor:pointer;box-shadow:0 3px 10px #0008;overflow:hidden;pointer-events:auto}
#ui .spell-btn span{font-size:18px;line-height:1}
#ui .spell-btn kbd{font-size:9px;opacity:.85}
#ui .spell-btn::after{content:"";position:absolute;inset:0;border-radius:50%;background:conic-gradient(#000b calc(var(--cd,0)*360deg),transparent 0)}
#ui .spell-btn em{position:absolute;inset:0;display:grid;place-items:center;z-index:2;font:900 15px system-ui,sans-serif;font-style:normal;color:#fff;text-shadow:0 2px 2px #000}
html[data-input=touch] #ui .spell-btn{right:calc(234px + env(safe-area-inset-right));bottom:calc(12px + env(safe-area-inset-bottom));width:44px;height:44px}
html[data-input=touch] #ui .spell-btn span{font-size:15px}
#ui .channel{display:none;position:absolute;left:50%;bottom:calc(150px + env(safe-area-inset-bottom));transform:translateX(-50%);width:220px;padding:4px 8px 6px;border-radius:10px;background:#0b1630dd;border:2px solid #7fe0b0;color:#fff;font:800 12px system-ui,sans-serif;text-align:center}
#ui .channel i{display:block;height:5px;margin-top:4px;border-radius:3px;background:linear-gradient(90deg,#7fe0b0,#2fbf80)}
#ui .bar.neutral i{background:linear-gradient(#ffe08a,#c98a1a)}
#ui .buffs{position:absolute;right:calc(12px + env(safe-area-inset-right));top:calc(94px + env(safe-area-inset-top));display:flex;flex-direction:column;align-items:flex-end;gap:4px}
#ui .buffs i{font:800 12px system-ui,sans-serif;font-style:normal;color:#fff;padding:3px 10px;border-radius:12px;text-shadow:0 1px 2px #000;border:2px solid #fff6}
#ui .buffs .red{background:#c43a22dd}
#ui .buffs .blue{background:#1d6fc4dd}
#ui .buffs .boss{background:#6b4ad6dd}
#ui .auto{display:none;position:absolute;left:50%;top:calc(80px + env(safe-area-inset-top));transform:translateX(-50%);padding:4px 14px;border-radius:14px;background:#5b3cc4dd;border:2px solid #c9b8ff;color:#fff;font:800 13px system-ui,sans-serif;box-shadow:0 3px 8px #0008;animation:autoPulse 1.6s infinite}
@keyframes autoPulse{50%{opacity:.65}}
#ui .kda{position:absolute;left:50%;top:calc(48px + env(safe-area-inset-top));transform:translateX(-50%);display:flex;align-items:center;gap:10px;padding:3px 12px;border-radius:12px;background:#0b1630cc;border:1.5px solid #ffffff33;font:800 12px system-ui,sans-serif;color:#dbe7ff;box-shadow:0 2px 6px #0006;white-space:nowrap;cursor:pointer;pointer-events:auto}
#ui .kda b{color:${GOLD};font-variant-numeric:tabular-nums}
#ui .kda .board-ico{margin-left:2px;font-size:13px;opacity:.9}
#ui .score{cursor:pointer;pointer-events:auto}
#ui .tab-board{z-index:8;position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:min(820px,95vw);max-height:84vh;overflow-y:auto;overflow-x:hidden;display:none;flex-direction:column;gap:8px;padding:12px;border-radius:16px;background:#0b1630f4;border:2.5px solid ${GOLD};box-shadow:0 12px 34px #000c;color:#fff;font:700 12px system-ui,sans-serif;pointer-events:auto}
#ui .tab-board.open{display:flex}
#ui .tab-board header{display:flex;justify-content:space-between;align-items:center;gap:8px;font:900 15px system-ui,sans-serif;color:#ffe08a}
#ui .tab-board header small{font:700 11px system-ui,sans-serif;color:#a9c4e8;margin-left:auto}
#ui .tab-board header button{border:0;background:#ffffff22;color:#fff;border-radius:8px;padding:4px 10px;cursor:pointer;font:900 13px system-ui}
#ui .tab-board .teams{display:grid;grid-template-columns:1fr 1fr;gap:10px}
@media (max-width:780px){#ui .tab-board .teams{grid-template-columns:1fr}}
#ui .tab-board .tbox{border-radius:12px;padding:8px;background:#12244a;border:1.5px solid #ffffff22;display:flex;flex-direction:column;gap:5px;min-width:0}
#ui .tab-board .tbox.blue{border-color:#5aa8ff88}
#ui .tab-board .tbox.red{border-color:#ff5a4a88}
#ui .tab-board .thead{display:flex;justify-content:space-between;align-items:center;font:900 12px system-ui,sans-serif;padding:0 2px 4px;border-bottom:1px solid #ffffff1a}
#ui .tab-board .tbox.blue .thead{color:#8cc8ff}
#ui .tab-board .tbox.red .thead{color:#ff9a8a}
#ui .tab-board .row{display:grid;grid-template-columns:minmax(84px,1.3fr) 34px 50px 36px 48px minmax(48px,1fr);align-items:center;gap:4px;padding:4px 6px;border-radius:8px;background:#0b163099;font-size:11px;font-variant-numeric:tabular-nums;min-width:0}
#ui .tab-board .row.me{background:#1b386b;outline:1.5px solid ${GOLD}}
#ui .tab-board .row.is-dead{opacity:.6}
#ui .tab-board .hero-cell{display:flex;align-items:center;gap:6px;min-width:0}
#ui .tab-board .hero-cell img{width:24px;height:24px;border-radius:50%;object-fit:cover;border:1.5px solid #fff5;flex:none}
#ui .tab-board .hero-cell span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:800}
#ui .tab-board .items-cell{display:flex;align-items:center;gap:2px;flex-wrap:wrap;justify-content:flex-end}
#ui .tab-board .items-cell svg{width:17px;height:17px;border-radius:4px;background:#162b56;padding:1px;border:1px solid #ffffff2a}
@media (max-height:540px){#ui .tab-board{padding:8px;max-height:88vh}#ui .tab-board .row{grid-template-columns:minmax(84px,1.3fr) 32px 50px 36px 46px minmax(60px,1.1fr);font-size:10px;gap:3px;padding:3px 4px}#ui .tab-board .hero-cell img{width:20px;height:20px}}
#ui .ping{position:absolute;left:calc(10px + env(safe-area-inset-left));top:calc(166px + env(safe-area-inset-top));display:none;align-items:center;gap:5px;padding:3px 9px;border-radius:10px;background:#0b1630cc;border:1.5px solid #ffffff33;font:800 11px system-ui,sans-serif;color:#dbe7ff;box-shadow:0 2px 6px #0006;font-variant-numeric:tabular-nums}
#ui .ping i{width:7px;height:7px;border-radius:50%;background:#7dff8a;display:block}
#ui .ping.mid i{background:${GOLD}}
#ui .ping.bad i{background:#ff6b5b}
#ui .tiktok{position:absolute;left:calc(74px + env(safe-area-inset-left));top:calc(166px + env(safe-area-inset-top));display:none;align-items:center;gap:4px;padding:3px 9px;border-radius:10px;background:#0b1630cc;border:1.5px solid #ff2a6d88;font:800 11px system-ui,sans-serif;color:#ffe6f0;box-shadow:0 2px 6px #0006;cursor:pointer;pointer-events:auto}
#ui .tiktok.live{border-color:#25f4ee;color:#d6fffe}
#ui .tt-test-btn{position:absolute;left:calc(162px + env(safe-area-inset-left));top:calc(166px + env(safe-area-inset-top));display:none;align-items:center;gap:4px;padding:3px 8px;border-radius:10px;background:#0b1630cc;border:1.5px solid #ffc83d88;font:800 11px system-ui,sans-serif;color:#ffe08a;box-shadow:0 2px 6px #0006;cursor:pointer;pointer-events:auto}
#ui .tt-cfg-btn{position:absolute;left:calc(234px + env(safe-area-inset-left));top:calc(166px + env(safe-area-inset-top));display:none;align-items:center;gap:4px;padding:3px 8px;border-radius:10px;background:#0b1630cc;border:1.5px solid #25f4ee88;font:800 11px system-ui,sans-serif;color:#b8fffc;box-shadow:0 2px 6px #0006;cursor:pointer;pointer-events:auto}
#ui .tt-overlay{position:absolute;left:calc(10px + env(safe-area-inset-left));top:calc(198px + env(safe-area-inset-top));z-index:4;width:232px;display:none;flex-direction:column;gap:5px;padding:8px 10px;border-radius:12px;background:#0b1630cc;border:1.5px solid #25f4ee77;box-shadow:0 4px 14px #0008;color:#fff;font:700 11px system-ui,sans-serif;pointer-events:none}
#ui .tt-overlay header{display:flex;align-items:center;gap:6px;font:900 11px system-ui,sans-serif;color:#25f4ee;pointer-events:auto}
#ui .tt-overlay header .st{margin-left:auto;font:800 10px system-ui,sans-serif;color:#a9c4e8;max-width:90px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#ui .tt-overlay header .st.live{color:#7dff8a}
#ui .tt-overlay header button{border:0;background:#ffffff22;color:#fff;border-radius:6px;padding:1px 6px;cursor:pointer;font:900 11px system-ui}
#ui .tt-overlay header button[data-ov-disc]{display:none;background:#c42d3e;font-size:10px;padding:1px 5px}
#ui .tt-overlay.is-live header button[data-ov-disc]{display:inline-block}
#ui .tt-conn{z-index:11;position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:min(320px,90vw);display:none;flex-direction:column;gap:8px;padding:12px;border-radius:14px;background:#0b1630f5;border:2px solid #25f4eeaa;box-shadow:0 12px 34px #000c;color:#fff;font:700 12px system-ui,sans-serif;pointer-events:auto}
#ui .tt-conn.open{display:flex}
#ui .tt-conn header{display:flex;justify-content:space-between;align-items:center;font:900 13px system-ui,sans-serif;color:#25f4ee}
#ui .tt-conn header button{border:0;background:#ffffff22;color:#fff;border-radius:7px;padding:2px 8px;cursor:pointer;font:900 12px system-ui}
#ui .tt-conn input{width:100%;box-sizing:border-box;padding:7px 9px;border-radius:8px;border:1.5px solid #ffffff3a;background:#13254b;color:#fff;font:700 12px system-ui,sans-serif}
#ui .tt-conn .acts{display:flex;gap:6px}
#ui .tt-conn .acts button{flex:1;padding:7px 10px;border-radius:9px;border:0;font:800 12px system-ui,sans-serif;cursor:pointer;color:#fff}
#ui .tt-conn .acts .go{background:#1d6fc4}
#ui .tt-conn .acts .disc{background:#c42d3e}
#ui .tt-conn .acts .disc:disabled{opacity:.4;cursor:default}
#ui .tt-overlay .ov-body{display:flex;flex-direction:column;gap:4px}
#ui .tt-overlay .active-list{display:flex;flex-direction:column;gap:3px}
#ui .tt-overlay .ov-act{display:flex;justify-content:space-between;align-items:center;gap:6px;padding:3px 6px;border-radius:7px;background:#162b56cc;border-left:3px solid ${GOLD};font-size:10px}
#ui .tt-overlay .ov-act.blue{border-left-color:#5aa8ff}
#ui .tt-overlay .ov-act.red{border-left-color:#ff5a4a}
#ui .tt-overlay .feed{display:flex;flex-direction:column;gap:2px;border-top:1px solid #ffffff1a;padding-top:4px;font-size:10px;color:#cfe2ff}
#ui .tt-overlay .feed div{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#ui .tt-overlay .empty{opacity:.6;font-style:italic;font-size:10px}
#ui .tt-cfg{z-index:11;position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:min(660px,94vw);max-height:82vh;overflow-y:auto;display:none;flex-direction:column;gap:8px;padding:12px;border-radius:16px;background:#0b1630f5;border:2px solid #25f4eeaa;box-shadow:0 12px 34px #000c;color:#fff;font:700 12px system-ui,sans-serif;pointer-events:auto}
#ui .tt-cfg.open{display:flex}
#ui .tt-cfg header{display:flex;align-items:center;gap:8px;font:900 14px system-ui,sans-serif;color:#25f4ee}
#ui .tt-cfg header button{border:0;background:#ffffff22;color:#fff;border-radius:8px;padding:4px 10px;cursor:pointer;font:800 12px system-ui}
#ui .tt-cfg header button[data-tt-reset]{margin-left:auto;background:#3a245e}
#ui .tt-cfg .cfg-list{display:grid;grid-template-columns:repeat(auto-fill,minmax(290px,1fr));gap:6px}
#ui .tt-cfg .cfg-row{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:6px 8px;border-radius:10px;background:#13254b;border:1px solid #ffffff22;font-size:11px}
#ui .tt-cfg .cfg-row .lbl{flex:1;font-weight:800;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#ui .tt-cfg .cfg-row select,#ui .tt-cfg .cfg-row input{background:#0b1630;color:#fff;border:1px solid #ffffff3a;border-radius:6px;padding:2px 5px;font:700 11px system-ui,sans-serif}
#ui .tt-cfg .cfg-row input{width:52px;text-align:right}
#ui .tt-cfg .cfg-row input[data-tt-gift]{width:92px;text-align:left}
#ui .tt-cfg .cfg-row label{display:flex;align-items:center;gap:3px;font-size:10px;color:#b8d4f8}
#ui .tt-cfg .cfg-row .fixed{font-size:10px;color:#8ea6c8;padding:2px 5px;background:#0b163088;border-radius:6px}
#ui .tt-panel{position:absolute;left:calc(10px + env(safe-area-inset-left));top:calc(198px + env(safe-area-inset-top));z-index:10;display:none;flex-direction:column;gap:6px;width:264px;max-height:58vh;overflow-y:auto;padding:10px;border-radius:14px;background:#0b1630ee;border:2px solid #25f4eeaa;box-shadow:0 8px 24px #000b;color:#fff;font:700 12px system-ui,sans-serif;pointer-events:auto}
#ui .tt-panel.open{display:flex}
#ui .tt-panel header{display:flex;justify-content:space-between;align-items:center;font:900 12px system-ui,sans-serif;color:#25f4ee}
#ui .tt-panel header button{border:0;background:#ffffff22;color:#fff;border-radius:8px;padding:2px 8px;cursor:pointer;font:900 12px system-ui}
#ui .tt-panel .grid{display:grid;grid-template-columns:1fr 1fr;gap:5px}
#ui .tt-panel .grid button{padding:6px 6px;border-radius:9px;border:1.5px solid #ffffff33;background:#162b56;color:#fff;font:800 11px system-ui,sans-serif;cursor:pointer;text-align:center}
#ui .tt-panel .grid button:active{transform:scale(.96)}
#ui .events{position:absolute;left:50%;top:calc(74px + env(safe-area-inset-top));transform:translateX(-50%);display:flex;gap:6px;flex-wrap:wrap;justify-content:center;pointer-events:none}
#ui .events i{font:900 11px system-ui,sans-serif;font-style:normal;color:#fff;padding:2px 8px;border-radius:10px;background:#0b1630dd;border:1.5px solid ${GOLD};text-shadow:0 1px 2px #000}
#ui .minimap{position:absolute;left:calc(10px + env(safe-area-inset-left));top:calc(10px + env(safe-area-inset-top));width:150px;height:150px;border-radius:14px;border:2px solid #ffc83daa;background:#0b1630cc;box-shadow:0 3px 8px #0008;cursor:pointer;pointer-events:auto}
#ui .score{position:absolute;left:50%;top:calc(8px + env(safe-area-inset-top));transform:translateX(-50%);display:flex;align-items:center;gap:10px;padding:4px 8px;border-radius:16px;background:#0b1630dd;border:2px solid #ffffff33;font:900 20px system-ui,sans-serif;color:#fff;box-shadow:0 3px 8px #0008}
#ui .score b{min-width:38px;text-align:center;padding:2px 8px;border-radius:10px}
#ui .score .b{background:linear-gradient(#5aa8ff,#1d55b8)}
#ui .score .r{background:linear-gradient(#ff8a7a,#a8261c)}
#ui .score span{font-size:16px;color:#ffe08a;min-width:54px;text-align:center;font-variant-numeric:tabular-nums}
#ui .team-allies{position:absolute;top:50%;transform:translateY(-50%);display:flex;align-items:center;gap:4px}
#ui .team-allies.blue{right:calc(100% + 6px);flex-direction:row-reverse}
#ui .team-allies.red{left:calc(100% + 6px)}
#ui .team-ally{position:relative;width:26px;height:26px;border-radius:50%;overflow:hidden;border:1.5px solid #5aa8ff;box-shadow:0 2px 5px #0008;background:#0b1630;padding:0;transition:transform .1s,border-color .15s,box-shadow .15s}
#ui button.team-ally{cursor:pointer;pointer-events:auto}
#ui button.team-ally:active{transform:scale(.94)}
#ui .team-ally.me{border-color:#ffe08a}
#ui .team-ally.red{border-color:#ff5a4a}
#ui .team-ally.on{border-color:#7dff8a;box-shadow:0 0 8px #7dff8a99}
#ui .team-ally img{width:100%;height:100%;object-fit:cover;display:block}
#ui .team-ally em{position:absolute;inset:0;display:none;place-items:center;background:rgba(11,22,48,.42);color:#fff;font:900 12px system-ui,sans-serif;font-style:normal;text-shadow:0 1px 3px #000,0 0 4px #000}
#ui .team-ally.is-dead img{filter:grayscale(.45)}
#ui .team-ally.is-dead em{display:grid}
/* Controles táctiles al estilo de los MOBA de móvil: joystick fijo a la izquierda, ataque y poderes en arco a la derecha */
#touch .touch-stick{left:calc(74px + env(safe-area-inset-left));top:calc(100% - 74px - env(safe-area-inset-bottom));width:116px;height:116px;margin:-58px 0 0 -58px;background:radial-gradient(circle,#0b163033 40%,#0b1630aa);box-shadow:inset 0 0 0 3px #ffc83dcc,0 0 14px #0007;opacity:.9}
#touch .touch-stick::before{content:"";position:absolute;inset:10px;border-radius:50%;border:2px dashed #ffffff40}
#touch .touch-knob{width:48px;height:48px;margin:-24px 0 0 -24px;background:radial-gradient(circle at 35% 30%,#fff1bf,#e0a42a 70%,#a5641a);box-shadow:0 3px 8px #000a,inset 0 0 0 2px #fff9}
#touch .touch-buttons{right:calc(12px + env(safe-area-inset-right));bottom:calc(12px + env(safe-area-inset-bottom));width:204px;height:204px}
#touch .touch-button[data-action=attack]{right:0;bottom:0;width:76px;height:76px;font-size:12px !important}
#touch .touch-button[data-action=skill1]{right:88px;bottom:2px;width:52px;height:52px;font-size:10px !important}
#touch .touch-button[data-action=skill2]{right:74px;bottom:68px;width:52px;height:52px;font-size:10px !important}
#touch .touch-button[data-action=skill3]{right:10px;bottom:88px;width:58px;height:58px;font-size:10px !important;box-shadow:0 0 14px #ffc83d99 !important}
@media (max-height:540px){
  #ui .minimap{top:4px;left:4px;width:112px;height:112px;border-radius:10px}
  #ui .ping{left:4px;top:120px;font-size:10px;padding:2px 7px}
  #ui .tiktok{left:64px;top:120px;font-size:10px;padding:2px 7px}
  #ui .tt-test-btn{left:calc(138px + env(safe-area-inset-left));top:120px;font-size:10px;padding:2px 6px}
  #ui .tt-cfg-btn{left:calc(198px + env(safe-area-inset-left));top:120px;font-size:10px;padding:2px 6px}
  #ui .tt-overlay{left:4px;top:146px;width:196px;padding:6px 8px}
  #ui .tt-panel{left:4px;top:146px;width:242px;max-height:52vh;padding:8px}
  #ui .score{top:4px;padding:2px 6px;gap:6px;font-size:15px;border-radius:12px}
  #ui .score b{min-width:28px;padding:1px 6px}
  #ui .score span{font-size:12px;min-width:40px}
  #ui .team-allies{gap:3px}
  #ui .team-allies.blue{right:calc(100% + 4px)}
  #ui .team-allies.red{left:calc(100% + 4px)}
  #ui .team-ally{width:22px;height:22px}
  #ui .team-ally em{font-size:10px}
    #ui .kda{top:34px;padding:2px 8px;gap:6px;font-size:10px}
  #ui .events{top:56px}
  #ui .banner{padding:5px 12px;font-size:12px;max-width:min(290px,68vw)}
  #ui .gold{top:4px;padding:4px 10px 4px 6px;font-size:14px}
  #ui .slots{top:36px}
  #touch .touch-pause{top:4px}
  html[data-input=touch] #ui .cfgbtn{top:52px;right:14px;width:36px;height:36px;font-size:18px}
  #ui .bar{width:40px;height:5px;margin-left:-20px;border-width:1px;transform:translateY(-12px)}
  #ui .bar.hero{width:48px;margin-left:-24px;height:5px;transform:translateY(-15px)}
  #ui .bar.mini{width:28px;height:3.5px;margin-left:-14px;transform:translateY(-8px)}
  #ui .bar b{top:-11px;font-size:8.5px}
  #ui .bar b s{min-width:9px;font-size:7.5px;line-height:9px;padding:0 2px;margin-right:2px}
  #ui .bar p.mp{top:calc(100% + 1px);height:2.5px}
  #ui .bar p.xp{top:calc(100% + 4.5px);height:1.5px}
}
#touch .touch-button[data-held]{transform:scale(.92);filter:brightness(1.25)}
html[data-input=touch] #ui .gold{right:calc(70px + env(safe-area-inset-right))}
#ui .cfgbtn{position:absolute;right:calc(12px + env(safe-area-inset-right));top:calc(96px + env(safe-area-inset-top));width:40px;height:40px;border-radius:50%;border:2px solid ${GOLD};background:#0b1630dd;color:#ffe08a;font:900 21px/1 system-ui;cursor:pointer;box-shadow:0 3px 8px #0008;pointer-events:auto}
html[data-input=touch] #ui .cfgbtn{top:calc(62px + env(safe-area-inset-top));right:calc(14px + env(safe-area-inset-right))}
html[data-input=touch] #ui .slots{right:calc(70px + env(safe-area-inset-right))}
#ui .sk[data-action=skill3]{box-shadow:0 0 14px #ffc83d99}
#touch .touch-button{position:absolute;overflow:hidden;border:3px solid ${GOLD} !important;background:radial-gradient(circle at 35% 30%,#5aa8ff,#16367a) !important;color:#fff !important;font:900 11px system-ui,sans-serif !important}
#touch .touch-button[data-action=attack]{background:radial-gradient(circle at 35% 30%,#ff9d6b,#8a2a16) !important}
`;

export const pace = qualityPace();
settings.on((k) => {
  if (k === "quality") window.dispatchEvent(new CustomEvent("moba:pace", { detail: qualityPace() }));
});

export function createGame({ scene, camera, lighting, state, flow, input, audio, tuning, things, ui }) {
  const sound = createSound(audio);
  sound.startMusic();
  /* ---------- luz y suelo ---------- */
  lighting.setTime(10.5);
  lighting.setStyle("painted");
  lighting.setGrade("warm");

  // El escenario (suelo, carriles, bosque, torres y núcleos) se construye al empezar cada partida.
  let scenery = null; // { group, trees, lanes, mode }
  const laneById = (id) => scenery.lanes.find((l) => l.id === id) ?? scenery.lanes[0];
  function keepInside(pos) {
    clampToMap(scenery?.mode ?? "classic", pos);
    for (const t of scenery?.trees ?? []) {
      const dx = pos.x - t.x;
      const dz = pos.z - t.z;
      const d = Math.hypot(dx, dz);
      if (d < t.r + 0.45 && d > 1e-4) {
        pos.x = t.x + (dx / d) * (t.r + 0.45);
        pos.z = t.z + (dz / d) * (t.r + 0.45);
      }
    }
    return pos;
  }

  /* ---------- HUD ---------- */
  const style = document.createElement("style");
  style.textContent = CSS;
  document.head.append(style);
  const hud = document.createElement("div");
  ui.append(hud);
  const hint = document.createElement("div");
  hint.className = "hint";
  const deadText = document.createElement("div");
  deadText.className = "dead";
  const skillBar = document.createElement("div");
  skillBar.className = "skills";
  const banner = document.createElement("div");
  banner.className = "banner";
  const endScreen = document.createElement("div");
  endScreen.className = "end";
  endScreen.innerHTML = `<div class="box"><h1></h1><p></p><button class="hit"></button></div>`;
  const goldBtn = document.createElement("div");
  goldBtn.className = "gold hit";
  const slots = document.createElement("div");
  slots.className = "slots";
  const shop = document.createElement("div");
  shop.className = "shop hit";
  const minimap = document.createElement("canvas");
  minimap.className = "minimap hit";
  minimap.width = minimap.height = 300;
  const mm = minimap.getContext("2d");
  const score = document.createElement("div");
  score.className = "score";
  score.innerHTML = `<b class="b">0</b><span>00:00</span><b class="r">0</b><div class="team-allies blue"></div><div class="team-allies red"></div>`;
  const blueAlliesEl = score.querySelector(".team-allies.blue");
  const redAlliesEl = score.querySelector(".team-allies.red");
  const kdaEl = document.createElement("div");
  kdaEl.className = "kda hit";
  kdaEl.title = "Marcador (TAB)";
  kdaEl.innerHTML = `<span>Bajas <b>0</b></span><span>·</span><span>Muertes <b>0</b></span><span>·</span><span>Asist. <b>0</b></span><span class="board-ico">📊</span>`;
  const boardEl = document.createElement("div");
  boardEl.className = "tab-board hit";
  boardEl.innerHTML = `<header><span>📊 Marcador</span><small>TAB · Toca para cerrar</small><button type="button" data-board-close>✕</button></header><div class="teams"></div>`;
  const boardTeamsEl = boardEl.querySelector(".teams");
  function drawBoard() {
    if (!match || !boardEl.classList.contains("open")) return;
    const renderTeam = (tm) => {
      const list = heroes.filter((h) => h.team === tm);
      const totalGold = list.reduce((s, h) => s + Math.floor(h.gold), 0);
      const rows = list.map((h) => {
        const itemsHtml = [...h.owned].map((id) => ICON[id] ? svg(ICON[id], 17) : "").join("") || `<span style="opacity:.4">—</span>`;
        const deadTag = h.alive ? "" : ` (${Math.ceil(Math.max(0, h.respawn))}s)`;
        return `<div class="row${h.isPlayer ? " me" : ""}${h.alive ? "" : " is-dead"}">
          <div class="hero-cell"><img src="${h.def.portrait}" alt=""><span>${h.def.name}${h.isPlayer ? " (Tú)" : ""}${deadTag}</span></div>
          <div>Nv.${h.level}</div>
          <div>${h.kills}/${h.deaths}/${h.assists}</div>
          <div>🗡️${h.cs || 0}</div>
          <div>🪙${Math.floor(h.gold)}</div>
          <div class="items-cell">${itemsHtml}</div>
        </div>`;
      }).join("");
      return `<div class="tbox ${tm}"><div class="thead"><span>${tm === "blue" ? "EQUIPO AZUL" : "EQUIPO ROJO"}</span><span>Bajas ${match.kills[tm]} · 🪙 ${totalGold}</span></div>${rows}</div>`;
    };
    const html = `${renderTeam("blue")}${renderTeam("red")}`;
    if (boardTeamsEl.innerHTML !== html) boardTeamsEl.innerHTML = html;
  }
  function toggleBoard(force) {
    if (!match || ended) return;
    sound.cue("click");
    boardEl.classList.toggle("open", force);
    if (boardEl.classList.contains("open")) drawBoard();
  }
  kdaEl.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    e.stopPropagation();
    toggleBoard();
  });
  score.addEventListener("pointerdown", (e) => {
    if (e.target.closest(".team-ally")) return;
    e.preventDefault();
    e.stopPropagation();
    toggleBoard();
  });
  boardEl.addEventListener("pointerdown", (e) => {
    e.stopPropagation();
    if (e.target.closest("[data-board-close]")) toggleBoard(false);
  });
  const eventsEl = document.createElement("div");
  eventsEl.className = "events";
  const pingEl = document.createElement("div");
  pingEl.className = "ping";
  pingEl.innerHTML = `<i></i><span>-- ms</span>`;
  const ttTestBtn = document.createElement("button");
  ttTestBtn.type = "button";
  ttTestBtn.className = "tt-test-btn hit";
  ttTestBtn.textContent = "🧪 Probar";
  const ttCfgBtn = document.createElement("button");
  ttCfgBtn.type = "button";
  ttCfgBtn.className = "tt-cfg-btn hit";
  ttCfgBtn.textContent = "⚙️ Config";
  const TT_CFG_KEY = "moba.ttConfig.v2";
  const TT_DEFAULTS = {
    buff: { label: "🔥 Buffs", team: "ally", dur: 20, coins: 1 },
    heal: { label: "💚 Curar equipo", team: "ally", val: 25, valLabel: "% Vida", coins: 5 },
    frenzy: { label: "⚡ Furia", team: "ally", dur: 45, coins: 10 },
    goldRush: { label: "🪙 Fiebre de Oro", team: "ally", dur: 45, val: 10, valLabel: "Oro/s", coins: 15 },
    iceAge: { label: "❄️ Edad de Hielo", team: "ally", dur: 30, coins: 20 },
    shieldWall: { label: "🛡️ Escudo Divino", team: "ally", dur: 25, val: 450, valLabel: "Escudo", coins: 25 },
    xpBoost: { label: "⭐ Lluvia de XP", team: "ally", val: 350, valLabel: "XP", coins: 30 },
    enemySlow: { label: "🐌 Pantano", team: "ally", dur: 25, coins: 40 },
    earthquake: { label: "🌋 Terremoto", team: "ally", dur: 60, val: 65, valLabel: "Daño", coins: 50 },
    vampire: { label: "🧛 Robo de Vida", team: "ally", dur: 30, val: 45, valLabel: "Drenaje", coins: 75 },
    noCooldown: { label: "⏳ Sin Cooldown", team: "ally", dur: 20, coins: 99 },
    lightningStorm: { label: "🌩️ Tormenta", team: "ally", dur: 35, val: 190, valLabel: "Daño", coins: 100 },
    turtle: { label: "🐢 Tortuga", team: "ally", coins: 150 },
    megaGold: { label: "💰 Lluvia de Oro", team: "ally", val: 250, valLabel: "Oro", coins: 200 },
    reviveAll: { label: "👼 Resurrección", team: "ally", coins: 250 },
    meteorRain: { label: "☄️ Meteoritos", team: "ally", dur: 120, val: 170, valLabel: "Daño", coins: 300 },
    chaosWave: { label: "⚔️ Mega Oleada", fixedTeam: true, val: 4, valLabel: "Por carril", coins: 400 },
    titanMode: { label: "👑 Modo Titán", team: "ally", dur: 30, val: 350, valLabel: "Escudo", coins: 500 },
    boss: { label: "🐉 Señor del Río", team: "ally", coins: 1000 },
    nuke: { label: "💣 Mega Bombardeo", team: "ally", val: 320, valLabel: "Daño", coins: 1500 },
    minions: { label: "🛡️ Minions", fixedTeam: true, val: 3, valLabel: "Cant.", coins: 0 },
    like: { label: "❤️ 25 Likes", team: "ally", val: 15, valLabel: "Oro", coins: 0 },
  };
  let ttConfig = (() => {
    const out = {};
    let saved = {};
    try { saved = JSON.parse(loadItem(TT_CFG_KEY) || "{}"); } catch {}
    for (const [k, d] of Object.entries(TT_DEFAULTS)) out[k] = { ...d, ...(saved[k] || {}) };
    return out;
  })();
  const syncTtGifts = () => {
    const map = {};
    for (const [k, v] of Object.entries(ttConfig)) if (Number(v.coins) > 0) map[k] = Number(v.coins);
    try { tiktokNet?.room?.send("setTikTokGifts", map); } catch {}
  };
  const saveTtConfig = () => {
    const slim = {};
    for (const [k, v] of Object.entries(ttConfig)) {
      slim[k] = { ...(v.team ? { team: v.team } : {}), ...(v.dur != null ? { dur: v.dur } : {}), ...(v.val != null ? { val: v.val } : {}), coins: Number(v.coins || 0) };
    }
    saveItem(TT_CFG_KEY, JSON.stringify(slim));
    syncTtGifts();
  };
  const ttCfgPanel = document.createElement("div");
  ttCfgPanel.className = "tt-cfg hit";
  function renderTtCfg() {
    const rows = Object.entries(TT_DEFAULTS).map(([k, d]) => {
      const c = ttConfig[k];
      const teamCtl = d.fixedTeam
        ? `<span class="fixed">Fijo</span>`
        : `<select data-tt-team="${k}">
            <option value="ally"${c.team === "ally" ? " selected" : ""}>Aliado</option>
            <option value="enemy"${c.team === "enemy" ? " selected" : ""}>Enemigo</option>
            <option value="blue"${c.team === "blue" ? " selected" : ""}>Azul</option>
            <option value="red"${c.team === "red" ? " selected" : ""}>Rojo</option>
          </select>`;
      const durCtl = d.dur != null ? `<label>Seg<input type="number" min="5" max="300" step="5" data-tt-dur="${k}" value="${c.dur}"></label>` : "";
      const valCtl = d.val != null ? `<label>${d.valLabel}<input type="number" min="1" max="5000" step="5" data-tt-val="${k}" value="${c.val}"></label>` : "";
      const coinsCtl = `<label>🪙<input type="number" min="0" max="100000" step="1" data-tt-coins="${k}" value="${c.coins ?? 0}" title="Monedas (0 = desactivado)"></label>`;
      return `<div class="cfg-row"><span class="lbl">${d.label}</span>${teamCtl}${coinsCtl}${durCtl}${valCtl}</div>`;
    }).join("");
    ttCfgPanel.innerHTML = `<header><span>⚙️ Configurar eventos TikTok</span><button type="button" data-tt-reset>↺ Restablecer</button><button type="button" data-tt-cfg-close>✕</button></header><div class="cfg-list">${rows}</div>`;
  }
  ttCfgBtn.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    e.stopPropagation();
    ttPanel.classList.remove("open");
    if (!ttCfgPanel.classList.contains("open")) renderTtCfg();
    ttCfgPanel.classList.toggle("open");
  });
  ttCfgPanel.addEventListener("pointerdown", (e) => {
    e.stopPropagation();
    if (e.target.closest("[data-tt-cfg-close]")) {
      ttCfgPanel.classList.remove("open");
    } else if (e.target.closest("[data-tt-reset]")) {
      for (const [k, d] of Object.entries(TT_DEFAULTS)) ttConfig[k] = { ...d };
      saveTtConfig();
      renderTtCfg();
      sound.cue("click");
    }
  });
  ttCfgPanel.addEventListener("change", (e) => {
    const el = e.target;
    if (el.dataset.ttTeam) ttConfig[el.dataset.ttTeam].team = el.value;
    else if (el.dataset.ttDur) ttConfig[el.dataset.ttDur].dur = Math.max(5, Math.min(300, Number(el.value) || TT_DEFAULTS[el.dataset.ttDur].dur));
    else if (el.dataset.ttVal) ttConfig[el.dataset.ttVal].val = Math.max(1, Math.min(5000, Number(el.value) || TT_DEFAULTS[el.dataset.ttVal].val));
    else if (el.dataset.ttCoins) ttConfig[el.dataset.ttCoins].coins = Math.max(0, Math.min(100000, Math.round(Number(el.value) || 0)));
    saveTtConfig();
  });
  const ttOverlay = document.createElement("div");
  ttOverlay.className = "tt-overlay";
  ttOverlay.innerHTML = `<header><span>📺 TikTok</span><span class="st">Sin conectar</span><button type="button" data-ov-disc title="Desconectar TikTok">✕</button><button type="button" data-ov-min>—</button></header><div class="ov-body"><div class="active-list"><div class="empty">Sin eventos activos</div></div><div class="feed"></div></div>`;
  const ttOvStatus = ttOverlay.querySelector(".st");
  const ttOvActive = ttOverlay.querySelector(".active-list");
  const ttOvFeed = ttOverlay.querySelector(".feed");
  function disconnectTikTokChannel() {
    saveItem("moba.tiktok", "");
    if (match?.lineup) match.lineup.tiktokUser = "";
    tiktokNet?.disconnectTikTok();
    if (!net && tiktokNet) {
      tiktokNet.leave();
      tiktokNet = null;
    }
    tiktokEl.classList.remove("live");
    tiktokEl.textContent = "🎵 TikTok";
    ttOvStatus.textContent = "Sin conectar";
    ttOvStatus.classList.remove("live");
    ttOverlay.classList.remove("is-live");
    say("TikTok desconectado", 2);
  }
  ttOverlay.querySelector("[data-ov-disc]").addEventListener("pointerdown", (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (net && !isHost) return;
    sound.cue("click");
    disconnectTikTokChannel();
  });
  ttOverlay.querySelector("[data-ov-min]").addEventListener("pointerdown", (e) => {
    e.preventDefault();
    e.stopPropagation();
    ttOverlay.classList.toggle("min");
    e.currentTarget.textContent = ttOverlay.classList.contains("min") ? "+" : "—";
  });
  const ttFeed = [];
  function pushTtFeed(ev, team, label) {
    const badge = team === "blue" ? "🔵" : "🔴";
    ttFeed.unshift(`${badge} @${ev.user}: ${label}`);
    if (ttFeed.length > 5) ttFeed.length = 5;
    ttOvFeed.innerHTML = ttFeed.map((line) => `<div>${line}</div>`).join("");
  }
  function drawTtOverlay() {
    if (!match || ttOverlay.style.display === "none") return;
    const items = [
      ["meteorRain", "☄️ Meteoritos"],
      ["earthquake", "🌋 Terremoto"],
      ["goldRush", "🪙 Fiebre Oro"],
      ["frenzy", "⚡ Furia"],
      ["iceAge", "❄️ Edad Hielo"],
      ["lightningStorm", "🌩️ Tormenta"],
      ["noCooldown", "⏳ Sin Cooldown"],
      ["titanMode", "👑 Titán"],
      ["vampire", "🧛 Vampiro"],
      ["enemySlow", "🐌 Pantano"],
    ].filter(([k]) => mapEvents[k] > 0);
    const html = items.length
      ? items.map(([k, lbl]) => {
          const tm = side(k);
          return `<div class="ov-act ${tm}"><span>${lbl}</span><b>${Math.ceil(mapEvents[k])}s · ${tm === "blue" ? "Azul" : "Rojo"}</b></div>`;
        }).join("")
      : `<div class="empty">Sin eventos activos</div>`;
    if (ttOvActive.innerHTML !== html) ttOvActive.innerHTML = html;
  }
  const ttPanel = document.createElement("div");
  ttPanel.className = "tt-panel hit";
  const TT_TESTS = [
    { label: "☄️ Meteoritos (2m)", ev: { type: "meteorRain", user: "Prueba", gift: "Meteoros", dur: 120 } },
    { label: "🌋 Terremoto (1m)", ev: { type: "earthquake", user: "Prueba", gift: "Terremoto", dur: 60 } },
    { label: "🪙 Fiebre Oro (45s)", ev: { type: "goldRush", user: "Prueba", gift: "Cofre", dur: 45 } },
    { label: "⚡ Furia (45s)", ev: { type: "frenzy", user: "Prueba", gift: "Rayo", dur: 45 } },
    { label: "❄️ Edad Hielo (30s)", ev: { type: "iceAge", user: "Prueba", gift: "Hielo", dur: 30 } },
    { label: "🌩️ Tormenta (35s)", ev: { type: "lightningStorm", user: "Prueba", gift: "Tormenta", dur: 35 } },
    { label: "🛡️ Escudo Divino", ev: { type: "shieldWall", user: "Prueba", gift: "Escudo", dur: 25 } },
    { label: "⏳ Sin Cooldown (20s)", ev: { type: "noCooldown", user: "Prueba", gift: "Reloj", dur: 20 } },
    { label: "⭐ Lluvia de XP", ev: { type: "xpBoost", user: "Prueba", gift: "Estrella" } },
    { label: "👑 Modo Titán (30s)", ev: { type: "titanMode", user: "Prueba", gift: "Corona", dur: 30 } },
    { label: "👼 Resurrección", ev: { type: "reviveAll", user: "Prueba", gift: "Fénix" } },
    { label: "🧛 Robo de Vida (30s)", ev: { type: "vampire", user: "Prueba", gift: "Murciélago", dur: 30 } },
    { label: "⚔️ Mega Oleada Aliada", ev: { type: "chaosWave", team: "ally", user: "Prueba", gift: "Ejército Aliado" } },
    { label: "🔥 Mega Oleada Enemiga", ev: { type: "chaosWave", team: "enemy", user: "Prueba", gift: "Ejército Enemigo" } },
    { label: "🐌 Pantano Enemigo (25s)", ev: { type: "enemySlow", user: "Prueba", gift: "Pantano", dur: 25 } },
    { label: "💰 +250 Oro Aliado", ev: { type: "megaGold", user: "Prueba", gift: "Tesoro" } },
    { label: "🎁 Caja Misteriosa", ev: { type: "mysteryBox", user: "Prueba", gift: "Caja Misteriosa" } },
    { label: "💣 Mega Bombardeo", ev: { type: "nuke", user: "Prueba", gift: "Bomba" } },
    { label: "🔥 Buffs (20s)", ev: { type: "buff", user: "Prueba", gift: "Rosa" } },
    { label: "💚 Curar equipo", ev: { type: "heal", user: "Prueba" } },
    { label: "🛡️ Minions Azul", ev: { type: "minions", team: "blue", user: "Prueba" } },
    { label: "👹 Minions Rojo", ev: { type: "minions", team: "red", user: "Prueba" } },
    { label: "🐢 Tortuga", ev: { type: "turtle", user: "Prueba", gift: "Tortuga" } },
    { label: "🐉 Señor del Río", ev: { type: "boss", user: "Prueba", gift: "Dragón" } },
  ];
  ttPanel.innerHTML = `<header><span>🧪 Probar eventos TikTok</span><button type="button" data-tt-close>✕</button></header><div class="grid">${TT_TESTS.map((x, i) => `<button type="button" data-tt-idx="${i}">${x.label}</button>`).join("")}</div>`;
  ttTestBtn.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    e.stopPropagation();
    ttPanel.classList.toggle("open");
    ttCfgPanel.classList.remove("open");
  });
  ttPanel.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.target.closest("[data-tt-close]")) {
      ttPanel.classList.remove("open");
    boardEl.classList.remove("open");
      return;
    }
    const idx = e.target.closest("[data-tt-idx]")?.dataset.ttIdx;
    if (idx == null) return;
    const item = TT_TESTS[Number(idx)];
    if (!item) return;
    sound.cue("click");
    const allyTeam = player?.team || "blue";
    const cfg = ttConfig[item.ev.type];
    const rawTeam = item.ev.team || cfg?.team || "ally";
    const resolvedTeam = rawTeam === "enemy" ? (allyTeam === "blue" ? "red" : "blue") : rawTeam === "ally" ? allyTeam : rawTeam;
    const dur = cfg?.dur ?? item.ev.dur;
    if (net && isHost) net.testTikTok(item.ev.type, resolvedTeam);
    else handleTikTokEvent({ ...item.ev, team: resolvedTeam, ...(dur != null ? { dur } : {}) });
  });
  const tiktokEl = document.createElement("button");
  tiktokEl.type = "button";
  tiktokEl.className = "tiktok hit";
  tiktokEl.textContent = "🎵 TikTok";
  const ttConnPanel = document.createElement("div");
  ttConnPanel.className = "tt-conn hit";
  ttConnPanel.innerHTML = `<header><span>🎵 TikTok Live</span><button type="button" data-tt-conn-close>✕</button></header><input type="text" placeholder="@usuario de TikTok"><div class="acts"><button type="button" class="go" data-tt-go>Conectar</button><button type="button" class="disc" data-tt-disc>Desconectar</button></div>`;
  const ttConnInput = ttConnPanel.querySelector("input");
  const ttConnDisc = ttConnPanel.querySelector("[data-tt-disc]");
  function openTtConn() {
    ttConnInput.value = loadItem("moba.tiktok") || "";
    const active = tiktokEl.classList.contains("live") || tiktokEl.textContent.includes("Conectando") || ttOverlay.classList.contains("is-live");
    ttConnDisc.disabled = !active;
    ttConnPanel.classList.add("open");
  }
  tiktokEl.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (net && !isHost) return;
    sound.cue("click");
    if (ttConnPanel.classList.contains("open")) ttConnPanel.classList.remove("open");
    else openTtConn();
  });
  ttConnPanel.addEventListener("pointerdown", (e) => {
    e.stopPropagation();
    if (e.target.closest("[data-tt-conn-close]")) {
      ttConnPanel.classList.remove("open");
    } else if (e.target.closest("[data-tt-go]")) {
      const clean = ttConnInput.value.trim();
      saveItem("moba.tiktok", clean);
      ttConnPanel.classList.remove("open");
      if (clean) connectTikTokChannel(clean, match?.lineup?.serverUrl);
      else disconnectTikTokChannel();
    } else if (e.target.closest("[data-tt-disc]")) {
      ttConnPanel.classList.remove("open");
      disconnectTikTokChannel();
    }
  });
  function bindTikTokRoom(conn) {
    syncTtGifts();
    conn.room.onMessage("tiktokStatus", (st) => {
      tiktokEl.classList.toggle("live", st.status === "connected");
      ttOverlay.classList.toggle("is-live", st.status === "connected" || st.status === "connecting");
      if (st.status === "connected") {
        tiktokEl.textContent = `🎵 @${st.username}`;
        ttOvStatus.textContent = `@${st.username}`;
        ttOvStatus.classList.add("live");
        say(`TikTok Live conectado a @${st.username}`, 2.5);
      } else if (st.status === "connecting") {
        tiktokEl.textContent = `🎵 Conectando…`;
        ttOvStatus.textContent = "Conectando…";
        ttOvStatus.classList.remove("live");
      } else if (st.status === "error") {
        tiktokEl.textContent = `🎵 TikTok`;
        ttOvStatus.textContent = "Sin conectar";
        ttOvStatus.classList.remove("live");
        say(`TikTok: ${st.error || "No conectado"}`, 3);
      } else {
        tiktokEl.textContent = `🎵 TikTok`;
        ttOvStatus.textContent = "Sin conectar";
        ttOvStatus.classList.remove("live");
      }
    });
    conn.room.onMessage("tiktokEvent", (ev) => {
      handleTikTokEvent(ev);
    });
  }
  async function connectTikTokChannel(username, serverUrl) {
    if (net) {
      tiktokNet = net;
      net.connectTikTok(username);
      return;
    }
    tiktokEl.textContent = "🎵 Conectando…";
    try {
      if (!tiktokNet) {
        tiktokNet = await connectMatch({ url: serverUrl, mode: match?.mode ?? "classic", name: "TikTokSolo" });
        bindTikTokRoom(tiktokNet);
      }
      tiktokNet.connectTikTok(username);
    } catch (err) {
      tiktokEl.textContent = "🎵 TikTok";
      say(`TikTok: ${err?.message || "Sin conexión al servidor"}`, 3);
    }
  }
  const buffBar = document.createElement("div");
  buffBar.className = "buffs";
  let buffText = "";
  function drawBuffs() {
    const list = player ? ["boss", "red", "blue"].filter((b) => hasBuff(player, b)) : [];
    const html = list.map((b) => `<i class="${b}">${BUFF_NAME[b]} ${Math.ceil(player.buffs[b])}s</i>`).join("");
    if (html !== buffText) buffBar.innerHTML = buffText = html;
  }
  const recallBtn = document.createElement("div");
  recallBtn.className = "recall hit";
  recallBtn.innerHTML = `<div><svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3 11l9-7 9 7"/><path d="M5 10v10h14V10"/><path d="M10 20v-6h4v6"/></svg>Base<br>(B)</div>`;
  recallBtn.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!player) return;
    if (!isHost && net) {
      net.sendInput({ recall: true });
      return;
    }
    if (player.recall) cancelRecall(player, "Vuelta a la base cancelada");
    else startRecall(player);
    idleTime = 0;
  });
  const channel = document.createElement("div");
  channel.className = "channel";
  channel.innerHTML = "<span></span><i></i>";
  const autoTag = document.createElement("div");
  autoTag.className = "auto";
  autoTag.textContent = "🤖 Piloto automático";
  // Configuración: sonido, música, voces, FPS y temblor; botón ⚙ bajo el oro (tecla Esc)
  const settingsPanel = createSettingsPanel({ ui, onClick: () => sound.cue("click") });
  const cfgBtn = document.createElement("button");
  cfgBtn.className = "cfgbtn hit";
  cfgBtn.title = "Configuración (Esc)";
  cfgBtn.textContent = "⚙";
  cfgBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    sound.cue("click");
    settingsPanel.toggle();
  });
  addEventListener("keydown", (e) => {
    if (e.code === "KeyF" && hud.style.display !== "none" && match && !ended && player) {
      castBattleSpell(player);
    } else if (e.code === "Tab" && hud.style.display !== "none" && match && !ended) {
      e.preventDefault();
      toggleBoard();
    } else if (e.code === "Escape" && hud.style.display !== "none") {
      if (boardEl.classList.contains("open")) toggleBoard(false);
      else if (ttCfgPanel.classList.contains("open")) ttCfgPanel.classList.remove("open");
      else if (ttConnPanel.classList.contains("open")) ttConnPanel.classList.remove("open");
      else settingsPanel.toggle();
    }
  });
  // Emblema de kill: retrato de quien mata → retrato de quien cae, con el título de la racha
  const killFx = document.createElement("div");
  killFx.className = "killfx";
  killFx.innerHTML = `<div class="row"><img class="kil" alt=""><span class="x">⚔</span><img class="vic" alt=""></div><div class="t"></div><div class="s"></div>`;
  const KILL_TIERS = {
    kill: ["#9fd0ff", "#2f7bff"],
    first: ["#ff9a9a", "#e0142f"],
    double: ["#7dffb0", "#10b85a"],
    triple: ["#7fe6ff", "#0a8fd6"],
    maniac: ["#e0a8ff", "#8a2be2"],
    savage: ["#ffd34d", "#ff5a00"],
    shutdown: ["#ffe9a0", "#d48a00"],
    enemy: ["#ff9a9a", "#c01028"],
  };
  function renderKill({ killer, victim, title, sub, tier }) {
    const [c, g] = KILL_TIERS[tier] ?? KILL_TIERS.kill;
    killFx.style.setProperty("--c", c);
    killFx.style.setProperty("--g", g);
    const kil = killFx.querySelector(".kil");
    const vic = killFx.querySelector(".vic");
    kil.style.display = killer?.def?.portrait ? "" : "none";
    if (killer?.def?.portrait) kil.src = killer.def.portrait;
    vic.src = victim.def.portrait;
    const teamColor = (u) => (u?.team === player?.team ? "#4da3ff" : "#ff5050");
    killFx.style.setProperty("--k", teamColor(killer));
    killFx.style.setProperty("--v", teamColor(victim));
    killFx.querySelector(".t").textContent = title;
    killFx.querySelector(".s").textContent = sub;
    killFx.classList.remove("on");
    void killFx.offsetWidth;
    killFx.classList.add("on");
  }
  hud.append(killFx);
  const spellBtn = document.createElement("button");
  spellBtn.type = "button";
  spellBtn.className = "spell-btn hit";
  spellBtn.innerHTML = `<span>🗡️</span><kbd>F</kbd><em></em>`;
  spellBtn.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (player) castBattleSpell(player);
  });
  hud.append(hint, deadText, skillBar, banner, goldBtn, slots, shop, minimap, pingEl, tiktokEl, ttTestBtn, ttCfgBtn, ttOverlay, ttPanel, ttCfgPanel, ttConnPanel, score, kdaEl, eventsEl, autoTag, buffBar, recallBtn, spellBtn, channel, boardEl, endScreen, cfgBtn);
  hud.style.display = "none";
  let speechGeneration = 0;
  let finishBrowserSpeech = null;
  // Síntesis de reserva para eventos y para un audio del locutor que no esté disponible.
  function browserSpeech(text, lang) {
    if (!settings.get("voices") || typeof speechSynthesis === "undefined" || typeof SpeechSynthesisUtterance === "undefined") return Promise.resolve();
    return new Promise((resolve) => {
      let done = false;
      let timer;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (finishBrowserSpeech === finish) finishBrowserSpeech = null;
        resolve();
      };
      try {
        const u = new SpeechSynthesisUtterance(text);
        const voices = speechSynthesis.getVoices();
        const english = lang === "en";
        const pre = english ? /^en/i : /^es/i;
        const male = english ? /david|mark|george|daniel|ryan|guy|male|google us/i : /pablo|jorge|raul|raúl|alvaro|álvaro|diego|enrique|male|hombre/i;
        const deep = voices.find((v) => pre.test(v.lang) && male.test(v.name)) || voices.find((v) => pre.test(v.lang));
        if (deep) u.voice = deep;
        u.lang = deep?.lang || (english ? "en-US" : "es-ES");
        u.rate = 0.82;
        u.pitch = 0.35;
        u.volume = 1;
        u.onend = finish;
        u.onerror = finish;
        finishBrowserSpeech = finish;
        // Si el navegador nunca arranca la voz, no bloquear todos los avisos indefinidamente.
        timer = setTimeout(() => { speechSynthesis.cancel(); finish(); }, 20000);
        speechSynthesis.speak(u);
      } catch { finish(); }
    });
  }
  function stopQueuedVoice() {
    speechGeneration++;
    sound.stopAnnouncer();
    if (finishBrowserSpeech) {
      const finish = finishBrowserSpeech;
      try { speechSynthesis.cancel(); } catch {}
      finish();
    }
  }
  async function speakQueued(speech) {
    if (!settings.get("voices")) return;
    const version = speechGeneration;
    sound.setAnnouncementActive(true);
    try {
      const played = speech.key ? await sound.announce(speech.key, speech.lang) : false;
      if (!played && version === speechGeneration && settings.get("voices")) {
        await browserSpeech(speech.lang === "en" ? speech.en : speech.es, speech.lang);
      }
    } finally {
      if (version === speechGeneration) sound.setAnnouncementActive(false);
    }
  }
  const notices = createNotificationQueue({
    show(item) {
      if (item.type === "kill") renderKill(item);
      else { banner.textContent = item.text; banner.style.opacity = 1; }
    },
    hide(item) {
      if (item.type === "kill") killFx.classList.remove("on");
      else banner.style.opacity = 0;
    },
    speak: speakQueued,
    stop: stopQueuedVoice,
  });
  const unsubscribeNoticeSettings = settings.on((key, value) => {
    if (key === "voices" && !value) stopQueuedVoice();
  });
  function say(text, seconds = 3) {
    notices.enqueue({ type: "banner", text, seconds });
  }
  function saySpoken(text, seconds, es, en = es) {
    notices.enqueue({ type: "banner", text, seconds, speech: { es, en, lang: settings.get("voiceLang") } });
  }

  const SKILLS = [
    { action: "skill1", key: "Q", i: 0 },
    { action: "skill2", key: "E", i: 1 },
    { action: "skill3", key: "R", i: 2 },
    { action: "attack", key: "Espacio", atk: true },
  ];
  const skillEls = {};
  const lvlUpEls = [];
  for (const s of SKILLS) {
    const el = document.createElement("div");
    el.className = "sk" + (s.atk ? " atk" : "");
    el.dataset.action = s.action;
    el.innerHTML = s.atk ? "<span></span><em></em>" : `<span></span><em></em><div class="pips">${"<i></i>".repeat(5)}</div>`;
    skillBar.append(el);
    skillEls[s.action] = el;
    if (!s.atk) {
      const up = document.createElement("button");
      up.type = "button";
      up.className = "lvlup hit";
      up.dataset.skill = String(s.i);
      up.textContent = "+";
      up.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        e.stopPropagation();
        upgradeSkill(player, s.i);
      });
      skillBar.append(up);
      lvlUpEls[s.i] = up;
    }
  }
  const skillName = (s) => (s.atk ? t("game.attack") : player ? player.def.skills[s.i].name : t(`game.skill${s.i + 1}`));
  function drawWords() {
    hint.textContent = t("game.hint.keys");
    for (const s of SKILLS) skillEls[s.action].firstChild.innerHTML = `${skillName(s)}<kbd>${s.key}</kbd>`;
  }

  /* ---------- controles ---------- */
  input.bind({
    action: [],
    shop: ["KeyC", "PadSelect"],
    attack: ["Space", "KeyJ", "Mouse0", "PadA"],
    skill1: ["KeyQ", "Digit1", "PadX"],
    skill2: ["KeyE", "Digit2", "PadY"],
    skill3: ["KeyR", "Digit3", "PadR"],
    recall: ["KeyB", "PadL"],
    follow: ["KeyF"],
  });
  function setTouch() {
    input.touch({ move: true, look: false, buttons: SKILLS.map((s) => ({ action: s.action, label: skillName(s) })) });
    const box = document.querySelector("#touch .touch-buttons");
    if (!box) return;
    for (const old of box.querySelectorAll(".lvlup")) old.remove();
    for (const s of SKILLS) {
      if (s.atk) continue;
      const btn = box.querySelector(`.touch-button[data-action="${s.action}"]`);
      if (btn && !btn.querySelector(".pips")) {
        const pips = document.createElement("div");
        pips.className = "pips";
        pips.innerHTML = "<i></i>".repeat(5);
        btn.append(pips);
      }
      const up = document.createElement("button");
      up.type = "button";
      up.className = "lvlup";
      up.dataset.skill = String(s.i);
      up.textContent = "+";
      up.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        e.stopPropagation();
        upgradeSkill(player, s.i);
      });
      box.append(up);
    }
  }

  /* ---------- unidades ---------- */
  const units = new Set();
  function makeBar(unit, cls, name) {
    const bar = document.createElement("div");
    bar.className = `bar ${cls}`;
    bar.innerHTML = isHero(unit) ? `<b><s>1</s>${name ?? ""}</b><i></i><p class="mp"><i></i></p><p class="xp"><i></i></p>` : `<b>${name ?? ""}</b><i></i>`;
    hud.append(bar);
    unit.bar = bar;
  }
  function addUnit(unit) {
    unit.alive = true;
    unit.slow = 0;
    unit.stun = 0;
    unit.flash = 0;
    units.add(unit);
    return unit;
  }
  function removeUnit(unit) {
    units.delete(unit);
    unit.bar?.remove();
  }
  const enemyTeam = (team) => (team === "blue" ? "red" : "blue");
  const isHero = (u) => u?.kind === "hero";

  /* ---------- efectos ---------- */
  const fx = [];
  function ring(at, radius, color, life = 0.45) {
    const mesh = new THREE.Mesh(
      new THREE.RingGeometry(radius * 0.82, radius, 48),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false }),
    );
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(at.x, 0.05, at.z);
    scene.add(mesh);
    fx.push({ mesh, life, max: life, grow: true });
  }

  /* ---------- efectos de golpe: destello, chispas, onda, escombros y temblor de cámara ---------- */
  // Textura de destello: núcleo blanco con brillo y una estrella de cuatro puntas.
  const FLARE_TEX = (() => {
    const c = document.createElement("canvas");
    c.width = c.height = 128;
    const g = c.getContext("2d");
    const rg = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    rg.addColorStop(0, "rgba(255,255,255,1)");
    rg.addColorStop(0.18, "rgba(255,255,255,0.85)");
    rg.addColorStop(0.45, "rgba(255,255,255,0.25)");
    rg.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = rg;
    g.fillRect(0, 0, 128, 128);
    g.fillStyle = "rgba(255,255,255,0.9)";
    for (const r of [0, Math.PI / 2]) {
      g.save();
      g.translate(64, 64);
      g.rotate(r + Math.PI / 4);
      g.beginPath();
      g.moveTo(-62, 0);
      g.quadraticCurveTo(0, 4, 62, 0);
      g.quadraticCurveTo(0, -4, -62, 0);
      g.fill();
      g.restore();
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  })();
  const FX_GEO = { plane: new THREE.PlaneGeometry(1, 1), spark: new THREE.OctahedronGeometry(0.1, 0), rock: new THREE.DodecahedronGeometry(0.22, 0) };
  const MAX_PARTS = 420;
  const parts = [];
  function additive(color, map) {
    return new THREE.MeshBasicMaterial({ color, map, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
  }
  function addPart(p) {
    if (parts.length >= MAX_PARTS) {
      const old = parts.shift();
      scene.remove(old.mesh);
      old.mesh.material.dispose();
      old.glow?.material.dispose();
    }
    scene.add(p.mesh);
    parts.push(p);
  }
  // Destello que mira a la cámara y crece mientras se apaga
  function flare(at, color, size, life = 0.22, spin = 0) {
    const mesh = new THREE.Mesh(FX_GEO.plane, additive(color, FLARE_TEX));
    mesh.position.copy(at);
    addPart({ mesh, kind: "flare", life, max: life, size, spin, roll: Math.random() * Math.PI });
  }
  function sparksAt(at, color, n, speed, { up = 0.6, gravity = 18, life = 0.45, rock = false } = {}) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const s = speed * (0.45 + Math.random() * 0.75);
      const v = new THREE.Vector3(Math.cos(a) * s, (up + Math.random()) * s * 0.7, Math.sin(a) * s);
      const mesh = new THREE.Mesh(rock ? FX_GEO.rock : FX_GEO.spark, rock ? new THREE.MeshStandardMaterial({ color, roughness: 0.9, flatShading: true, transparent: true }) : additive(color));
      mesh.position.copy(at);
      const l = life * (0.6 + Math.random() * 0.6);
      if (!rock) mesh.scale.set(0.6, 0.6, 2.6);
      addPart({ mesh, kind: rock ? "rock" : "spark", v, gravity, life: l, max: l, spinV: rock ? new THREE.Vector3(Math.random() * 9, Math.random() * 9, 0) : null });
    }
  }
  // Temblor de cámara: se queda el más fuerte y se apaga solo
  let shakeAmp = 0;
  const shakeOff = new THREE.Vector3();
  function shake(amount) {
    if (!settings.get("shake")) return;
    shakeAmp = Math.min(0.9, Math.max(shakeAmp, amount));
  }
  const nearPlayer = (at, d = 24) => !player || at.distanceTo(player.obj.position) < d;
  function colorOf(u) {
    if (!u) return "#ffffff";
    if (isHero(u)) return ROLES[u.def.role]?.color ?? GOLD;
    if (u.kind === "monster" || u.kind === "summon") return BUFF_COLOR[u.buff];
    if (u.kind === "tower" || u.kind === "core") return u.team === "blue" ? "#7fc4ff" : "#ff7a5a";
    return u.team === "blue" ? "#9fd0ff" : "#ffb09f";
  }
  // Golpe: power 0.3 (minion) … 2 (habilidad fuerte o boss)
  function hitFx(target, from, power, color, sheet) {
    const at = target.obj.position.clone();
    if (!nearPlayer(at)) return;
    at.y = Math.min(3.2, (target.lift ?? 2.4) * 0.42);
    // Un poco hacia el atacante, para que el impacto salga en la superficie
    const toFrom = from?.obj ? flat(from.obj.position.clone().sub(target.obj.position)) : null;
    if (toFrom && toFrom.lengthSq() > 0.001) at.add(toFrom.clone().setLength(Math.min(0.6, target.radius ?? 0.5)));
    if (sheet) {
      // El efecto del arma, orientado en la dirección del golpe
      const angle = toFrom && toFrom.lengthSq() > 0.001 ? screenAngle(toFrom.clone().negate().normalize()) : 0;
      sheetFx(sheet, at.clone().addScaledVector(camera.position.clone().sub(at).normalize(), 0.6), 1.9 + power * 1.4, { dur: 0.3 + power * 0.12, angle });
    }
    const c = color ?? colorOf(from);
    flare(at, "#ffffff", 1.1 + power * 1.1, 0.12 + power * 0.04, 0);
    flare(at, c, 1.8 + power * 2.2, 0.22 + power * 0.08, 2);
    sparksAt(at, c, Math.round(4 + power * 9), 5 + power * 4);
    if (power >= 0.9) {
      ring(target.obj.position, 1 + power * 0.9, c, 0.35);
      sparksAt(at, "#fff4c8", Math.round(power * 5), 9 + power * 3, { up: 0.3, life: 0.3 });
    }
    if (target === player) shake(0.12 + power * 0.12);
    else if (from === player && power >= 0.9) shake(0.08 + power * 0.08);
  }
  // Golpe contra el suelo: onda doble, rocas que saltan, polvo y temblor fuerte
  function slamFx(at, color, radius) {
    if (!nearPlayer(at, 30)) return;
    ring(at, radius, color, 0.6);
    ring(at, radius * 0.6, "#ffffff", 0.35);
    const p = at.clone().setY(0.3);
    flare(p, color, radius * 1.6, 0.35, 1);
    flare(p.clone().setY(0.8), "#ffffff", radius * 0.7, 0.18);
    sparksAt(p, "#7d8590", 14, 7, { up: 1.2, gravity: 22, life: 0.9, rock: true });
    sparksAt(p, color, 22, 9, { up: 0.5, life: 0.55 });
    shake(player && at.distanceTo(player.obj.position) < radius + 6 ? 0.55 : 0.25);
  }
  /* ---------- hojas de efecto por héroe (public/fx): 4 fases en 2×2, se reproducen en orden ---------- */
  // Cada fase es un plano con las coordenadas de textura de su cuarto de la hoja.
  const FRAME_GEO = [0, 1, 2, 3].map((i) => {
    const g = new THREE.PlaneGeometry(1, 1);
    const uv = g.attributes.uv;
    const col = i % 2;
    const row = Math.floor(i / 2);
    for (let n = 0; n < uv.count; n++) uv.setXY(n, (col + uv.getX(n)) * 0.5, 1 - (row + 1 - uv.getY(n)) * 0.5);
    return g;
  });
  const FX_SHEETS = new Map();
  const texLoader = new THREE.TextureLoader();
  function fxTex(key) {
    if (!FX_SHEETS.has(key)) {
      FX_SHEETS.set(key, null);
      texLoader.load(
        assetUrl(`fx/${key}.png`),
        (tex) => {
          tex.colorSpace = THREE.SRGBColorSpace;
          FX_SHEETS.set(key, tex);
        },
        undefined,
        () => {},
      );
    }
    return FX_SHEETS.get(key);
  }
  // Se cargan al empezar: golpe normal y Q, E, R de cada héroe
  for (const d of HEROES) for (const k of ["basico", "q", "e", "r"]) fxTex(`${d.name.toLowerCase()}-${k}`);
  // Efectos de los eventos del mapa (TikTok): meteorito, rayo, hielo, terremoto, bombardeo y pantano
  for (const k of ["meteorito", "rayo", "hielo", "terremoto", "bombardeo", "pantano"]) fxTex(`mapa-${k}`);
  const fxKey = (h, k) => `${h.def.name.toLowerCase()}-${k}`;
  // Ángulo en pantalla de una dirección del suelo (las hojas apuntan a la derecha)
  const screenAngle = (dir) => Math.atan2(dir.dot(SCREEN_UP), dir.dot(SCREEN_RIGHT));
  // ground: tumbado en el suelo (ondas, remolinos); si no, mira a la cámara
  const FX_GLOW = 0.7; // brillo sumado encima del color de las hojas
  const FX_BRIGHT = 1.9; // intensidad del color de las hojas
  function sheetFx(key, at, size, { dur = 0.4, ground = false, angle = 0 } = {}) {
    const tex = fxTex(key);
    if (!tex || !nearPlayer(at, 26)) return;
    // Destello blanco en el centro del golpe, para que brille más
    if (!ground) flare(at.clone(), "#ffffff", size * 0.55, Math.min(0.25, dur * 0.5), 1.5);
    // Color pintado encima del suelo (transparencia normal) y una capa de brillo suave sumada encima
    // Intensidad por encima de 1: el ajuste de color del juego no los apaga y el resplandor los hace brillar
    const mesh = new THREE.Mesh(FRAME_GEO[0], new THREE.MeshBasicMaterial({ map: tex, color: new THREE.Color(FX_BRIGHT, FX_BRIGHT, FX_BRIGHT), transparent: true, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }));
    const glow = new THREE.Mesh(FRAME_GEO[0], additive("#ffffff", tex));
    glow.material.toneMapped = false;
    glow.material.opacity = FX_GLOW;
    glow.renderOrder = 6;
    mesh.add(glow);
    mesh.position.copy(at);
    if (ground) mesh.position.y = Math.max(at.y, 0.12);
    mesh.renderOrder = 5;
    addPart({ mesh, kind: "sheet", ground, life: dur, max: dur, size, angle, glow });
  }
  function updateHitFx(delta) {
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i];
      p.life -= delta;
      const k = Math.min(1, 1 - p.life / p.max);
      if (p.kind === "sheet") {
        const f = Math.min(3, Math.floor(k * 4));
        p.mesh.geometry = p.glow.geometry = FRAME_GEO[f];
        if (p.ground) p.mesh.rotation.set(-Math.PI / 2, 0, p.angle);
        else {
          p.mesh.quaternion.copy(camera.quaternion);
          p.mesh.rotateZ(p.angle);
        }
        p.mesh.scale.setScalar(p.size * (0.9 + k * 0.2));
        // La última fase se apaga poco a poco
        p.mesh.material.opacity = f < 3 ? 1 : Math.max(0, 1 - (k * 4 - 3));
        p.glow.material.opacity = p.mesh.material.opacity * FX_GLOW;
      } else if (p.kind === "flare") {
        p.mesh.quaternion.copy(camera.quaternion);
        p.roll += p.spin * delta;
        p.mesh.rotateZ(p.roll);
        p.mesh.scale.setScalar(p.size * (0.35 + Math.sqrt(k) * 0.9));
        p.mesh.material.opacity = Math.max(0, 1 - k * k);
      } else {
        p.v.y -= p.gravity * delta;
        p.mesh.position.addScaledVector(p.v, delta);
        if (p.mesh.position.y < 0.08) {
          p.mesh.position.y = 0.08;
          p.v.multiplyScalar(0.45);
          p.v.y = Math.abs(p.v.y) * 0.4;
        }
        if (p.kind === "spark") {
          p.mesh.lookAt(p.mesh.position.clone().add(p.v));
          const s = Math.max(0.01, 1 - k);
          p.mesh.scale.set(0.6 * s, 0.6 * s, 2.6 * s);
        } else {
          p.mesh.rotation.x += p.spinV.x * delta;
          p.mesh.rotation.y += p.spinV.y * delta;
          p.mesh.material.opacity = k > 0.7 ? (1 - k) / 0.3 : 1;
        }
      }
      if (p.life <= 0) {
        scene.remove(p.mesh);
        p.mesh.material.dispose();
        p.glow?.material.dispose();
        parts.splice(i, 1);
      }
    }
  }
  const numbers = [];
  function popNumber(at, amount, cls) {
    if (player && at.distanceTo(player.obj.position) > 20) return;
    const el = document.createElement("div");
    el.className = "dmg " + (cls ?? "");
    el.textContent = typeof amount === "string" ? amount : Math.round(amount);
    hud.append(el);
    numbers.push({ el, pos: at.clone().add(new THREE.Vector3((Math.random() - 0.5) * 0.8, 2.4, 0)), life: 0.9 });
  }
  // Los sonidos de lo que pasa lejos del jugador no se oyen.
  function cueAt(pos, name, opts) {
    if (!player || pos.distanceTo(player.obj.position) < 16) sound.cue(name, opts);
  }

  /* ---------- partida ---------- */
  let match = null; // { lineup, time, kills }
  let player = null;
  let net = null;
  let tiktokNet = null;
  let isHost = true;
  let netSendTimer = 0;
  let nextMinionId = 1;
  const remoteInputs = new Map(); // sessionId -> { stick, attack }
  const AUTOPILOT_AFTER = 5; // segundos sin tocar los controles
  let idleTime = 0;
  let autopilot = false;
  let moveTarget = null; // THREE.Vector3 destino en el mapa
  let camFollow = null; // héroe aliado al que sigue la cámara
  let camFree = null; // THREE.Vector3 posición libre de cámara cuando el jugador está muerto
  const moveMarker = new THREE.Mesh(
    new THREE.RingGeometry(0.45, 0.72, 24),
    new THREE.MeshBasicMaterial({ color: "#7dff8a", transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthWrite: false })
  );
  moveMarker.rotation.x = -Math.PI / 2;
  moveMarker.position.y = 0.06;
  moveMarker.visible = false;
  scene.add(moveMarker);

  function clearMoveOrder() {
    moveTarget = null;
    moveMarker.visible = false;
  }
  function clearCameraOverride() {
    camFollow = null;
    camFree = null;
  }
  function setMoveTarget(pos) {
    if (!player || ended) return;
    const p = keepInside(pos.clone().setY(0));
    if (!player.alive) {
      camFollow = null;
      camFree = p;
      return;
    }
    if (!isHost && net) {
      net.sendInput({ moveTarget: [p.x, p.z] });
    }
    moveTarget = p;
    moveMarker.position.set(p.x, 0.06, p.z);
    moveMarker.visible = true;
    idleTime = 0;
    autopilot = false;
    if (player.recall) cancelRecall(player, "Vuelta a la base cancelada");
  }
  function toggleFollowAlly(ally) {
    if (!player || !ally || ally === player || ally.team !== player.team || ended) return;
    if (camFollow === ally) {
      camFollow = null;
      camFree = null;
      say(`Cámara centrada en ${player.def.name}`, 1.6);
    } else {
      camFollow = ally;
      camFree = null;
      say(`Cámara siguiendo a ${ally.def.name}`, 2);
    }
  }
  const allyButtons = new Map();
  function buildTeamAllies() {
    blueAlliesEl.innerHTML = "";
    redAlliesEl.innerHTML = "";
    allyButtons.clear();
    if (!player) return;
    for (const h of heroes) {
      const isBlue = h.team === player.team;
      const el = document.createElement(isBlue ? "button" : "div");
      if (isBlue) el.type = "button";
      el.className = `team-ally ${isBlue ? "hit" : "red"}${h === player ? " me" : ""}`;
      el.title = h === player ? `${h.def.name} (Tú)` : h.def.name;
      el.innerHTML = `<img src="${h.def.portrait}" alt="${h.def.name}"><em></em>`;
      if (isBlue) {
        el.addEventListener("pointerdown", (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (h === player) {
            clearCameraOverride();
            say(`Cámara centrada en ${player.def.name}`, 1.6);
          } else {
            toggleFollowAlly(h);
          }
        });
      }
      (isBlue ? blueAlliesEl : redAlliesEl).append(el);
      allyButtons.set(h, el);
    }
    drawTeamAllies();
  }
  function drawTeamAllies() {
    for (const [h, el] of allyButtons) {
      const focused = h === player ? !camFollow && !camFree : camFollow === h;
      el.classList.toggle("on", focused && h.team === player?.team);
      el.classList.toggle("is-dead", !h.alive);
      if (!h.alive) el.lastElementChild.textContent = Math.ceil(Math.max(h.respawn, 0));
    }
  }
  function toggleNearestAllyCamera() {
    if (!player) return;
    if (camFollow) {
      toggleFollowAlly(camFollow);
      return;
    }
    const ally = heroes
      .filter((o) => o !== player && o.team === player.team && o.alive)
      .sort((a, b) => a.obj.position.distanceTo(player.obj.position) - b.obj.position.distanceTo(player.obj.position))[0];
    if (ally) toggleFollowAlly(ally);
  }
  const heroes = [];
  const bonus = (h, key) => ITEMS.reduce((sum, it) => sum + (h.owned.has(it.id) ? it[key] ?? 0 : 0), 0);
  // Niveles: cada uno pide más experiencia que el anterior; el 18 es el máximo.
  const MAX_LEVEL = 18;
  const xpToNext = (lvl) => Math.round(80 + 40 * lvl + 6 * lvl * lvl);
  const lvlK = (h) => (h.level ?? 1) - 1;
  // Maná: lo gastan las tres habilidades; crece con el nivel.
  const MANA_COST = [40, 55, 100];
  const maxManaOf = (h) => 300 + 30 * lvlK(h);
  const manaCost = (h, i) => MANA_COST[i] + 3 * lvlK(h);
  const dmgOf = (h) => (h.def.damage + bonus(h, "damage")) * (1 + 0.06 * lvlK(h)) * (1 + (hasBuff(h, "red") ? 0.25 : 0) + (hasBuff(h, "boss") ? 0.3 : 0));
  const speedOf = (h) => (h.def.speed + bonus(h, "speed")) * (1 + 0.015 * lvlK(h)) * (h.slow > 0 ? 0.55 : 1);
  const maxHpOf = (h) => Math.round((h.def.hp + bonus(h, "hp")) * (1 + 0.08 * lvlK(h)));
  const MAX_SKILL_LVL = 5;
  const R_REQ = [6, 8, 12, 14, 14];
  const canUpgradeSkill = (h, i) => !!h && h.skillPts > 0 && h.skillLvls[i] < MAX_SKILL_LVL && (i !== 2 || h.level >= (R_REQ[h.skillLvls[2]] ?? 14));
  function upgradeSkill(h, i) {
    if (!canUpgradeSkill(h, i)) return false;
    if (h === player && !isHost && net) {
      net.sendInput({ upgradeSkill: i });
      sound.cue("click");
      return true;
    }
    h.skillLvls[i]++;
    h.skillPts--;
    if (h === player) {
      sound.cue("click");
      say(`${h.def.skills[i].name} · Nivel ${h.skillLvls[i]}`, 1.6);
    }
    return true;
  }
  function gainXp(h, n) {
    if (!h || n <= 0 || h.level >= MAX_LEVEL) return;
    h.xp += n;
    while (h.level < MAX_LEVEL && h.xp >= xpToNext(h.level)) {
      h.xp -= xpToNext(h.level);
      h.level++;
      if (h.skillLvls.some((l) => l < MAX_SKILL_LVL)) {
        h.skillPts++;
        if (h !== player || autopilot) {
          const avail = [0, 1, 2].filter((i) => canUpgradeSkill(h, i));
          if (avail.length) upgradeSkill(h, avail[Math.floor(Math.random() * avail.length)]);
        }
      }
      // Al subir, gana vida y maná en proporción al nuevo máximo
      const hpGain = maxHpOf(h) - h.maxHp;
      h.maxHp = maxHpOf(h);
      if (h.alive) h.hp += hpGain;
      h.mana = Math.min(maxManaOf(h), h.mana + 30);
      if (h.alive) ring(h.obj.position, 1.6, "#ffd76a", 0.6);
      if (h === player) {
        say(h.level >= MAX_LEVEL ? `¡Nivel ${h.level}! Nivel máximo` : `¡Nivel ${h.level}!`, 2);
        sound.cue("shieldUp");
      }
    }
    if (h.level >= MAX_LEVEL) h.xp = 0;
  }
  // Experiencia por cada baja: la comparten los héroes enemigos cercanos.
  function awardXp(target, killer) {
    const near = (team, r) => heroes.filter((h) => h.alive && h.team === team && h.obj.position.distanceTo(target.obj.position) < r);
    const foe = target.team === "neutral" ? killer?.team : enemyTeam(target.team);
    if (target.kind === "minion") {
      for (const h of near(foe, 12)) gainXp(h, 32);
    } else if (target.kind === "tower") {
      for (const h of heroes) {
        if (h.team === foe) gainXp(h, 120);
      }
    } else if (isHero(target)) {
      const n = 140 + 35 * lvlK(target);
      if (isHero(killer)) gainXp(killer, n);
      for (const h of near(foe, 12)) {
        if (h !== killer) gainXp(h, n * 0.5);
      }
    } else if (target.kind === "monster" && isHero(killer)) {
      if (target.boss || target.turtle) {
        for (const h of heroes) {
          if (h.team === killer.team) gainXp(h, 350);
        }
      } else gainXp(killer, 160);
    }
  }
  const intervalOf = (h) => Math.max(0.24, h.def.interval * Math.max(0.65, 1 - 0.02 * lvlK(h))) * (h.haste > 0 ? 0.6 : 1) * (h.inspire > 0 ? 0.52 : 1);
  const cdOf = (h, s, i) => {
    const sLvl = i != null ? (h.skillLvls?.[i] ?? 1) : 1;
    return h === player && tuning.held("nocd") ? 0.15 : s.cd * (1 - 0.08 * (sLvl - 1)) * (1 - bonus(h, "cdr")) * (hasBuff(h, "blue") ? 0.7 : 1);
  };
  const respawnTime = () => Math.min(tuning.get("respawn.max"), tuning.get("respawn.base") + (tuning.get("respawn.perMin") * (match?.time ?? 0)) / 60);
  const fmtTime = (s) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

  function spawnHero(slot, team, index, lane, laneOff) {
    const def = heroById(slot.heroId);
    const obj = new THREE.Group();
    const fallback = buildPawn(team === "blue" ? BLUE : RED);
    obj.add(fallback);
    // Disco del equipo bajo los pies
    const disc = new THREE.Mesh(
      new THREE.RingGeometry(0.55, 0.75, 32),
      new THREE.MeshBasicMaterial({ color: slot.isPlayer ? "#7dff8a" : team === "blue" ? "#5aa8ff" : "#ff5a4a", transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthWrite: false }),
    );
    disc.rotation.x = -Math.PI / 2;
    disc.position.y = 0.06;
    obj.add(disc);
    scene.add(obj);
    const rot = { x: tuning.get("sword.rx"), y: tuning.get("sword.ry"), z: tuning.get("sword.rz") };
    const h = {
      kind: "hero",
      team,
      def,
      slot,
      obj,
      radius: def.role === "tank" ? 0.6 : 0.5,
      maxHp: def.hp,
      hp: def.hp,
      cd: { attack: 0, s1: 0, s2: 0, s3: 0 },
      act: null,
      shield: 0,
      shieldTime: 0,
      haste: 0,
      owned: new Set(),
      buffs: {},
      level: 1,
      xp: 0,
      skillLvls: slot.isPlayer ? [0, 0, 0] : [1, 0, 0],
      skillPts: slot.isPlayer ? 1 : 0,
      spell: slot.spell || defaultSpellFor(slot.role),
      spellCd: 0,
      inspire: 0,
      purifyImmune: 0,
      sprintImmune: 0,
      vengeance: 0,
      mana: 300,
      recall: null,
      gold: 0,
      kills: 0,
      deaths: 0,
      assists: 0,
      cs: 0,
      streak: 0,
      lastKillAt: -999,
      hitBy: new Map(),
      respawn: 0,
      lane,
      laneOff,
      // Aparece detrás del núcleo, lo más atrás posible dentro de la base.
      spawn: keepInside(new THREE.Vector3((index - (match.lineup[team].length - 1) / 2) * 1.4, 0, SPAWN_Z[team])),
      ai: { think: 0, target: null, retreat: false, buyCheck: 0 },
      isPlayer: slot.isPlayer,
      weapons: [],
    };
    h.anim = animated(def.model, obj, fallback, { idle: def.anims.idle, onModel: (model) => (h.weapons = arm(model, def.weapon, rot)) });
    addUnit(h);
    h.lift = def.role === "tank" ? 3.55 : 3.25;
    makeBar(h, `${slot.isPlayer ? "me" : team} hero`, slot.isPlayer ? `${def.name} (Tú)` : def.name);
    obj.position.copy(h.spawn);
    obj.rotation.y = team === "blue" ? Math.PI : 0;
    heroes.push(h);
    return h;
  }

  function startMatch(lineup, saved) {
    resetMatch();
    const mode = lineup.mode ?? "classic";
    buildMap(mode);
    match = { lineup, mode, time: saved?.time ?? 0, kills: saved?.kills ?? { blue: 0, red: 0 } };
    for (const team of ["blue", "red"]) {
      // Cada bot a su carril según el rol; si comparten carril, uno a cada lado del camino.
      const count = {};
      lineup[team].forEach((slot, i) => {
        const lane = MODES[mode].laneOf(heroById(slot.heroId).role);
        const k = (count[lane] = (count[lane] ?? 0) + 1) - 1;
        const offs = mode === "classic" ? [0, -2.4, 2.4] : [-1.6, 1.6, 0];
        spawnHero(slot, team, i, lane, offs[k] ?? 0);
      });
    }
    net = lineup.net ?? null;
    isHost = !net || !!lineup.isHost;
    netSendTimer = 0;
    nextMinionId = 1;
    remoteInputs.clear();
    if (net) {
      net.room.onMessage("remoteInput", ({ sessionId, input: ri }) => {
        if (!isHost) return;
        const rh = heroes.find((h) => h.slot.sessionId === sessionId);
        if (!rh) return;
        if (ri.stick !== undefined || ri.attack !== undefined) {
          remoteInputs.set(sessionId, { stick: ri.stick ?? { x: 0, y: 0 }, attack: !!ri.attack, at: performance.now() });
          if (ri.stick && (ri.stick.x * ri.stick.x + ri.stick.y * ri.stick.y > 0.0001)) rh.remoteMoveTarget = null;
        }
        if (ri.moveTarget) {
          rh.remoteMoveTarget = keepInside(new THREE.Vector3(ri.moveTarget[0], 0, ri.moveTarget[1]));
          if (rh.recall) cancelRecall(rh);
        }
        if (ri.cast != null) cast(rh, ri.cast);
        if (ri.recall) {
          if (rh.recall) cancelRecall(rh);
          else startRecall(rh);
        }
        if (ri.upgradeSkill != null) upgradeSkill(rh, ri.upgradeSkill);
        if (ri.buyItem) buyItemFor(rh, ri.buyItem);
        if (ri.battleSpell) castBattleSpell(rh);
      });
      net.room.onMessage("state", (snap) => {
        if (!isHost) applyNetState(snap);
      });
      net.room.onMessage("fxEvent", (ev) => {
        if (isHost || !match || !ev) return;
        const h = heroes[ev.hi];
        if (!h || !h.alive) return;
        if (ev.k === "atk") {
          h.anim.once(h.def.anims.attack, ev.dur || 0.45);
          cueAt(h.obj.position, h.def.ranged ? (h.def.ranged.arrow ? "arrow" : "bolt") : "swing", { gain: 0.6 });
          if (ev.tx != null && ev.tz != null) ring(new THREE.Vector3(ev.tx, 0, ev.tz), 1.1, h.def.ranged?.color || "#ffe08a", 0.35);
        } else if (ev.k === "sk") {
          h.anim.once(h.def.anims[ev.key], ev.dur || 0.6);
          cueAt(h.obj.position, ev.snd || "spin");
          ring(new THREE.Vector3(ev.x ?? h.obj.position.x, 0, ev.z ?? h.obj.position.z), ev.r || 2.2, ev.c || "#7fd0ff", 0.5);
        }
      });
      net.room.onMessage("playerLeft", ({ sessionId, hostId }) => {
        remoteInputs.delete(sessionId);
        if (hostId === lineup.sessionId) isHost = true;
      });
      bindTikTokRoom(net);
      tiktokNet = net;
      tiktokEl.style.display = isHost ? "flex" : "none";
      ttTestBtn.style.display = isHost ? "flex" : "none";
      ttCfgBtn.style.display = isHost ? "flex" : "none";
      ttOverlay.style.display = "flex";
      ttPanel.classList.remove("open");
      ttCfgPanel.classList.remove("open");
    boardEl.classList.remove("open");
      tiktokEl.textContent = "🎵 TikTok";
      if (lineup.tiktokUser && isHost) connectTikTokChannel(lineup.tiktokUser, lineup.serverUrl);
    } else {
      tiktokNet = null;
      tiktokEl.style.display = "flex";
      ttTestBtn.style.display = "flex";
      ttCfgBtn.style.display = "flex";
      ttOverlay.style.display = "flex";
      ttPanel.classList.remove("open");
      ttCfgPanel.classList.remove("open");
    boardEl.classList.remove("open");
      tiktokEl.classList.remove("live");
      tiktokEl.textContent = "🎵 TikTok";
      if (lineup.tiktokUser) connectTikTokChannel(lineup.tiktokUser, lineup.serverUrl);
    }
    player = heroes.find((h) => h.isPlayer);
    const spDef = spellById(player?.spell);
    spellBtn.querySelector("span").textContent = spDef.icon;
    spellBtn.title = `${spDef.name} (${spDef.en}) · ${spDef.cd}s (F)`;
    revitalizeZones.length = 0;
    setCameraYaw(CAM_YAW + (player?.team === "red" ? Math.PI : 0));
    score.children[0].className = player?.team === "red" ? "r" : "b";
    score.children[2].className = player?.team === "red" ? "b" : "r";
    sound.preloadVoices([...new Set(heroes.map((h) => h.def.name.toLowerCase()))]);
    idleTime = 0;
    autopilot = false;
    clearMoveOrder();
    clearCameraOverride();
    buildTeamAllies();
    if (saved?.player) {
      player.obj.position.fromArray(saved.player.at);
      player.gold = saved.player.gold;
      for (const id of saved.player.owned) player.owned.add(id);
      player.level = saved.player.level ?? 1;
      player.xp = saved.player.xp ?? 0;
      if (Array.isArray(saved.player.skillLvls)) player.skillLvls = saved.player.skillLvls.slice(0, 3);
      player.skillPts = saved.player.skillPts ?? 1;
      player.kills = saved.player.kills ?? 0;
      player.deaths = saved.player.deaths ?? 0;
      player.assists = saved.player.assists ?? 0;
      player.maxHp = player.hp = maxHpOf(player);
      player.mana = maxManaOf(player);
    }
    waveTimer = saved?.waveTimer ?? 4;
    hud.style.display = "";
    drawWords();
    setTouch();
    drawGold();
    placeCamera();
    sound.softMusic(false);
    if (flow.state === "ready" || flow.state === "over") flow.start();
    say(t("game.goal"), 4);
  }

  function resetMatch() {
    notices.clear();
    for (const h of heroes) {
      h.anim.dispose();
      scene.remove(h.obj);
      removeUnit(h);
    }
    heroes.length = 0;
    player = null;
    for (const m of minions) {
      m.anim.dispose();
      removeUnit(m);
      scene.remove(m.obj);
    }
    minions.length = 0;
    for (const p of projectiles) scene.remove(p.mesh);
    projectiles.length = 0;
    for (const z of zones) scene.remove(z.mesh);
    zones.length = 0;
    for (const u of units) {
      if (u.kind === "tower" || u.kind === "core") {
        revive(u);
        u.obj.traverse((o) => (o.visible = true));
      }
    }
    ended = false;
    endScreen.style.display = "none";
    deadText.style.display = "none";
    toggleShop(false);
    clearMoveOrder();
    clearCameraOverride();
    blueAlliesEl.innerHTML = "";
    redAlliesEl.innerHTML = "";
    allyButtons.clear();
    remoteInputs.clear();
    if (tiktokNet && tiktokNet !== net) {
      tiktokNet.leave();
    }
    tiktokNet = null;
    if (net) {
      net.leave();
      net = null;
    }
    isHost = true;
    resetMapEvents();
    ttPanel.classList.remove("open");
    boardEl.classList.remove("open");
    match = null;
  }

  /* ---------- daño, muerte y recompensas ---------- */
  function damage(target, amount, opts = {}) {
    if (!target.alive) return;
    const from = opts.from;
    if (target === player && tuning.held("god")) amount = 0;
    if (isHero(target) && !opts.trueDamage) amount *= 1 - bonus(target, "armor") * (from?.inspire > 0 ? 0.4 : 1);
    if (isHero(target) && target.vengeance > 0 && amount > 0 && !opts.noReflect) {
      amount *= 0.65;
      if (from && from.alive && from !== target && from.team !== target.team) {
        damage(from, amount * 0.5, { from: target, noReflect: true });
      }
    }
    if (isHero(from) && from.team === "red") amount *= tuning.get("bots.redDamage");
    // Tortuga y Señor del Río aliados: aguantan las torres y las derriban más rápido
    const structure = (u) => u?.kind === "tower" || u?.kind === "core";
    if (target.kind === "summon" && structure(from)) amount *= 0.4;
    if (from?.kind === "summon" && structure(target)) amount *= 1.5;
    if (isProtected(target)) {
      if (from === player) {
        popNumber(target.obj.position.clone().setY(3), t("game.protected"), "info");
        sound.cue("denied");
      }
      return;
    }
    if (target.shield > 0) {
      const soak = Math.min(target.shield, amount);
      target.shield -= soak;
      amount -= soak;
    }
    if (target === player && amount > 0) sound.cue("hurt");
    if (amount > 0 && target.recall) cancelRecall(target, "¡Te han interrumpido!");
    target.hp -= amount;
    target.flash = 0.12;
    target.lastHit = 0;
    if (isHero(from) && from.inspire > 0 && amount > 0) {
      from.hp = Math.min(from.maxHp, from.hp + 45);
    }
    if (isHero(from) && isHero(target)) {
      const now = match?.time ?? 0;
      target.lastHeroHit = { by: from, at: now };
      if (amount > 0 && from.team !== target.team) target.hitBy.set(from, now);
    }
    if (amount > 0) popNumber(target.obj.position, amount, target === player ? "hurt" : opts.big ? "big" : "");
    if (amount > 0) {
      // Fuerza del efecto: los golpes entre minions son pequeños; habilidades, aturdimientos y monstruos, grandes
      let power = Math.min(1.6, 0.35 + amount / 220);
      if (from?.kind === "minion" && target.kind === "minion") power = 0.3;
      if (opts.big || opts.stun) power = Math.max(power, 1.3);
      if (from?.kind === "monster" || from?.kind === "summon") power = Math.max(power, from.boss ? 1.8 : 1.1);
      hitFx(target, from, power, undefined, isHero(from) && opts.fx ? fxKey(from, opts.fx) : null);
    }
    if (target.kind === "monster" && isHero(from) && !target.aggro?.alive) target.aggro = from;
    if (opts.slow) target.slow = Math.max(target.slow, opts.slow);
    if (opts.stun) target.stun = Math.max(target.stun, opts.stun);
    if (target.hp <= 0) {
      // Un héroe que muere a manos de torre o minions se lo apunta el último héroe que le pegó.
      let killer = from;
      if (isHero(target) && !isHero(from) && target.lastHeroHit && match.time - target.lastHeroHit.at < 6) killer = target.lastHeroHit.by;
      reward(killer, target);
      awardXp(target, killer);
      if (target.onZero) target.onZero(killer);
      else die(target, killer);
    }
  }
  function die(unit, killer) {
    cueAt(unit.obj.position, { hero: "heroDown", minion: "minionDown", tower: "structureDown", core: "structureDown" }[unit.kind] ?? "minionDown");
    unit.alive = false;
    unit.hp = 0;
    unit.bar.style.display = "none";
    ring(unit.obj.position, 2, unit.team === "blue" ? BLUE : RED, 0.7);
    if (unit.kind !== "minion" && nearPlayer(unit.obj.position)) {
      // Caída de héroe, monstruo o estructura: explosión de luz
      const c = unit.kind === "monster" || unit.kind === "summon" ? BUFF_COLOR[unit.buff] : unit.team === "blue" ? BLUE : RED;
      const at = unit.obj.position.clone().setY(1.4);
      flare(at, "#ffffff", 4, 0.3, 1);
      flare(at, c, 7, 0.5, -1);
      sparksAt(at, c, 26, 10, { up: 0.8, life: 0.8 });
      ring(unit.obj.position, 4, c, 0.6);
      if (unit === player || unit.boss) shake(0.45);
    }
    if (unit.kind === "minion") unit.anim.once("Dead", 1, { lock: true });
    if (isHero(unit)) {
      unit.anim.once(unit.def.anims.dead, 1.2, { lock: true });
      unit.act = null;
      unit.shield = 0;
      dropBuffs(unit, killer);
      unit.deaths++;
      unit.respawn = respawnTime();
      match.kills[enemyTeam(unit.team)]++;
      const now = match?.time ?? 0;
      if (isHero(killer)) {
        killer.kills++;
        killer.streak = now - (killer.lastKillAt ?? -999) <= 30 ? Math.min(5, (killer.streak || 0) + 1) : 1;
        killer.lastKillAt = now;
      }
      for (const [attacker, at] of unit.hitBy) {
        if (attacker !== killer && attacker.team !== unit.team && now - at <= 10) attacker.assists++;
      }
      unit.hitBy.clear();
      // Racha sin morir: quien la corta hace un "shutdown"
      const victimSpree = unit.spree || 0;
      unit.spree = 0;
      if (isHero(killer)) killer.spree = (killer.spree || 0) + 1;
      const en = settings.get("voiceLang") === "en";
      const MULTIS = en ? ["", "", "DOUBLE KILL!", "TRIPLE KILL!", "MANIAC!", "SAVAGE!"] : ["", "", "¡DOBLE ASESINATO!", "¡TRIPLE ASESINATO!", "¡MANÍACO!", "¡SALVAJE!"];
      const MULTI_KEYS = ["", "", "double-kill", "triple-kill", "maniac", "savage"];
      const MULTI_TIERS = ["", "", "double", "triple", "maniac", "savage"];
      const killerHero = isHero(killer);
      const allyKiller = killerHero && killer.team === player?.team;
      const streak = killerHero ? killer.streak || 1 : 0;
      const firstBlood = killerHero && !match.firstBlood;
      if (killerHero) match.firstBlood = true;
      const shutdown = killerHero && victimSpree >= 3;
      let title, tier, key;
      if (streak >= 2) {
        title = MULTIS[streak];
        tier = allyKiller ? MULTI_TIERS[streak] : "enemy";
        key = (allyKiller ? "" : "enemy-") + MULTI_KEYS[streak];
      } else if (firstBlood) {
        title = en ? "FIRST BLOOD!" : "¡PRIMERA SANGRE!";
        tier = "first";
        key = "first-blood";
      } else if (shutdown) {
        title = en ? "SHUTDOWN!" : "¡RACHA CORTADA!";
        tier = "shutdown";
        key = "shutdown";
      } else {
        const allyDown = unit.team === player?.team;
        title = allyDown ? (en ? "ALLY SLAIN" : "¡ALIADO CAÍDO!") : en ? "ENEMY SLAIN!" : "¡ENEMIGO ELIMINADO!";
        tier = unit.team === player?.team ? "enemy" : "kill";
        key = unit.team === player?.team ? "ally-slain" : "enemy-slain";
      }
      const sub = killerHero ? (killer.isPlayer ? `Has derrotado a ${unit.def.name}` : unit.isPlayer ? `${killer.def.name} te ha derrotado` : `${killer.def.name} ha derrotado a ${unit.def.name}`) : unit.isPlayer ? "Has caído" : `${unit.def.name} ha caído`;
      notices.enqueue({ type: "kill", killer: killerHero ? killer : null, victim: unit, title, sub, tier, seconds: 2.6,
        speech: { key, es: title.replace(/[¡!]/g, ""), en: key.replace(/-/g, " "), lang: en ? "en" : "es" } });
      sound.cue(streak >= 4 ? "win" : "heroKill");
    }
  }
  function revive(unit, at) {
    unit.alive = true;
    unit.hp = unit.maxHp;
    unit.obj.visible = true;
    unit.anim?.unlock();
    unit.bar.style.display = "";
    unit.stun = unit.slow = 0;
    if (at) unit.obj.position.copy(at);
  }
  function giveGold(h, n, at) {
    if (!n || !h) return;
    h.gold += n;
    if (h === player) {
      sound.cue("gold");
      if (at) popNumber(at.clone().setY(at.y + 0.6), t("game.gold.gain", { n }), "goldgain");
      goldBtn.classList.remove("pulse");
      void goldBtn.offsetWidth;
      goldBtn.classList.add("pulse");
    }
  }
  function reward(killer, target) {
    if (target.kind === "tower") {
      for (const h of heroes) if (h.team !== target.team) giveGold(h, tuning.get("gold.tower"), target.obj.position);
      return;
    }
    if (!isHero(killer)) return;
    if (target.kind === "minion") killer.cs = (killer.cs || 0) + 1;
    const n = { minion: tuning.get("gold.minion"), hero: tuning.get("gold.hero") }[target.kind];
    giveGold(killer, n, target.obj.position);
  }

  // Las torres de un carril caen en orden (exterior, interior). El núcleo solo se puede atacar
  // cuando hay al menos un carril de su equipo sin torres.
  function isProtected(unit) {
    if (unit.kind === "tower") {
      for (const u of units) if (u.kind === "tower" && u.alive && u.team === unit.team && u.lane === unit.lane && u.tier < unit.tier) return true;
      return false;
    }
    if (unit.kind === "core") {
      return scenery.lanes.every((l) => [...units].some((u) => u.kind === "tower" && u.alive && u.team === unit.team && u.lane === l.id));
    }
    return false;
  }
  function enemiesOf(unit) {
    const out = [];
    for (const u of units) if (u.alive && u.team !== unit.team) out.push(u);
    return out;
  }
  function nearestEnemy(unit, range, { heroFirst = false, skipProtected = true } = {}) {
    let best = null;
    let bestD = range;
    let hero = null;
    let heroD = range;
    for (const u of enemiesOf(unit)) {
      if (skipProtected && isProtected(u)) continue;
      const d = u.obj.position.distanceTo(unit.obj.position) - u.radius;
      if (d < bestD) {
        bestD = d;
        best = u;
      }
      if (isHero(u) && d < heroD) {
        heroD = d;
        hero = u;
      }
    }
    return heroFirst && hero ? hero : best;
  }
  const flat = (v) => v.setY(0);
  const facing = (obj) => new THREE.Vector3(Math.sin(obj.rotation.y), 0, Math.cos(obj.rotation.y));
  function faceTo(obj, dir, delta, rate = 14) {
    if (dir.lengthSq() < 1e-6) return;
    const want = Math.atan2(dir.x, dir.z);
    let diff = want - obj.rotation.y;
    diff = Math.atan2(Math.sin(diff), Math.cos(diff));
    obj.rotation.y += delta == null ? diff : Math.sign(diff) * Math.min(Math.abs(diff), rate * delta);
  }
  // Rodear torres, núcleos, árboles y rocas en vez de chocar de frente con ellos.
  function avoidObstacle(pos, dir, ox, oz, radius, lookAhead, pad) {
    const rx = pos.x - ox;
    const rz = pos.z - oz;
    const along = -(rx * dir.x + rz * dir.z);
    if (along <= -0.5 || along > radius + lookAhead) return;
    const px = dir.z;
    const pz = -dir.x;
    const side = px * rx + pz * rz;
    const clear = radius + pad;
    if (Math.abs(side) < clear) {
      let s = Math.sign(side);
      if (Math.abs(side) < 0.05) s = Math.sign(px * (pos.x - ox || 1)) || 1;
      dir.x += px * s * 2;
      dir.z += pz * s * 2;
      dir.normalize();
    }
  }
  /* ---------- navegación: cuadrícula del mapa + A* para rodear grupos de árboles y bordes ---------- */
  const NAV_CELL = 1;
  let nav = null;
  function buildNav() {
    const mode = scenery?.mode ?? "classic";
    const half = 62;
    const n = Math.ceil((half * 2) / NAV_CELL);
    const blocked = new Uint8Array(n * n);
    const p = new THREE.Vector3();
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const x = -half + (i + 0.5) * NAV_CELL;
        const z = -half + (j + 0.5) * NAV_CELL;
        p.set(x, 0, z);
        clampToMap(mode, p);
        let b = Math.hypot(p.x - x, p.z - z) > 0.3;
        if (!b) for (const t of scenery?.trees ?? []) if (Math.hypot(x - t.x, z - t.z) < t.r + 0.75) { b = true; break; }
        blocked[j * n + i] = b ? 1 : 0;
      }
    }
    nav = { half, n, blocked, key: scenery };
  }
  const navCell = (x, z) => [Math.floor((x + nav.half) / NAV_CELL), Math.floor((z + nav.half) / NAV_CELL)];
  const navFree = (i, j) => i >= 0 && j >= 0 && i < nav.n && j < nav.n && !nav.blocked[j * nav.n + i];
  const navPos = (i, j) => new THREE.Vector3(-nav.half + (i + 0.5) * NAV_CELL, 0, -nav.half + (j + 0.5) * NAV_CELL);
  // ¿Se puede ir en línea recta de a a b sin pisar celdas bloqueadas?
  function navClear(ax, az, bx, bz) {
    const d = Math.hypot(bx - ax, bz - az);
    const steps = Math.ceil(d / (NAV_CELL * 0.5));
    for (let k = 1; k <= steps; k++) {
      const [i, j] = navCell(ax + ((bx - ax) * k) / steps, az + ((bz - az) * k) / steps);
      if (!navFree(i, j)) return false;
    }
    return true;
  }
  // Celda libre más cercana (por si el punto cae dentro de un árbol)
  function nearestFree(i, j) {
    if (navFree(i, j)) return [i, j];
    for (let r = 1; r < 6; r++)
      for (let dj = -r; dj <= r; dj++)
        for (let di = -r; di <= r; di++) if (Math.max(Math.abs(di), Math.abs(dj)) === r && navFree(i + di, j + dj)) return [i + di, j + dj];
    return null;
  }
  function findPath(from, to) {
    const s = nearestFree(...navCell(from.x, from.z));
    const g = nearestFree(...navCell(to.x, to.z));
    if (!s || !g) return null;
    const n = nav.n;
    const start = s[1] * n + s[0];
    const goal = g[1] * n + g[0];
    const gScore = new Float32Array(n * n).fill(Infinity);
    const came = new Int32Array(n * n).fill(-1);
    const closed = new Uint8Array(n * n);
    const heap = [];
    const push = (id, f) => {
      heap.push([f, id]);
      let c = heap.length - 1;
      while (c > 0) {
        const p = (c - 1) >> 1;
        if (heap[p][0] <= heap[c][0]) break;
        [heap[p], heap[c]] = [heap[c], heap[p]];
        c = p;
      }
    };
    const pop = () => {
      const top = heap[0];
      const last = heap.pop();
      if (heap.length) {
        heap[0] = last;
        let c = 0;
        for (;;) {
          const l = c * 2 + 1;
          const r = l + 1;
          let m = c;
          if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
          if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
          if (m === c) break;
          [heap[m], heap[c]] = [heap[c], heap[m]];
          c = m;
        }
      }
      return top;
    };
    const hEst = (id) => Math.hypot((id % n) - g[0], Math.floor(id / n) - g[1]);
    gScore[start] = 0;
    push(start, hEst(start));
    let iter = 0;
    while (heap.length && iter++ < 9000) {
      const [, cur] = pop();
      if (cur === goal) break;
      if (closed[cur]) continue;
      closed[cur] = 1;
      const ci = cur % n;
      const cj = Math.floor(cur / n);
      for (let dj = -1; dj <= 1; dj++)
        for (let di = -1; di <= 1; di++) {
          if (!di && !dj) continue;
          const ni = ci + di;
          const nj = cj + dj;
          if (!navFree(ni, nj)) continue;
          // No cortar esquinas entre dos celdas bloqueadas
          if (di && dj && (!navFree(ci + di, cj) || !navFree(ci, cj + dj))) continue;
          const id = nj * n + ni;
          const ng = gScore[cur] + (di && dj ? 1.414 : 1);
          if (ng < gScore[id]) {
            gScore[id] = ng;
            came[id] = cur;
            push(id, ng + hEst(id));
          }
        }
    }
    if (came[goal] === -1 && goal !== start) return null;
    const cells = [];
    for (let c = goal; c !== -1; c = came[c]) cells.push(c);
    cells.reverse();
    // Suavizado: quedarse solo con los puntos de giro necesarios
    const pts = cells.map((c) => navPos(c % n, Math.floor(c / n)));
    const out = [];
    let a = from.clone().setY(0);
    let k = 0;
    while (k < pts.length - 1) {
      let far = k + 1;
      for (let m = pts.length - 1; m > k + 1; m--) if (navClear(a.x, a.z, pts[m].x, pts[m].z)) { far = m; break; }
      out.push(pts[far]);
      a = pts[far];
      k = far;
    }
    out.push(to.clone().setY(0));
    return out;
  }
  // Camino guardado por unidad (clave: su vector de posición)
  const navPaths = new WeakMap();
  function pathGoal(pos, goal) {
    if (!scenery) return goal;
    if (!nav || nav.key !== scenery) buildNav();
    const target = pos.clone().add(goal).setY(0);
    if (goal.length() < 1.2 || navClear(pos.x, pos.z, target.x, target.z)) {
      navPaths.delete(pos);
      return goal;
    }
    let c = navPaths.get(pos);
    const now = performance.now();
    if (!c || c.target.distanceTo(target) > 2 || now - c.at > 1500 || !c.path) {
      c = { target, at: now, path: findPath(pos, target), i: 0 };
      navPaths.set(pos, c);
    }
    if (!c.path) return goal;
    // Saltar al punto más lejano que ya se ve en línea recta
    while (c.i < c.path.length - 1 && (Math.hypot(c.path[c.i].x - pos.x, c.path[c.i].z - pos.z) < 0.8 || navClear(pos.x, pos.z, c.path[c.i + 1].x, c.path[c.i + 1].z))) c.i++;
    return c.path[c.i].clone().sub(pos).setY(0);
  }
  function steer(pos, goal, ignore) {
    goal = pathGoal(pos, goal.clone().setY(0));
    const dir = goal.clone().setY(0);
    if (dir.lengthSq() < 1e-6) return dir;
    dir.normalize();
    const orig = dir.clone();
    for (const u of units) {
      if ((u.kind !== "tower" && u.kind !== "core") || !u.alive || u === ignore) continue;
      avoidObstacle(pos, dir, u.obj.position.x, u.obj.position.z, u.radius, 3.5, 1);
    }
    for (const t of scenery?.trees ?? []) {
      avoidObstacle(pos, dir, t.x, t.z, t.r, 2.2, 0.75);
    }
    // Si dos árboles empujan en direcciones opuestas y bloquean el avance, elegir un rodeo lateral limpio.
    if (dir.dot(orig) < 0) {
      const sideA = new THREE.Vector3(-orig.z, 0, orig.x);
      const sideB = sideA.clone().negate();
      const score = (v) => (scenery?.trees ?? []).filter((t) => Math.hypot(pos.x + v.x * 2.2 - t.x, pos.z + v.z * 2.2 - t.z) < t.r + 1.2).length;
      dir.copy(score(sideA) <= score(sideB) ? sideA : sideB);
    }
    // Si roza un tronco, deslizar tangencialmente en la dirección deseada para no quedarse clavado.
    for (const t of scenery?.trees ?? []) {
      const dx = pos.x - t.x;
      const dz = pos.z - t.z;
      const d = Math.hypot(dx, dz);
      if (d < t.r + 0.65 && d > 1e-4) {
        const tx = -dz / d;
        const tz = dx / d;
        const s = tx * orig.x + tz * orig.z >= 0 ? 1 : -1;
        dir.set(tx * s, 0, tz * s).normalize();
        break;
      }
    }
    return dir;
  }

  /* ---------- torres ---------- */
  function createTower(team, lane, tier, at) {
    {
      const thing = { object: new THREE.Group() };
      thing.object.position.copy(at);
      // Mira hacia el carril enemigo
      const d = dirAt(laneById(lane), progressOf(laneById(lane), at).s);
      thing.object.rotation.y = Math.atan2(team === "blue" ? d.x : -d.x, team === "blue" ? d.z : -d.z);
      scenery.group.add(thing.object);
      const color = team === "blue" ? BLUE : RED;
      const placed = placeModel(team === "blue" ? "models/torre-azul.glb" : "models/torre-roja.glb", thing.object);
      const range = 7.5;
      const zone = new THREE.Mesh(
        new THREE.RingGeometry(range - 0.15, range, 64),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false }),
      );
      zone.rotation.x = -Math.PI / 2;
      zone.position.y = 0.06;
      thing.object.add(zone);
      const unit = addUnit({ kind: "tower", team, lane, tier, obj: thing.object, radius: 1.7, maxHp: 3500, hp: 3500, atk: 0, range, target: null });
      makeBar(unit, `${team} hero`, "");
      unit.lift = 6.8;
      unit.onZero = (killer) => {
        die(unit, killer);
        thing.object.visible = true;
        placed.holder.visible = false;
        zone.visible = false;
        ring(thing.object.position, 4, GOLD, 0.9);
        say(team === "blue" ? "¡Han destruido una torre azul!" : "¡Torre roja destruida!", 2.5);
      };
      unit.update = (delta) => {
        if (!unit.alive) return;
        unit.atk -= delta;
        const at = thing.object.position;
        // Como en un MOBA: minions primero, salvo un héroe que ataca a un héroe aliado bajo la torre.
        let target = unit.target?.alive && unit.target.obj.position.distanceTo(at) < range ? unit.target : null;
        if (!target || !isHero(target)) {
          let best = Infinity;
          for (const u of enemiesOf(unit)) {
            if (u.kind === "monster") continue;
            const d = u.obj.position.distanceTo(at);
            if (d >= range) continue;
            // La tortuga o el Señor del Río enemigos van primero; luego minions y héroes
            let score = d + (u.kind === "summon" ? -50 : u.kind === "minion" ? 0 : 100);
            if (score < best) {
              best = score;
              target = u;
            }
          }
          for (const h of heroes) {
            if (h.team === team || !h.alive || h.obj.position.distanceTo(at) >= range) continue;
            const ally = heroes.find((a) => a.team === team && a.alive && a.lastHeroHit?.by === h && match.time - a.lastHeroHit.at < 1 && a.obj.position.distanceTo(at) < range + 2);
            if (ally) target = h;
          }
        }
        unit.target = target;
        zone.material.opacity = target ? 0.75 : 0.3;
        if (target && unit.atk <= 0) {
          unit.atk = 1.2;
          const ball = new THREE.Mesh(new THREE.SphereGeometry(0.35, 12, 10), new THREE.MeshBasicMaterial({ color: team === "blue" ? "#8fe3ff" : "#ff9a7a" }));
          ball.position.copy(at).setY(6);
          scene.add(ball);
          cueAt(at, "towerShot");
          projectiles.push({ mesh: ball, team, target, speed: 18, damage: isHero(target) ? 180 : 300, opts: {} });
        }
      };
      return unit;
    }
  }

  /* ---------- núcleos ---------- */
  const cores = {};
  function createCore(team) {
    {
      const thing = { object: new THREE.Group() };
      thing.object.position.set(0, 0, team === "blue" ? CORE_Z : -CORE_Z);
      scenery.group.add(thing.object);
      const color = team === "blue" ? "#3bd1ff" : "#ff5a3b";
      const group = new THREE.Group();
      const base = shadowed(new THREE.Mesh(new THREE.CylinderGeometry(3, 3.6, 1.2, 10), mat("#8d8f94", { roughness: 0.85, flatShading: true })));
      base.position.y = 0.6;
      const step = shadowed(new THREE.Mesh(new THREE.CylinderGeometry(2.2, 2.6, 0.8, 10), mat("#a7a9ae", { roughness: 0.85, flatShading: true })));
      step.position.y = 1.5;
      const crystalMat = mat(color, { emissive: new THREE.Color(color), emissiveIntensity: 0.8, roughness: 0.2, metalness: 0.1, flatShading: true });
      const crystal = shadowed(new THREE.Mesh(new THREE.OctahedronGeometry(1.6, 0), crystalMat));
      crystal.scale.set(1, 1.8, 1);
      crystal.position.y = 4.6;
      group.add(base, step, crystal);
      for (let i = 0; i < 5; i++) {
        const shard = shadowed(new THREE.Mesh(new THREE.OctahedronGeometry(0.5, 0), crystalMat));
        const a = (i / 5) * Math.PI * 2;
        shard.position.set(Math.cos(a) * 2.2, 2.4, Math.sin(a) * 2.2);
        shard.scale.set(1, 2, 1);
        group.add(shard);
      }
      thing.object.add(group);
      const unlight = lighting.addEmitter?.(crystal, { color, radius: 10 });
      const unit = addUnit({ kind: "core", team, obj: thing.object, radius: 3, maxHp: 6000, hp: 6000 });
      makeBar(unit, `${team} hero`, "");
      unit.lift = 7.5;
      unit.onZero = (killer) => {
        die(unit, killer);
        thing.object.visible = true;
        group.visible = false;
        ring(thing.object.position, 6, GOLD, 1.2);
        finish(team !== (player?.team ?? "blue"));
      };
      unit.update = (delta) => {
        crystal.rotation.y += delta * 0.8;
        crystal.position.y = 4.6 + Math.sin(performance.now() / 600) * 0.25;
      };
      unit.unlight = unlight;
      cores[team] = unit;
      return unit;
    }
  }

  /* ---------- mapa de la partida ---------- */
  function buildMap(mode) {
    teardownMap();
    scenery = { ...buildScenery(mode, { mat, BLUE, RED }), mode };
    // En la isla flotante no hay niebla: taparía los acantilados y el cielo de estrellas
    lighting.setEnvironment?.({ fog: mode !== "battle" });
    scene.add(scenery.group);
    for (const lane of scenery.lanes) {
      for (const { tier, at } of MODES[mode].towers) {
        createTower("blue", lane.id, tier, pointAt(lane, lane.length * at));
        createTower("red", lane.id, tier, pointAt(lane, lane.length * (1 - at)));
      }
    }
    createCore("blue");
    createCore("red");
    spawnJungle();
  }
  function teardownMap() {
    if (!scenery) return;
    for (const u of [...units]) {
      if (u.kind === "tower" || u.kind === "core" || u.kind === "monster") {
        u.unlight?.();
        u.look?.anim?.dispose();
        removeUnit(u);
      }
    }
    monsters.length = 0;
    clearSummons();
    scene.remove(scenery.group);
    scenery.group.traverse((o) => {
      o.geometry?.dispose?.();
    });
    scenery = null;
  }

  /* ---------- minions ---------- */
  const minions = [];
  function buildMinion(team, unit) {
    const g = new THREE.Group();
    const fallback = buildPawn(team === "blue" ? BLUE : RED, 1.2);
    fallback.scale.setScalar(0.8);
    g.add(fallback);
    const rot = { x: tuning.get("sword.rx"), y: tuning.get("sword.ry"), z: tuning.get("sword.rz") };
    unit.anim = animated(team === "blue" ? "models/minion-azul.glb" : "models/minion-rojo.glb", g, fallback, {
      idle: "Idle_02",
      onModel: (model) => arm(model, "spear", rot),
    });
    return g;
  }
  function spawnMinionUnit(team, lane, s, off) {
    const maxHp = tuning.get("minion.hp");
    const unit = { id: nextMinionId++, kind: "minion", team, radius: 0.4, maxHp, hp: maxHp, atk: 0, lane, off, gone: 0 };
    const obj = buildMinion(team, unit);
    unit.obj = obj;
    obj.position.copy(laneSpot(lane, s, off));
    const d = dirAt(lane, s);
    obj.rotation.y = team === "blue" ? Math.atan2(d.x, d.z) : Math.atan2(-d.x, -d.z);
    scene.add(obj);
    addUnit(unit);
    makeBar(unit, `${team} mini`, "");
    unit.lift = 1.8;
    minions.push(unit);
  }
  function spawnWave() {
    const n = tuning.get("wave.size");
    for (const lane of scenery.lanes) for (const team of ["blue", "red"]) {
      for (let i = 0; i < n; i++) {
        const off = (i - (n - 1) / 2) * 1.3;
        const s = team === "blue" ? 7 + i * 0.8 : lane.length - 7 - i * 0.8;
        spawnMinionUnit(team, lane, s, off);
      }
    }
  }
  function updateMinion(u, delta) {
    u.anim.update(delta);
    const pos = u.obj.position;
    if (!u.alive) {
      u.gone += delta;
      if (u.gone > 1.1) pos.y = -(u.gone - 1.1) * 1.5;
      return u.gone > 2.2;
    }
    u.atk -= delta;
    u.netAtk = Math.max(0, (u.netAtk || 0) - delta);
    if (u.stun > 0) {
      u.netMoving = false;
      u.anim.base("Idle_02");
      return false;
    }
    let target = null;
    let best = 6;
    for (const e of enemiesOf(u)) {
      // Los monstruos de la jungla (buffs y boss) son solo cosa de los héroes.
      if (isProtected(e) || e.kind === "monster") continue;
      const d = e.obj.position.distanceTo(pos) - e.radius;
      // Prefieren minions; luego héroes y estructuras.
      const score = d + (e.kind === "minion" ? 0 : 1.5);
      if (d < 6 && score < best) {
        best = score;
        target = e;
      }
    }
    const speed = 3 * (u.slow > 0 ? 0.5 : 1);
    let goal = null;
    if (target) {
      const to = target.obj.position.clone().sub(pos).setY(0);
      const d = to.length() - target.radius;
      if (d <= 1.1) {
        faceTo(u.obj, to, delta);
        if (u.atk <= 0) {
          u.atk = 1;
          u.netAtk = 0.6;
          u.anim.once("Left_Slash", 0.6);
          damage(target, tuning.get("minion.damage") * (target.kind === "minion" ? 1 : 0.8));
        }
      } else goal = steer(pos, to, target);
    } else {
      // Seguir su carril hacia la base enemiga
      const sNow = progressOf(u.lane, pos).s;
      const ahead = laneSpot(u.lane, sNow + (u.team === "blue" ? 4 : -4), u.off);
      goal = steer(pos, ahead.sub(pos).setY(0));
    }
    if (goal && goal.lengthSq() > 0.01) {
      pos.addScaledVector(goal.normalize(), speed * delta);
      faceTo(u.obj, goal, delta);
      u.netMoving = true;
      u.anim.base("Spear_Walk_inplace");
    } else {
      u.netMoving = false;
      u.anim.base("Idle_02");
    }
    return false;
  }
  let waveTimer = 4;
  tuning.action("wave.now", () => (waveTimer = 0));

  /* ---------- jungla: buffs rojo y azul y el boss del río ---------- */
  // Figuras provisionales hechas por código: gólems de roca con cristales del color de su buff.
  const BUFF_COLOR = { red: "#ff5a3b", blue: "#3bb8ff", boss: "#8a6bff", turtle: "#4fe0d0" };
  const BUFF_NAME = { red: "Furia", blue: "Sabiduría", boss: "Bendición del río" };
  function buildGolem(color, size) {
    const g = new THREE.Group();
    const stone = mat("#7d8590", { roughness: 0.85, flatShading: true });
    const glow = mat(color, { emissive: new THREE.Color(color), emissiveIntensity: 1.1, roughness: 0.25, flatShading: true });
    const body = shadowed(new THREE.Mesh(new THREE.DodecahedronGeometry(0.9, 0), stone));
    body.scale.set(1.1, 1.2, 0.9);
    body.position.y = 1.5;
    const head = shadowed(new THREE.Mesh(new THREE.DodecahedronGeometry(0.45, 0), stone));
    head.position.set(0, 2.55, 0.15);
    const eyes = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.09, 0.05), glow);
    eyes.position.set(0, 2.6, 0.55);
    const core = shadowed(new THREE.Mesh(new THREE.OctahedronGeometry(0.35, 0), glow));
    core.position.set(0, 1.6, 0.8);
    g.add(body, head, eyes, core);
    const arms = [];
    for (const s of [-1, 1]) {
      const arm = new THREE.Group();
      arm.position.set(s * 1.15, 2, 0);
      const fist = shadowed(new THREE.Mesh(new THREE.DodecahedronGeometry(0.45, 0), stone));
      fist.position.y = -0.9;
      const upper = shadowed(new THREE.Mesh(new THREE.DodecahedronGeometry(0.35, 0), stone));
      upper.position.y = -0.3;
      arm.add(upper, fist);
      g.add(arm);
      arms.push(arm);
    }
    for (const s of [-1, 1]) {
      const leg = shadowed(new THREE.Mesh(new THREE.DodecahedronGeometry(0.42, 0), stone));
      leg.position.set(s * 0.45, 0.4, 0);
      g.add(leg);
    }
    for (let i = 0; i < 4; i++) {
      const shard = shadowed(new THREE.Mesh(new THREE.OctahedronGeometry(0.22, 0), glow));
      shard.scale.set(0.7, 1.8, 0.7);
      shard.position.set((i - 1.5) * 0.35, 2.3 + (i % 2) * 0.15, -0.45);
      shard.rotation.x = -0.4;
      g.add(shard);
    }
    g.scale.setScalar(size);
    return { group: g, arms };
  }
  // Tortuga de cristal: caparazón con cristales turquesa; la cabeza hace de "brazo" al morder.
  function buildTurtle() {
    const g = new THREE.Group();
    const shellMat = mat("#2f8f86", { roughness: 0.5, flatShading: true });
    const skin = mat("#8fbf72", { roughness: 0.8, flatShading: true });
    const glowM = mat(BUFF_COLOR.turtle, { emissive: new THREE.Color(BUFF_COLOR.turtle), emissiveIntensity: 1.2, roughness: 0.25, flatShading: true });
    const shell = shadowed(new THREE.Mesh(new THREE.SphereGeometry(1.6, 10, 8, 0, Math.PI * 2, 0, Math.PI / 2), shellMat));
    shell.scale.set(1, 0.8, 1.15);
    shell.position.y = 0.75;
    const belly = shadowed(new THREE.Mesh(new THREE.CylinderGeometry(1.62, 1.45, 0.4, 10), skin));
    belly.scale.z = 1.15;
    belly.position.y = 0.6;
    g.add(shell, belly);
    for (const [x, z] of [[-1.15, 0.9], [1.15, 0.9], [-1.15, -0.9], [1.15, -0.9]]) {
      const leg = shadowed(new THREE.Mesh(new THREE.DodecahedronGeometry(0.45, 0), skin));
      leg.position.set(x, 0.35, z);
      g.add(leg);
    }
    const head = new THREE.Group();
    head.position.set(0, 0.9, 1.75);
    const skull = shadowed(new THREE.Mesh(new THREE.SphereGeometry(0.55, 12, 10), skin));
    skull.scale.set(1, 0.85, 1.2);
    skull.position.z = 0.3;
    const eyes = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.1, 0.06), glowM);
    eyes.position.set(0, 0.15, 0.85);
    head.add(skull, eyes);
    g.add(head);
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2;
      const r = i === 0 ? 0 : 0.85;
      const c = shadowed(new THREE.Mesh(new THREE.OctahedronGeometry(0.28, 0), glowM));
      c.scale.set(0.6, 2.1, 0.6);
      c.position.set(Math.cos(a) * r, i === 0 ? 2.15 : 1.75, Math.sin(a) * r * 1.1);
      c.rotation.set(Math.sin(a) * 0.35 * (r > 0), 0, -Math.cos(a) * 0.35 * (r > 0));
      g.add(c);
    }
    g.scale.setScalar(1.35);
    return { group: g, arms: [head] };
  }
  const monsters = [];
  // Modelos con esqueleto (public/models) y sus clips. La figura de código queda de respaldo mientras carga.
  const MONSTER_MODEL = {
    red: "models/buff-rojo.glb",
    blue: "models/buff-azul.glb",
    boss: "models/senor-del-rio.glb",
    turtle: "models/tortuga-de-cristal.glb",
  };
  const GOLEM_CLIPS = { idle: "Idle_02", walk: "Casual_Walk_inplace", hits: ["Punch_Forward_with_Both_Fists", "Right_Hand_Sword_Slash"], slam: "Charged_Ground_Slam", roar: "Skill_01", dead: "Dead" };
  const TURTLE_CLIPS = { idle: "turtle_idle", walk: "turtle_swim02", hits: [], roar: null, dead: null };
  function spawnMonster(spec) {
    const isBoss = spec.buff === "boss";
    const isTurtle = spec.buff === "turtle";
    const holder = new THREE.Group();
    holder.position.set(spec.x, 0, spec.z);
    // Mira hacia el centro del mapa
    holder.rotation.y = Math.atan2(-spec.x, -spec.z);
    const look = isTurtle ? buildTurtle() : buildGolem(BUFF_COLOR[spec.buff], isBoss ? 1.9 : 1);
    // body: lo que se ve (figura provisional o modelo); se mueve para la embestida y se oculta al morir
    const body = new THREE.Group();
    body.add(look.group);
    holder.add(body);
    look.body = body;
    look.clips = isTurtle ? TURTLE_CLIPS : GOLEM_CLIPS;
    look.anim = animated(MONSTER_MODEL[spec.buff], body, look.group, {
      idle: look.clips.idle,
      onModel: (model) => {
        look.model = model;
        // La tortuga muerde estirando el cuello: se guardan sus huesos para moverlos por código
        if (isTurtle) look.neck = ["neck_01", "neck1", "head"].map((n) => model.getObjectByName(n)).filter(Boolean);
      },
    });
    scenery.group.add(holder);
    const maxHp = isBoss ? tuning.get("boss.hp") : isTurtle ? tuning.get("turtle.hp") : 1800;
    const unit = addUnit({
      kind: "monster", team: "neutral", boss: isBoss, turtle: isTurtle, buff: spec.buff, home: new THREE.Vector3(spec.x, 0, spec.z), homeYaw: holder.rotation.y,
      obj: holder, look, radius: isBoss ? 2 : isTurtle ? 1.7 : 1, maxHp, hp: maxHp, atk: 0, aggro: null, swing: 0, regrow: 0,
      damage: isBoss ? 150 : isTurtle ? 90 : 45, reach: isBoss ? 3 : isTurtle ? 2.4 : 1.6,
    });
    makeBar(unit, "neutral hero", isBoss ? "Señor del Río" : isTurtle ? "Tortuga de cristal" : spec.buff === "red" ? "Buff rojo" : "Buff azul");
    unit.lift = isBoss ? 6.2 : isTurtle ? 4.2 : 3.4;
    unit.anim = look.anim;
    unit.onZero = (killer) => {
      die(unit, killer);
      unit.pending = null;
      // Animación de caída; luego desaparece
      if (look.model && look.clips.dead) {
        look.anim.once(look.clips.dead, 1.4, { lock: true });
        unit.hideIn = 2.4;
      } else if (look.model) unit.hideIn = 1;
      else body.visible = false;
      unit.regrow = isBoss ? tuning.get("boss.respawn") : isTurtle ? tuning.get("turtle.respawn") : tuning.get("buff.respawn");
      ring(holder.position, isBoss ? 6 : 3, BUFF_COLOR[spec.buff], 0.9);
      const hero = isHero(killer) ? killer : null;
      if (!hero) return;
      const isAlly = hero.team === player?.team;
      const tmName = hero.team === "blue" ? "azul" : "rojo";
      if (isTurtle) {
        // Oro para todo el equipo, sin buff
        for (const h of heroes) if (h.team === hero.team) giveGold(h, 150, h.obj.position);
        saySpoken(
          isAlly ? `¡${hero.def.name} (tu equipo) derrotó a la Tortuga de cristal! +150 oro` : `¡${hero.def.name} (equipo ${tmName}) derrotó a la Tortuga de cristal!`,
          3,
          isAlly ? "¡Tu equipo ha derrotado a la tortuga!" : `¡El equipo ${tmName} ha derrotado a la tortuga!`,
          isAlly ? "Your team has slain the turtle!" : "The enemy has slain the turtle!",
        );
        queueSummon("turtle", hero.team);
      } else if (isBoss) {
        for (const h of heroes) {
          if (h.team !== hero.team) continue;
          giveGold(h, 300, h.obj.position);
          if (h.alive) grantBuff(h, "boss", tuning.get("buff.duration"));
        }
        saySpoken(
          isAlly ? `¡${hero.def.name} (tu equipo) derrotó al Señor del Río!` : `¡${hero.def.name} (equipo ${tmName}) derrotó al Señor del Río!`,
          3,
          isAlly ? "¡Tu equipo ha derrotado al Señor del Río!" : `¡El equipo ${tmName} ha derrotado al Señor del Río!`,
          isAlly ? "Your team has slain the River Lord!" : "The enemy has slain the River Lord!",
        );
        queueSummon("boss", hero.team);
      } else {
        giveGold(hero, 100, holder.position);
        grantBuff(hero, spec.buff, tuning.get("buff.duration"));
      }
    };
    monsters.push(unit);
    if (isBoss || isTurtle) {
      // El boss y la tortuga aparecen más tarde en la partida
      unit.alive = false;
      unit.hp = 0;
      body.visible = false;
      unit.bar.style.display = "none";
      unit.regrow = Math.max(0, tuning.get(isBoss ? "boss.first" : "turtle.first") - (match?.time ?? 0));
    }
    return unit;
  }
  function spawnJungle() {
    monsters.length = 0;
    if (scenery.mode !== "battle") return;
    for (const c of CAMPS) spawnMonster(c);
    spawnMonster({ buff: "boss", ...BOSS_PIT });
    spawnMonster({ buff: "turtle", ...TURTLE_PIT });
  }
  function updateMonster(u, delta) {
    const pos = u.obj.position;
    const L = u.look;
    L.anim.update(delta);
    u.dt = delta;
    if (!u.alive) {
      if (u.hideIn > 0) {
        u.hideIn -= delta;
        // Sin clip de muerte (tortuga): se hunde y encoge
        if (!L.clips.dead) {
          const k = Math.max(0, u.hideIn);
          L.body.scale.setScalar(Math.max(0.01, k));
          L.body.position.y = -(1 - k) * 0.8;
        }
        if (u.hideIn <= 0) L.body.visible = false;
      }
      u.regrow -= delta;
      if (u.regrow <= 0) {
        revive(u, u.home);
        L.body.visible = true;
        L.body.scale.setScalar(1);
        L.body.position.set(0, 0, 0);
        u.hideIn = 0;
        if (L.clips.roar) L.anim.once(L.clips.roar, 1.3);
        u.aggro = null;
        ring(u.home, u.boss ? 6 : 3, BUFF_COLOR[u.buff], 0.9);
        if (u.boss || u.turtle) {
          saySpoken(
            u.boss ? "¡El Señor del Río ha aparecido!" : "¡La Tortuga de cristal ha aparecido!",
            3,
            u.boss ? "¡El Señor del Río ha aparecido!" : "¡La tortuga ha aparecido!",
            u.boss ? "The River Lord has spawned!" : "The turtle has spawned!",
          );
          sound.cue("wave");
        }
      }
      return;
    }
    u.atk -= delta;
    u.swing = Math.max(0, u.swing - delta);
    const swingLen = u.swingLen || 0.45;
    const k = u.swing > 0 ? Math.sin((1 - u.swing / swingLen) * Math.PI) : 0;
    if (!L.model) {
      // Figura provisional: brazos hacia delante al atacar; respiración en reposo
      for (const a of L.arms) a.rotation.x = -k * 1.6 + Math.sin(performance.now() / 500) * 0.06;
      L.group.position.y = Math.sin(performance.now() / 700) * 0.05;
    } else if (u.turtle) turtleMotion(u, L, k);
    resolveHit(u, pos);
    let moving = false;
    const leash = u.boss ? 11 : 8;
    const tg = u.aggro;
    if (tg && (!tg.alive || tg.obj.position.distanceTo(u.home) > leash + 2)) u.aggro = null;
    if (u.aggro && u.stun <= 0) {
      const to = flat(u.aggro.obj.position.clone().sub(pos));
      const d = to.length() - u.aggro.radius - u.radius;
      faceTo(u.obj, to, delta, 6);
      if (d > u.reach * 0.8 && !u.pending) {
        const before = pos.clone();
        pos.addScaledVector(to.normalize(), (u.boss ? 2.6 : 3.2) * (u.slow > 0 ? 0.55 : 1) * delta);
        if (pos.distanceTo(u.home) > leash) pos.sub(u.home).setLength(leash).add(u.home);
        moving = pos.distanceTo(before) > 0.5 * delta;
      } else if (u.atk <= 0) startSwing(u, u.aggro);
    } else {
      // Vuelve a su sitio y se cura del todo
      const back = flat(u.home.clone().sub(pos));
      if (u.turtle && L.model && back.length() < 4.5) {
        // La tortuga pasea despacio por su poza: camina a un punto cercano, se para y vuelve a elegir otro
        u.wanderWait = (u.wanderWait ?? 0) - delta;
        if (!u.wanderTo && u.wanderWait <= 0) {
          const a = Math.random() * Math.PI * 2;
          const r = 1 + Math.random() * 2.2;
          u.wanderTo = u.home.clone().add(new THREE.Vector3(Math.cos(a) * r, 0, Math.sin(a) * r));
        }
        if (u.wanderTo) {
          const go = flat(u.wanderTo.clone().sub(pos));
          if (go.length() < 0.25) {
            u.wanderTo = null;
            u.wanderWait = 1.5 + Math.random() * 2.5;
          } else {
            faceTo(u.obj, go, delta, 2.5);
            pos.addScaledVector(go.normalize(), 1.1 * delta);
            moving = true;
          }
        }
      } else if (back.length() > 0.2) {
        pos.addScaledVector(back.normalize(), 5 * delta);
        faceTo(u.obj, back, delta, 6);
        moving = true;
      } else faceTo(u.obj, new THREE.Vector3(Math.sin(u.homeYaw), 0, Math.cos(u.homeYaw)), delta, 3);
      u.hp = Math.min(u.maxHp, u.hp + u.maxHp * 0.2 * delta);
    }
    // Bucle de fondo: caminar al moverse, reposo si no; el clip de paso se acelera para que los pies no patinen
    L.anim.base(moving ? L.clips.walk : L.clips.idle);
    const walk = L.anim.actions[L.clips.walk];
    if (walk && L.anim.current === walk) walk.timeScale = u.turtle ? (u.aggro ? 1.4 : 0.7) : u.boss ? 1.3 : 1.7;
  }
  // Tortuga con modelo: el reposo de la biblioteca apenas se mueve (unos 4°), así que se le suma
  // respiración, balanceo y la cabeza mirando alrededor; k (0…1) es el mordisco.
  function turtleMotion(u, L, k) {
    const tt = performance.now() / 1000 + (u.phase ??= Math.random() * 10);
    const breathe = Math.sin(tt * 1.6);
    L.body.scale.set(1 + breathe * 0.015, 1 + breathe * 0.03, 1 + breathe * 0.015);
    L.body.rotation.z = Math.sin(tt * 0.8) * 0.035;
    // Mordisco: el cuerpo se lanza hacia delante y el cuello se estira y baja
    L.body.position.z = k * 0.9;
    L.body.rotation.x = k * 0.12 + Math.sin(tt * 1.6 + 1) * 0.015;
    const look = Math.sin(tt * 0.45) * 0.6 + Math.sin(tt * 1.3) * 0.12;
    const nod = Math.sin(tt * 2.1) * 0.12;
    for (const b of L.neck ?? []) {
      b.rotateY(look / L.neck.length);
      b.rotateX(k * 0.35 + nod / L.neck.length);
    }
  }
  // Empieza un golpe de monstruo (o de un aliado invocado): animación y momento del impacto.
  function startSwing(u, target) {
    const L = u.look;
    u.atk = u.boss ? 1.8 : 1.3;
    let dur = 0.45;
    let impact = 0.2;
    if (u.boss && L.model) {
      dur = 1.4;
      impact = 0.85;
      L.anim.once(L.clips.slam, dur);
    } else if (L.clips.hits.length && L.model) {
      u.hitIx = ((u.hitIx ?? -1) + 1) % L.clips.hits.length;
      dur = u.hitIx === 0 ? 1.1 : 0.9;
      impact = u.hitIx === 0 ? 0.5 : 0.4;
      L.anim.once(L.clips.hits[u.hitIx], dur);
    } else if (u.turtle) {
      dur = 0.6;
      impact = 0.3;
    }
    u.swing = u.swingLen = dur;
    u.pending = { t: impact, target };
  }
  // El golpe hace daño en el instante del impacto de la animación, no al empezarla.
  // Un monstruo neutral daña héroes; un aliado invocado daña a los enemigos de su equipo (torres incluidas).
  function resolveHit(u, pos) {
    if (!u.pending) return;
    u.pending.t -= u.dt ?? 1 / 60;
    if (u.pending.t > 0) return;
    const p = u.pending;
    u.pending = null;
    cueAt(pos, "slam", { gain: u.boss ? 1 : 0.6 });
    const hits = (e) => (u.kind === "summon" ? e.team !== u.team && e.team !== "neutral" && !isProtected(e) : isHero(e));
    if (u.boss) {
      // Golpe en el suelo: daña a todos los que estén alrededor
      const at = pos.clone().addScaledVector(new THREE.Vector3(Math.sin(u.obj.rotation.y), 0, Math.cos(u.obj.rotation.y)), 1.5);
      slamFx(at, BUFF_COLOR.boss, 4.5);
      for (const e of [...units]) if (e.alive && hits(e) && e.obj.position.distanceTo(pos) < 4.5 + e.radius) damage(e, u.damage, { from: u });
    } else if (p.target?.alive && flat(p.target.obj.position.clone().sub(pos)).length() < u.reach + p.target.radius + u.radius + 1) damage(p.target, u.damage, { from: u });
  }

  /* ---------- tortuga y Señor del Río aliados ---------- */
  // Al vencerlos, renacen a los pocos segundos en el nexo del equipo que los venció y empujan un
  // carril al azar: atacan torres y unidades enemigas, las torres enemigas les atacan y su aura cura
  // a los aliados cercanos. Su versión neutral vuelve a su poza con el tiempo de siempre.
  const SUMMON_DELAY = 5;
  const AURA_R = 7;
  const LANE_NAME = { top: "superior", mid: "central", bot: "inferior" };
  const summons = [];
  const summonQueue = [];
  function queueSummon(kind, team) {
    summonQueue.push({ kind, team, t: SUMMON_DELAY });
  }
  function spawnSummon(kind, team) {
    if (!scenery) return;
    const isBoss = kind === "boss";
    const core = [...units].find((u) => u.kind === "core" && u.team === team);
    const lane = scenery.lanes[Math.floor(Math.random() * scenery.lanes.length)];
    const start = (core ? core.obj.position.clone() : laneSpot(lane, team === "blue" ? 0 : lane.length)).setY(0);
    start.z += team === "blue" ? -5 : 5;
    const holder = new THREE.Group();
    holder.position.copy(start);
    holder.rotation.y = team === "blue" ? Math.PI : 0;
    const look = isBoss ? buildGolem(BUFF_COLOR.boss, 1.9) : buildTurtle();
    const body = new THREE.Group();
    body.add(look.group);
    holder.add(body);
    look.body = body;
    look.clips = isBoss ? GOLEM_CLIPS : TURTLE_CLIPS;
    look.anim = animated(MONSTER_MODEL[kind], body, look.group, {
      idle: look.clips.idle,
      onModel: (model) => {
        look.model = model;
        if (!isBoss) look.neck = ["neck_01", "neck1", "head"].map((n) => model.getObjectByName(n)).filter(Boolean);
      },
    });
    // Aura de curación: anillo brillante y disco suave en el suelo
    const auraMat = new THREE.MeshBasicMaterial({ color: "#6dff9e", transparent: true, opacity: 0.6, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending });
    const aura = new THREE.Mesh(new THREE.RingGeometry(AURA_R * 0.93, AURA_R, 72), auraMat);
    aura.rotation.x = -Math.PI / 2;
    aura.position.y = 0.09;
    const disc = new THREE.Mesh(new THREE.CircleGeometry(AURA_R, 72), new THREE.MeshBasicMaterial({ color: "#3dd47a", transparent: true, opacity: 0.12, depthWrite: false, blending: THREE.AdditiveBlending }));
    disc.rotation.x = -Math.PI / 2;
    disc.position.y = 0.07;
    holder.add(aura, disc);
    scenery.group.add(holder);
    const maxHp = tuning.get(isBoss ? "boss.hp" : "turtle.hp");
    const unit = addUnit({
      kind: "summon", team, boss: isBoss, turtle: !isBoss, buff: kind, obj: holder, look, lane, aura, disc,
      radius: isBoss ? 2 : 1.7, maxHp, hp: maxHp, atk: 1, swing: 0, pending: null, gone: 0,
      damage: isBoss ? 260 : 180, reach: isBoss ? 3 : 2.4, healFx: 0,
    });
    unit.anim = look.anim;
    unit.lift = isBoss ? 6.2 : 4.2;
    const name = isBoss ? "Señor del Río" : "Tortuga de cristal";
    makeBar(unit, `${team} hero`, `${name} aliado`);
    unit.bar.querySelector("b").textContent = `${name} (${team === "blue" ? "azul" : "rojo"})`;
    unit.onZero = (killer) => {
      die(unit, killer);
      unit.pending = null;
      aura.visible = disc.visible = false;
      if (look.model && look.clips.dead) look.anim.once(look.clips.dead, 1.4, { lock: true });
      say(team === "blue" ? `Ha caído tu ${name.toLowerCase()} aliado` : `¡Habéis derrotado al ${name} del equipo rojo!`, 2.5);
    };
    summons.push(unit);
    ring(start, 5, BUFF_COLOR[kind], 0.9);
    ring(start, AURA_R, "#6dff9e", 0.9);
    flare(start.clone().setY(2), BUFF_COLOR[kind], 9, 0.6, 1);
    if (look.clips.roar) look.anim.once(look.clips.roar, 1.3);
    say(
      team === "blue"
        ? `¡${isBoss ? "El Señor del Río" : "La Tortuga de cristal"} lucha con tu equipo! Avanza por el carril ${LANE_NAME[lane.id] ?? lane.id}`
        : `¡${isBoss ? "El Señor del Río" : "La Tortuga de cristal"} empuja con el equipo rojo por el carril ${LANE_NAME[lane.id] ?? lane.id}!`,
      3.5,
    );
    sound.cue("wave");
  }
  // Devuelve true cuando ya se puede quitar de la escena.
  function updateSummon(u, delta) {
    const pos = u.obj.position;
    const L = u.look;
    L.anim.update(delta);
    u.dt = delta;
    if (!u.alive) {
      u.gone += delta;
      if (!L.clips.dead || !L.model) {
        const k = Math.max(0, 1 - u.gone);
        L.body.scale.setScalar(Math.max(0.01, k));
        L.body.position.y = -(1 - k) * 0.8;
      } else if (u.gone > 1.8) L.body.position.y = -(u.gone - 1.8) * 2;
      return u.gone > 2.6;
    }
    u.atk -= delta;
    u.swing = Math.max(0, u.swing - delta);
    const k = u.swing > 0 ? Math.sin((1 - u.swing / (u.swingLen || 0.45)) * Math.PI) : 0;
    if (!L.model) {
      for (const a of L.arms) a.rotation.x = -k * 1.6 + Math.sin(performance.now() / 500) * 0.06;
    } else if (u.turtle) turtleMotion(u, L, k);
    resolveHit(u, pos);

    // Aura: late y cura a héroes y minions aliados dentro de ella
    const tt = performance.now() / 1000;
    u.aura.material.opacity = 0.45 + 0.25 * Math.sin(tt * 4);
    u.aura.rotation.z += delta * 0.6;
    u.healFx -= delta;
    const sparkle = u.healFx <= 0;
    if (sparkle) u.healFx = 0.7;
    for (const a of units) {
      if (!a.alive || a.team !== u.team || a === u || (a.kind !== "hero" && a.kind !== "minion")) continue;
      if (flat(a.obj.position.clone().sub(pos)).length() > AURA_R) continue;
      if (a.hp >= a.maxHp) continue;
      a.hp = Math.min(a.maxHp, a.hp + a.maxHp * (isHero(a) ? 0.035 : 0.05) * delta);
      if (sparkle && isHero(a) && nearPlayer(a.obj.position)) {
        flare(a.obj.position.clone().setY(1.4), "#6dff9e", 2.2, 0.45);
        sparksAt(a.obj.position.clone().setY(0.4), "#9dffbf", 5, 2.5, { up: 2.2, gravity: -2, life: 0.8 });
      }
    }

    // Objetivo: estructuras enemigas cercanas primero; si no, lo que le corte el paso
    if (u.target && (!u.target.alive || isProtected(u.target) || u.target.obj.position.distanceTo(pos) > 10)) u.target = null;
    if (!u.target || (u.target.kind !== "tower" && u.target.kind !== "core")) {
      let best = null;
      let bestD = Infinity;
      for (const e of units) {
        if (!e.alive || e.team === u.team || e.team === "neutral" || isProtected(e)) continue;
        const d = e.obj.position.distanceTo(pos) - e.radius;
        const structure = e.kind === "tower" || e.kind === "core";
        if (d > (structure ? 9 : 3.5)) continue;
        const score = d - (structure ? 20 : 0);
        if (score < bestD) {
          bestD = score;
          best = e;
        }
      }
      if (best) u.target = best;
    }
    let moving = false;
    let dir = null;
    if (u.stun <= 0) {
      if (u.target) {
        const to = flat(u.target.obj.position.clone().sub(pos));
        const d = to.length() - u.target.radius - u.radius;
        if (d > u.reach * 0.8 && !u.pending) dir = to;
        else {
          faceTo(u.obj, to, delta, 5);
          if (u.atk <= 0) startSwing(u, u.target);
        }
      } else if (!u.pending) {
        // Sigue su carril hacia la base enemiga
        const sNow = progressOf(u.lane, pos).s;
        dir = flat(laneSpot(u.lane, sNow + (u.team === "blue" ? 4 : -4), 0).sub(pos));
      }
    }
    if (dir && dir.lengthSq() > 0.01) {
      dir = steer(pos, dir.normalize(), u.target);
      pos.addScaledVector(dir.normalize(), (u.boss ? 2.4 : 2.2) * (u.slow > 0 ? 0.55 : 1) * delta);
      faceTo(u.obj, dir, delta, 4);
      moving = true;
    }
    keepInside(pos);
    L.anim.base(moving ? L.clips.walk : L.clips.idle);
    const walk = L.anim.actions[L.clips.walk];
    if (walk && L.anim.current === walk) walk.timeScale = u.turtle ? 1.1 : 1.2;
    return false;
  }
  function updateSummons(delta) {
    for (let i = summonQueue.length - 1; i >= 0; i--) {
      summonQueue[i].t -= delta;
      if (summonQueue[i].t <= 0) {
        const q = summonQueue.splice(i, 1)[0];
        spawnSummon(q.kind, q.team);
      }
    }
    for (let i = summons.length - 1; i >= 0; i--) {
      const s = summons[i];
      if (updateSummon(s, delta)) {
        s.look.anim.dispose();
        removeUnit(s);
        s.obj.removeFromParent();
        summons.splice(i, 1);
      }
    }
  }
  function clearSummons() {
    for (const s of summons) {
      s.look.anim.dispose();
      removeUnit(s);
      s.obj.removeFromParent();
    }
    summons.length = 0;
    summonQueue.length = 0;
  }

  /* ---------- buffs en los héroes ---------- */
  const hasBuff = (h, b) => (h.buffs?.[b] ?? 0) > 0;
  function grantBuff(h, b, seconds) {
    h.buffs[b] = Math.max(h.buffs[b] ?? 0, seconds);
    ring(h.obj.position, 1.8, BUFF_COLOR[b], 0.6);
    if (h === player) {
      say(`¡Buff: ${BUFF_NAME[b]}! (${Math.round(seconds)} s)`, 2.5);
      sound.cue("buy");
    }
  }
  function auraOf(h) {
    if (!h.aura) {
      h.aura = new THREE.Mesh(new THREE.RingGeometry(0.8, 1.05, 32), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.8, side: THREE.DoubleSide, depthWrite: false }));
      h.aura.rotation.x = -Math.PI / 2;
      h.aura.position.y = 0.07;
      h.obj.add(h.aura);
    }
    return h.aura;
  }
  function updateBuffs(h, delta) {
    let shown = null;
    for (const b of ["boss", "red", "blue"]) {
      if (!hasBuff(h, b)) continue;
      h.buffs[b] -= delta;
      if (h.buffs[b] > 0 && !shown) shown = b;
    }
    const aura = auraOf(h);
    aura.visible = !!shown && h.alive;
    if (shown) {
      aura.material.color.set(BUFF_COLOR[shown]);
      aura.rotation.z += delta * 2;
    }
  }
  // Al morir con buffs, el rojo y el azul pasan al héroe que te ha matado.
  function dropBuffs(dead, killer) {
    for (const b of ["red", "blue"]) {
      if (hasBuff(dead, b) && isHero(killer) && killer.alive) grantBuff(killer, b, dead.buffs[b]);
    }
    dead.buffs = {};
  }

  /* ---------- proyectiles y zonas ---------- */
  const projectiles = [];
  const zones = [];
  function shoot(from, { target, dir, speed, damage: dmg, color, width = 0.6, range = 10, pierce = false, arrow = false, opts = {} }) {
    const mesh = arrow
      ? new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.9, 5), new THREE.MeshBasicMaterial({ color }))
      : new THREE.Mesh(new THREE.SphereGeometry(target ? 0.25 : 0.4, 12, 10), new THREE.MeshBasicMaterial({ color }));
    if (arrow) mesh.geometry.rotateX(Math.PI / 2);
    mesh.position.copy(from.obj.position).setY(1.3);
    scene.add(mesh);
    projectiles.push({ mesh, from, team: from.team, target, dir, speed, damage: dmg, width, left: range, pierce, hit: new Set(), opts });
  }
  function updateProjectiles(delta) {
    for (let i = projectiles.length - 1; i >= 0; i--) {
      const p = projectiles[i];
      let done = false;
      if (p.target) {
        const goal = p.target.obj.position.clone().setY(1.2);
        const to = goal.sub(p.mesh.position);
        const step = p.speed * delta;
        if (!p.target.alive) done = true;
        else if (to.length() <= step) {
          damage(p.target, p.damage, { ...p.opts, from: p.from });
          done = true;
        } else {
          p.mesh.position.addScaledVector(to.normalize(), step);
          p.mesh.lookAt(p.target.obj.position.clone().setY(1.2));
        }
      } else {
        const step = p.speed * delta;
        p.mesh.position.addScaledVector(p.dir, step);
        p.mesh.lookAt(p.mesh.position.clone().add(p.dir));
        p.left -= step;
        for (const u of units) {
          if (!u.alive || u.team === p.team || p.hit.has(u) || isProtected(u)) continue;
          if (flat(u.obj.position.clone().sub(p.mesh.position)).length() < u.radius + p.width) {
            p.hit.add(u);
            damage(u, p.damage, { ...p.opts, from: p.from });
            if (!p.pierce) {
              done = true;
              break;
            }
          }
        }
        if (p.left <= 0) done = true;
      }
      if (done) {
        scene.remove(p.mesh);
        p.mesh.geometry.dispose();
        p.mesh.material.dispose();
        projectiles.splice(i, 1);
      }
    }
    for (let i = zones.length - 1; i >= 0; i--) {
      const z = zones[i];
      z.t += delta;
      z.mesh.material.opacity = 0.35 + 0.4 * Math.abs(Math.sin(z.t * 12));
      if (z.t >= z.delay) {
        ring(z.at, z.s.radius, z.s.color ?? GOLD, 0.6);
        ring(z.at, z.s.radius * 0.6, "#fff2b0", 0.4);
        if (z.sheet) {
          const size = z.s.radius * 2.6;
          sheetFx(z.sheet, z.at.clone().setY(size * 0.32), size, { dur: 0.65 });
        }
        cueAt(z.at, "slam");
        for (const u of enemiesOf(z.from)) {
          if (u.obj.position.distanceTo(z.at) < z.s.radius + u.radius) damage(u, z.damage, { from: z.from, big: true, stun: z.s.stun, slow: z.s.slow });
        }
        scene.remove(z.mesh);
        zones.splice(i, 1);
      }
    }
  }

  /* ---------- ataques y habilidades de los héroes ---------- */
  function basicAttack(h, target) {
    h.cd.attack = intervalOf(h);
    const dur = Math.min(0.6, h.cd.attack * 0.9);
    h.anim.once(h.def.anims.attack, dur);
    if (net && isHost) net.sendFx({ k: "atk", hi: heroes.indexOf(h), dur, tx: target?.obj.position.x, tz: target?.obj.position.z });
    if (target) faceTo(h.obj, flat(target.obj.position.clone().sub(h.obj.position)));
    if (h.def.ranged) {
      cueAt(h.obj.position, h.def.ranged.arrow ? "arrow" : "bolt", { gain: 0.6 });
      if (target) shoot(h, { target, speed: h.def.ranged.speed, damage: dmgOf(h), color: h.def.ranged.color, arrow: h.def.ranged.arrow, opts: { fx: "basico", ...(hasBuff(h, "red") ? { slow: 1 } : {}) } });
    } else {
      cueAt(h.obj.position, "swing");
      if (target) {
        cueAt(h.obj.position, "hit");
        damage(target, dmgOf(h), { from: h, slow: hasBuff(h, "red") ? 1 : 0, fx: "basico" });
      }
    }
  }
  // Hacia dónde y a quién apunta una habilidad: el héroe enemigo más cercano a su alcance, si no
  // cualquier enemigo, si no hacia delante.
  function aimFor(h, range, prefer) {
    const target = prefer?.alive && prefer.obj.position.distanceTo(h.obj.position) <= range + prefer.radius ? prefer : nearestEnemy(h, range, { heroFirst: true });
    if (target) return { dir: flat(target.obj.position.clone().sub(h.obj.position)).normalize(), target };
    return { dir: facing(h.obj), target: null };
  }
  function cast(h, i, prefer) {
    const s = h.def.skills[i];
    const key = `s${i + 1}`;
    const sLvl = h.skillLvls?.[i] ?? 0;
    if (sLvl <= 0) {
      if (h === player) {
        popNumber(h.obj.position.clone().setY(2.5), "Sube el poder (+)", "info");
        sound.cue("denied");
      }
      return false;
    }
    if (h.cd[key] > 0 || h.act || h.stun > 0 || !h.alive) return false;
    const cost = manaCost(h, i);
    if (h.mana < cost && !(h === player && tuning.held("nocd"))) {
      if (h === player) {
        popNumber(h.obj.position.clone().setY(2.5), "Sin maná", "info");
        sound.cue("denied");
      }
      return false;
    }
    const pos = h.obj.position;
    const { dir, target } = aimFor(h, s.range, prefer);
    if (s.type === "pounce" && !target) return false;
    if (s.type === "execute" && !target) return false;
    if (h.recall) cancelRecall(h);
    h.mana -= cost;
    faceTo(h.obj, dir);
    // Las habilidades pegan un 5% más por nivel de héroe y un 22% más por nivel de poder
    const sMult = 1 + 0.22 * (sLvl - 1);
    const extra = bonus(h, "damage") + (s.damage ?? 0) * (0.05 * lvlK(h) + 0.22 * (sLvl - 1));
    const skDur = s.type === "leap" ? 0.7 : 0.6;
    h.anim.once(h.def.anims[key], skDur);
    if (net && isHost) net.sendFx({ k: "sk", hi: heroes.indexOf(h), key, dur: skDur, snd: s.sound ?? "spin", x: pos.x, z: pos.z, r: s.radius || 2.2, c: s.color || "#7fd0ff" });
    cueAt(pos, s.sound ?? "spin");
    // Su frase: la del jugador siempre; la de los demás, solo si están cerca y más baja.
    const near = !player || pos.distanceTo(player.obj.position) < 14;
    if (h === player || near) sound.voice(h.def.name.toLowerCase(), ["q", "e", "r"][i], { mine: h === player, gain: h === player ? 1 : 0.55 });
    h.cd[key] = cdOf(h, s, i);
    const letter = ["q", "e", "r"][i];
    const sheet = fxKey(h, letter);
    switch (s.type) {
      case "dash":
        h.act = { type: "dash", dir, left: s.distance, hit: new Set(), s, damage: s.damage + extra, fx: letter };
        sheetFx(sheet, pos.clone().setY(1.2).addScaledVector(dir, 1.5), 3.6, { dur: 0.35, angle: screenAngle(dir) });
        break;
      case "tumble": {
        const back = dir.clone().negate();
        h.act = { type: "dash", dir: back, left: s.distance, hit: new Set(), s, damage: 0 };
        h.haste = s.haste;
        ring(pos, 1.4, "#ffd27a", 0.4);
        sheetFx(sheet, pos.clone().setY(1), 3.8, { dur: 0.45 });
        break;
      }
      case "spin":
        ring(pos, s.radius, s.color ?? "#7fd0ff");
        sheetFx(sheet, pos.clone().setY(0.15), s.radius * 2.6, { dur: 0.5, ground: true, angle: Math.random() * Math.PI * 2 });
        for (const u of enemiesOf(h)) if (u.obj.position.distanceTo(pos) < s.radius + u.radius) damage(u, s.damage + extra, { slow: s.slow, from: h });
        break;
      case "shield":
        h.shield = s.amount * sMult + bonus(h, "hp") * 0.3;
        h.shieldTime = s.duration;
        ring(pos, s.radius, "#6fdc8c", 0.6);
        ring(pos, 1.2, "#ffffff", 0.4);
        sheetFx(sheet, pos.clone().setY(1.6), 5.2, { dur: 0.7 });
        for (const u of enemiesOf(h)) if (u.obj.position.distanceTo(pos) < s.radius + u.radius) damage(u, s.damage + extra, { slow: s.slow, from: h });
        break;
      case "leap":
      case "pounce": {
        const from = pos.clone();
        const reach = target ? Math.max(0, Math.min(s.range, target.obj.position.distanceTo(from) - (s.type === "pounce" ? 0.9 : 0.6))) : 5;
        const to = keepInside(from.clone().addScaledVector(dir, reach));
        h.act = { type: "leap", from, to, t: 0, dur: s.type === "pounce" ? 0.35 : 0.55, s, target, damage: s.damage + extra * (s.type === "leap" ? 2 : 1), fx: letter, sheet };
        break;
      }
      case "bolt":
        shoot(h, { dir, speed: s.speed, damage: s.damage + extra, color: s.color, width: s.width, range: s.range, pierce: s.pierce, arrow: s.arrow, opts: { big: true, fx: letter } });
        break;
      case "meteor": {
        const at = target ? target.obj.position.clone() : pos.clone().addScaledVector(dir, Math.min(s.range, 6));
        at.y = 0;
        const mesh = new THREE.Mesh(new THREE.CircleGeometry(s.radius, 40), new THREE.MeshBasicMaterial({ color: s.color ?? GOLD, transparent: true, opacity: 0.4, depthWrite: false }));
        mesh.rotation.x = -Math.PI / 2;
        mesh.position.set(at.x, 0.07, at.z);
        scene.add(mesh);
        zones.push({ at, s, t: 0, delay: s.delay, mesh, from: h, damage: s.damage + extra * 2, sheet });
        break;
      }
      case "execute": {
        const low = target.hp / target.maxHp < 0.4;
        ring(target.obj.position, 1.6, low ? "#ff4a6a" : "#3fd0c9", 0.5);
        damage(target, (s.damage + extra * 2) * (low ? 2 : 1), { from: h, big: true, fx: letter });
        break;
      }
    }
    return true;
  }
  // Ejecuta la acción en curso (embestida o salto). Devuelve true si el héroe está ocupado.
  function runAction(h, delta) {
    const a = h.act;
    if (!a) return false;
    const pos = h.obj.position;
    if (a.type === "dash") {
      const step = Math.min(a.left, 22 * delta);
      pos.addScaledVector(a.dir, step);
      a.left -= step;
      if (a.damage) {
        for (const u of enemiesOf(h)) {
          if (!a.hit.has(u) && u.obj.position.distanceTo(pos) < 1.4 + u.radius) {
            a.hit.add(u);
            damage(u, a.damage, { from: h, stun: a.s.stun, fx: a.fx });
          }
        }
      }
      if (a.left <= 0) h.act = null;
    } else if (a.type === "leap") {
      a.t += delta;
      const k = Math.min(1, a.t / a.dur);
      pos.lerpVectors(a.from, a.to, k);
      pos.y = Math.sin(k * Math.PI) * (a.s.type === "pounce" ? 1.6 : 3);
      if (k >= 1) {
        pos.y = 0;
        h.act = null;
        if (a.s.type === "pounce") {
          ring(pos, 1.6, "#3fd0c9", 0.5);
          if (a.target?.alive) damage(a.target, a.damage, { from: h, big: true, fx: a.fx });
        } else {
          // Aterrizaje: impacto grande apoyado en el suelo
          const size = a.s.radius * 2.4;
          sheetFx(a.sheet, pos.clone().setY(size * 0.32), size, { dur: 0.6 });
          ring(pos, a.s.radius, GOLD, 0.6);
          ring(pos, a.s.radius * 0.6, "#fff2b0", 0.4);
          cueAt(pos, "slam");
          for (const u of enemiesOf(h)) if (u.obj.position.distanceTo(pos) < a.s.radius + u.radius) damage(u, a.damage, { stun: a.s.stun, big: true, from: h });
        }
      }
    }
    keepInside(pos);
    return true;
  }
  const revitalizeZones = [];
  function castBattleSpell(h) {
    if (!h || !h.alive || h.spellCd > 0) return false;
    if (h === player && !isHost && net) {
      net.sendInput({ battleSpell: true });
      sound.cue("click");
      return true;
    }
    const sp = spellById(h.spell);
    if (h.stun > 0 && sp.id !== "purify") return false;
    const pos = h.obj.position;
    let used = true;
    if (sp.id === "execute") {
      const target = enemiesOf(h).filter((e) => isHero(e) && e.obj.position.distanceTo(pos) <= 5.8).sort((a, b) => a.hp - b.hp)[0];
      if (!target) return false;
      const dmg = 220 + 28 * h.level + 0.18 * (target.maxHp - target.hp);
      damage(target, dmg, { from: h, trueDamage: true, big: true });
      ring(target.obj.position, 1.8, "#ff4d4d", 0.5);
    } else if (sp.id === "retribution") {
      const target = [...monsters, ...minions].filter((u) => u.alive && u.team !== h.team && u.obj.position.distanceTo(pos) <= 6.8).sort((a, b) => a.obj.position.distanceTo(pos) - b.obj.position.distanceTo(pos))[0];
      if (!target) return false;
      damage(target, 550 + 45 * h.level, { from: h, trueDamage: true, big: true });
      if (target.kind === "monster") h.hp = Math.min(h.maxHp, h.hp + h.maxHp * 0.12);
      ring(target.obj.position, 2.0, "#4de8ff", 0.5);
    } else if (sp.id === "inspire") {
      h.inspire = 5;
      ring(pos, 2.0, "#ff8b3d", 0.6);
    } else if (sp.id === "sprint") {
      h.haste = Math.max(h.haste, 6);
      h.slow = 0;
      h.sprintImmune = 6;
      ring(pos, 1.8, "#5aa8ff", 0.6);
    } else if (sp.id === "revitalize") {
      revitalizeZones.push({ pos: pos.clone(), team: h.team, left: 4, tick: 0, rate: 75 + 10 * h.level });
      ring(pos, 4.2, "#7dff8a", 0.8);
    } else if (sp.id === "aegis") {
      h.shield = Math.max(h.shield || 0, 380 + 45 * h.level);
      h.shieldTime = Math.max(h.shieldTime || 0, 5);
      ring(pos, 2.1, "#6ad7ff", 0.6);
    } else if (sp.id === "petrify") {
      ring(pos, 4.5, "#d8c78a", 0.6);
      shake(0.3);
      for (const e of enemiesOf(h)) {
        if (e.kind !== "tower" && e.kind !== "core" && e.obj.position.distanceTo(pos) <= 4.5 + e.radius) {
          e.stun = Math.max(e.stun || 0, 1.2);
          damage(e, 160 + 20 * h.level, { from: h });
        }
      }
    } else if (sp.id === "purify") {
      h.stun = 0;
      h.slow = 0;
      h.purifyImmune = 1.5;
      h.haste = Math.max(h.haste, 1.5);
      ring(pos, 2.0, "#fff4b0", 0.6);
    } else if (sp.id === "flameshot") {
      const target = enemiesOf(h).filter((e) => isHero(e) && e.obj.position.distanceTo(pos) <= 16).sort((a, b) => a.obj.position.distanceTo(pos) - b.obj.position.distanceTo(pos))[0];
      const dir = target ? flat(target.obj.position.clone().sub(pos)).normalize() : facing(h.obj).normalize();
      faceTo(h.obj, dir);
      for (const e of enemiesOf(h)) {
        if (e.kind !== "tower" && e.kind !== "core" && e.obj.position.distanceTo(pos) <= 3.2) {
          const push = flat(e.obj.position.clone().sub(pos));
          if (push.lengthSq() > 1e-4) e.obj.position.addScaledVector(push.normalize(), 2.2);
        }
      }
      if (target) {
        const dist = target.obj.position.distanceTo(pos);
        const dmg = (180 + 22 * h.level) * (1 + Math.min(1, dist / 14));
        damage(target, dmg, { from: h, big: dist > 8 });
        ring(target.obj.position, 2.0, "#ff6b3d", 0.5);
      } else {
        ring(pos.clone().addScaledVector(dir, 4), 1.8, "#ff6b3d", 0.5);
      }
    } else if (sp.id === "flicker") {
      const dir = facing(h.obj).normalize();
      ring(pos, 1.5, "#c58bff", 0.45);
      pos.addScaledVector(dir, 6.5);
      keepInside(pos);
      ring(pos, 1.6, "#c58bff", 0.5);
    } else if (sp.id === "arrival") {
      const allies = [...units].filter((u) => u.alive && u.team === h.team && (u.kind === "tower" || u.kind === "minion"));
      const lane = laneById(h.lane);
      const f = fwdOf(h.team);
      const dest = allies.sort((a, b) => (progressOf(lane, b.obj.position).s - progressOf(lane, a.obj.position).s) * f)[0];
      if (!dest) return false;
      ring(pos, 1.8, "#4de8ff", 0.5);
      pos.copy(dest.obj.position).add(new THREE.Vector3(0, 0, -f * 2));
      keepInside(pos);
      h.haste = Math.max(h.haste, 1.8);
      ring(pos, 2.2, "#4de8ff", 0.6);
    } else if (sp.id === "vengeance") {
      h.vengeance = 4;
      ring(pos, 2.1, "#ff4d6a", 0.6);
    } else used = false;
    if (used) {
      h.spellCd = sp.cd;
      if (h === player) sound.cue("click");
    }
    return used;
  }
  // Camina hacia el objetivo y le ataca cuando llega a su alcance.
  function engage(h, target, delta) {
    const to = flat(target.obj.position.clone().sub(h.obj.position));
    const d = to.length() - target.radius;
    if (d > h.def.range) {
      const dir = steer(h.obj.position, to, target);
      h.obj.position.addScaledVector(dir, speedOf(h) * delta);
      faceTo(h.obj, dir, delta);
      return true;
    }
    faceTo(h.obj, to, delta);
    if (h.cd.attack <= 0) basicAttack(h, target);
    return false;
  }

  /* ---------- héroe del jugador ---------- */
  function updatePlayer(h, delta) {
    const busy = runAction(h, delta);
    if (busy || h.stun > 0) return false;
    if (input.pressed("recall")) {
      clearMoveOrder();
      startRecall(h);
    }
    if (h.recall) return false;
    if (input.pressed("follow")) toggleNearestAllyCamera();
    if (input.pressed("skill1")) cast(h, 0);
    else if (input.pressed("skill2")) cast(h, 1);
    else if (input.pressed("skill3")) cast(h, 2);
    if (h.act) return false;
    const stick = input.vector();
    const move = SCREEN_RIGHT.clone().multiplyScalar(stick.x).addScaledVector(SCREEN_UP, stick.y);
    let moving = false;
    if (move.lengthSq() > 0.0001) {
      clearMoveOrder();
      if (camFollow) clearCameraOverride();
      // El stick inclinado a medias camina más despacio.
      h.obj.position.addScaledVector(move.clone().normalize(), speedOf(h) * Math.min(1, move.length()) * delta);
      faceTo(h.obj, move, delta);
      moving = true;
      if (input.pressed("attack") && h.cd.attack <= 0) {
        const target = nearestEnemy(h, h.def.range, { heroFirst: true });
        if (target) basicAttack(h, target);
      }
    } else if (input.down("attack")) {
      moveTarget = null;
      moveMarker.visible = false;
      const target = nearestEnemy(h, Math.max(8, h.def.range + 1), { heroFirst: true });
      if (target) moving = engage(h, target, delta);
      else if (h.cd.attack <= 0) basicAttack(h, null);
    } else if (moveTarget) {
      const to = flat(moveTarget.clone().sub(h.obj.position));
      const dist = to.length();
      if (dist > 0.35) {
        const dir = steer(h.obj.position, to);
        h.obj.position.addScaledVector(dir, Math.min(dist, speedOf(h) * delta));
        faceTo(h.obj, dir, delta, 8);
        moving = true;
      } else {
        moveTarget = null;
        moveMarker.visible = false;
      }
    }
    return moving;
  }

  /* ---------- IA de aliados y rivales ---------- */
  function towerThreat(team, pos) {
    // Una torre enemiga es peligrosa si no hay minions aliados bajo ella que la entretengan.
    for (const u of units) {
      if (u.kind !== "tower" || !u.alive || u.team === team) continue;
      if (u.obj.position.distanceTo(pos) > u.range + 0.8) continue;
      const cover = minions.some((m) => m.alive && m.team === team && m.obj.position.distanceTo(u.obj.position) < u.range);
      if (!cover || u.target?.kind === "hero") return u;
    }
    return null;
  }
  // Cada carril va de la base azul (s = 0) a la roja (s = largo); fwd es hacia dónde avanza el equipo.
  const fwdOf = (team) => (team === "blue" ? 1 : -1);
  // Hasta dónde ha llegado la oleada más adelantada del equipo en un carril (distancia s), o null.
  function frontline(team, lane) {
    let best = null;
    const f = fwdOf(team);
    for (const m of minions) {
      if (!m.alive || m.team !== team || m.lane !== lane) continue;
      const s = progressOf(lane, m.obj.position).s;
      if (best == null || s * f > best * f) best = s;
    }
    return best;
  }
  // Camina hacia un punto del carril del bot; si se ha alejado del camino, vuelve primero a él.
  function walkLane(h, s, delta, pace) {
    const lane = laneById(h.ai?.roamLane || h.lane);
    const pos = h.obj.position;
    const behindCore = (h.team === "blue" && pos.z > CORE_Z - 1.5 && s > 6) || (h.team === "red" && pos.z < -CORE_Z + 1.5 && s < lane.length - 6);
    const here = progressOf(lane, pos);
    let want;
    if (behindCore) {
      // Si está detrás de su propio nexo, rodearlo por un costado antes de entrar al carril.
      want = new THREE.Vector3(pos.x >= 0 ? 5.5 : -5.5, 0, h.team === "blue" ? CORE_Z - 4 : -CORE_Z + 4);
    } else if (scenery.mode === "battle" && here.off > 12) {
      // Lejos de su carril: ir al punto del carril más cercano; la búsqueda de camino rodea la jungla.
      // (Antes cruzaba por el centro de la base, y desde ahí algunos bots se quedaban dando vueltas.)
      want = laneSpot(lane, THREE.MathUtils.clamp(here.s, 8, lane.length - 8), h.laneOff);
    } else {
      want = here.off > 4.5
        ? laneSpot(lane, THREE.MathUtils.clamp(here.s, 10, lane.length - 10), h.laneOff)
        : laneSpot(lane, s, h.laneOff);
    }
    const goal = want.sub(pos).setY(0);
    const dist = goal.length();
    if (dist < 0.05) return { moved: false, dist };
    const dir = steer(pos, goal);
    pos.addScaledVector(dir, Math.min(dist, (pace ?? speedOf(h)) * delta));
    faceTo(h.obj, dir, delta, 8);
    return { moved: true, dist };
  }
  // A qué monstruo de la jungla ir: el asesino limpia los buffs de su lado; los del carril central
  // van juntos a por el boss cuando ambos tienen la vida alta.
  function jungleTarget(h) {
    if (scenery.mode !== "battle" || h.hp < h.maxHp * 0.6) return null;
    const pos = h.obj.position;
    // Si ya está peleando con uno, lo termina
    const busy = monsters.find((m) => m.alive && m.aggro === h);
    if (busy) return busy;
    if (h.def.role === "assassin") {
      const camp = monsters.filter((m) => m.alive && !m.boss && (m.home.z > 0) === (h.team === "blue")).sort((a, b) => a.obj.position.distanceTo(pos) - b.obj.position.distanceTo(pos))[0];
      if (camp && !hasBuff(h, camp.buff)) return camp;
    }
    // Los del centro van a por el boss; los del carril inferior, a por la tortuga.
    const boss = monsters.find((m) => m.alive && ((m.boss && h.lane === "mid") || (m.turtle && h.lane === "bot")));
    if (boss) {
      const mates = heroes.filter((o) => o.team === h.team && o.lane === h.lane);
      if (mates.length >= 2 && mates.every((o) => o.alive && o.hp > o.maxHp * 0.75)) return boss;
      if (boss.aggro?.team === h.team && boss.obj.position.distanceTo(pos) < 14) return boss;
    }
    return null;
  }
  function buyFor(h) {
    const build = BUILDS[h.def.role] ?? BUILDS.default;
    const next = build.map((id) => ITEMS.find((i) => i.id === id)).find((it) => !h.owned.has(it.id));
    if (next && h.gold >= next.price) {
      h.gold -= next.price;
      h.owned.add(next.id);
      if (next.hp) h.hp += next.hp;
      if (h === player) {
        drawGold();
        say(`La IA te ha comprado: ${t(`game.item.${next.id}`)}`, 2);
      }
    }
  }
  function laneNeedingHelp(h, allowAnyActive = false) {
    if (scenery.lanes.length <= 1 || h.level < 4) return null;
    const curId = h.ai?.roamLane || h.lane;
    for (const ln of scenery.lanes) {
      if (ln.id === curId) continue;
      const towerDanger = [...units].some(
        (u) => u.kind === "tower" && u.alive && u.team === h.team && u.lane === ln.id &&
          heroes.some((e) => e.alive && e.team !== h.team && e.obj.position.distanceTo(u.obj.position) < 12),
      );
      if (towerDanger) return ln.id;
      const allyNeed = heroes.some(
        (a) => a.alive && a.team === h.team && a !== h && a.lane === ln.id && a.hp < a.maxHp * 0.65 &&
          heroes.some((e) => e.alive && e.team !== h.team && e.obj.position.distanceTo(a.obj.position) < 11),
      );
      if (allyNeed) return ln.id;
    }
    if (allowAnyActive) {
      for (const ln of scenery.lanes) {
        if (ln.id === curId) continue;
        if (heroes.some((e) => e.alive && e.team !== h.team && progressOf(ln, e.obj.position).off < 9)) return ln.id;
      }
    }
    return null;
  }
  function updateBot(h, delta) {
    const busy = runAction(h, delta);
    if (busy || h.stun > 0) return false;
    const ai = h.ai;
    const pos = h.obj.position;
    const home = h.spawn;
    if (h.skillPts > 0) {
      const avail = [2, 0, 1].filter((i) => canUpgradeSkill(h, i));
      if (avail.length) upgradeSkill(h, canUpgradeSkill(h, 2) ? 2 : avail[Math.floor(Math.random() * avail.length)]);
    }
    ai.buyCheck -= delta;
    if (ai.buyCheck <= 0 && pos.distanceTo(home) < 10) {
      ai.buyCheck = 2;
      buyFor(h);
    }
    const lowHpRatio = h.hp / h.maxHp;
    const nearbyEnemies = heroes.filter((e) => e.alive && e.team !== h.team && e.obj.position.distanceTo(pos) < 9);
    const nearbyAllies = heroes.filter((a) => a.alive && a.team === h.team && a.obj.position.distanceTo(pos) < 9).length;
    const killable = nearbyEnemies.some((e) => !towerThreat(h.team, e.obj.position) && (e.hp < 90 || (e.hp / e.maxHp < 0.28 && e.hp < h.hp * 0.9)));
    if (lowHpRatio < 0.16 && !nearbyEnemies.some((e) => e.hp < 85 && e.obj.position.distanceTo(pos) < 3.8)) {
      ai.retreat = true;
    } else if (lowHpRatio < 0.32) {
      if (killable && !towerThreat(h.team, pos) && nearbyEnemies.length <= nearbyAllies) ai.retreat = false;
      else ai.retreat = true;
    }
    if (ai.retreat && h.hp > h.maxHp * 0.88 && h.mana > maxManaOf(h) * 0.5) ai.retreat = false;
    // Sin maná y vida media lejos de casa también vuelve a recargar
    if (h.mana < MANA_COST[0] && lowHpRatio < 0.55 && pos.distanceTo(home) > 30 && !killable) ai.retreat = true;
    if (h.recall) return false;
    // Retirada lejos de la base y sin enemigos cerca: vuelve con el botón de base
    if (ai.retreat && pos.distanceTo(home) > 20 && !heroes.some((e) => e.alive && e.team !== h.team && e.obj.position.distanceTo(pos) < 10) && !towerThreat(h.team, pos)) {
      startRecall(h);
      return false;
    }
    ai.think -= delta;
    if (ai.roamUntil > 0) ai.roamUntil -= delta;
    if (ai.roamLane && ai.roamUntil <= 0) ai.roamLane = null;
    if (ai.think <= 0) {
      ai.think = 0.28;
      const prev = ai.target;
      ai.target = null;
      if (!ai.retreat) {
        // Calcular el mejor objetivo independiente por puntuación (héroe bajo de vida, minions, torres seguras o jungla)
        let best = null;
        let bestScore = -Infinity;
        for (const e of enemiesOf(h)) {
          if (isProtected(e) || e.kind === "monster") continue;
          const d = e.obj.position.distanceTo(pos);
          if (d > 13) continue;
          const underTower = !!towerThreat(h.team, e.obj.position);
          let sc = 0;
          if (isHero(e)) {
            if (underTower && !(e.hp / e.maxHp < 0.25 && lowHpRatio > 0.75)) continue;
            sc = 22 + (1 - e.hp / e.maxHp) * 16 + (13 - d) * 0.9 - (underTower ? 18 : 0);
          } else if (e.kind === "minion") {
            if (underTower) continue;
            sc = 11 + (e.hp < 95 ? 5 : 0) + (13 - d) * 0.6;
          } else if (e.kind === "tower" || e.kind === "core") {
            if (e.kind === "tower" && underTower) continue;
            sc = (e.kind === "core" ? 18 : 13) + (13 - d) * 0.4;
          }
          if (e === prev) sc += 2.5;
          if (sc > bestScore) {
            bestScore = sc;
            best = e;
          }
        }
        const jungle = best && isHero(best) || (ai.skipJungleUntil || 0) > 0 ? null : jungleTarget(h);
        ai.target = best && (isHero(best) || !jungle) ? best : jungle || best;
        if (!ai.target) {
          const helpLane = laneNeedingHelp(h);
          if (helpLane) {
            ai.roamLane = helpLane;
            ai.roamUntil = 10;
          }
        }
      }
      // Habilidades
      const tg = ai.target;
      if (tg && Math.random() < 0.78) {
        const d = tg.obj.position.distanceTo(pos);
        const crowd = enemiesOf(h).filter((u) => u.kind === "minion" && u.obj.position.distanceTo(pos) < 4).length;
        for (const i of [2, 0, 1]) {
          const s = h.def.skills[i];
          if (h.cd[`s${i + 1}`] > 0 || h.mana < manaCost(h, i)) continue;
          let use = false;
          if (s.type === "tumble") use = isHero(tg) && d < 3.5;
          else if (s.type === "shield") use = (isHero(tg) && d < 4) || h.hp < h.maxHp * 0.6;
          else if (s.type === "spin") use = (isHero(tg) && d < s.radius + 0.5) || crowd >= 3;
          else if (s.type === "execute") use = isHero(tg) && d < s.range + 0.5 && (tg.hp / tg.maxHp < 0.5 || i !== 2);
          else if (isHero(tg)) use = d < s.range;
          else use = i < 2 && crowd >= 3 && d < s.range && Math.random() < 0.35;
          if (use && cast(h, i, tg)) break;
        }
        if (h.act) return false;
      }
    }
    ai.skipJungleUntil = Math.max(0, (ai.skipJungleUntil || 0) - delta);
    ai.escapeTime = Math.max(0, (ai.escapeTime || 0) - delta);
    const threat = towerThreat(h.team, pos);
    const lane = laneById(ai.roamLane || h.lane);
    const f = fwdOf(h.team);
    const sNow = progressOf(lane, pos).s;
    let moved = false;
    if (ai.escapeTime > 0 && ai.escapeTo) {
      const to = flat(ai.escapeTo.clone().sub(pos));
      if (to.length() > 1.8) {
        const dir = to.normalize();
        pos.addScaledVector(dir, speedOf(h) * delta);
        faceTo(h.obj, dir, delta);
        moved = true;
      } else ai.escapeTime = 0;
    } else if (ai.retreat || threat) {
      ai.holding = false;
      ai.roamLane = null;
      // A la base por su carril (atajar por la jungla lo dejaría atrapado entre árboles).
      if (ai.retreat && pos.distanceTo(home) < 12) {
        const goal = flat(home.clone().sub(pos));
        if (goal.length() >= 0.5) {
          const dir = steer(pos, goal);
          pos.addScaledVector(dir, speedOf(h) * delta);
          faceTo(h.obj, dir, delta);
          moved = true;
        }
      } else {
        moved = walkLane(h, sNow - f * (ai.retreat ? 8 : 5), delta).moved;
      }
    } else if ((h.team === "blue" && pos.z > CORE_Z - 1.5) || (h.team === "red" && pos.z < -CORE_Z + 1.5)) {
      moved = walkLane(h, lane.length * 0.5, delta).moved;
    } else if (ai.target?.alive) {
      ai.holding = false;
      moved = engage(h, ai.target, delta);
    } else {
      // Avanzar hacia el frente del carril (oleada enemiga, torre aliada amenazada o borde seguro de torre enemiga).
      const enemyInLane = [...units]
        .filter((u) => u.alive && u.team !== h.team && (u.kind === "hero" || u.kind === "minion") && progressOf(lane, u.obj.position).off < 8 && !towerThreat(h.team, u.obj.position))
        .map((u) => ({ u, s: progressOf(lane, u.obj.position).s }))
        .sort((a, b) => (f > 0 ? a.s - b.s : b.s - a.s));
      const enemyTowers = [...units]
        .filter((u) => u.kind === "tower" && u.alive && u.team !== h.team && u.lane === lane.id)
        .map((u) => ({ u, s: progressOf(lane, u.obj.position).s }))
        .sort((a, b) => (f > 0 ? a.s - b.s : b.s - a.s));
      const allyTowers = [...units]
        .filter((u) => u.kind === "tower" && u.alive && u.team === h.team && u.lane === lane.id)
        .map((u) => ({ u, s: progressOf(lane, u.obj.position).s }))
        .sort((a, b) => (f > 0 ? b.s - a.s : a.s - b.s));
      let gs = f > 0 ? lane.length - 8 : 8;
      let blockedByTower = false;
      if (enemyTowers.length) {
        const nextT = enemyTowers[0];
        const hasCover = minions.some((m) => m.alive && m.team === h.team && m.obj.position.distanceTo(nextT.u.obj.position) < nextT.u.range);
        if (!hasCover) {
          gs = nextT.s - f * (nextT.u.range + 4.0);
          blockedByTower = !enemyInLane.length;
        }
      }
      if (blockedByTower && !ai.roamLane) {
        const help = laneNeedingHelp(h, true);
        if (help) {
          ai.roamLane = help;
          ai.roamUntil = 12;
          ai.holding = false;
          moved = walkLane(h, laneById(help).length * 0.5, delta).moved;
        }
      }
      if (!moved) {
        if (enemyInLane.length) {
          ai.holding = false;
          const eS = enemyInLane[0].s;
          if (f > 0 ? eS < gs : eS > gs) gs = eS;
        } else if (allyTowers.length && (f > 0 ? sNow < allyTowers[0].s : sNow > allyTowers[0].s)) {
          // Si aún está detrás de su torre aliada más adelantada, bajar como mínimo hasta delante de esa torre.
          const minFront = allyTowers[0].s + f * 3.5;
          if (f > 0 ? gs < minFront : gs > minFront) gs = minFront;
        }
        const spot = laneSpot(lane, gs, h.laneOff);
        const dist = flat(spot.clone().sub(pos)).length();
        if (ai.holding && dist < 3.5) {
          ai.holdTime = (ai.holdTime || 0) + delta;
          if (lowHpRatio < 0.55 && pos.distanceTo(home) > 20) {
            startRecall(h);
          } else if (ai.holdTime > 3) {
            ai.holdTime = 0;
            const help = laneNeedingHelp(h, true);
            if (help) {
              ai.roamLane = help;
              ai.roamUntil = 12;
              ai.holding = false;
            }
          }
          moved = false;
        } else {
          ai.holdTime = 0;
          ai.holding = dist < 1.5;
          if (!ai.holding) moved = walkLane(h, gs, delta).moved;
        }
      }
    }
    // Detector anti-atasco: solo cuenta cuando intentó caminar pero avanzó < 1u en 1.0s (nunca mientras ataca o espera).
    if (!ai.lastPos) ai.lastPos = pos.clone();
    if (moved) {
      ai.stuckTime = (ai.stuckTime || 0) + delta;
      if (ai.stuckTime >= 1.0) {
        if (pos.distanceTo(ai.lastPos) < 1.0) {
          ai.target = null;
          ai.roamLane = null;
          ai.skipJungleUntil = 10;
          const baseLn = laneById(h.lane);
          ai.escapeTo = laneSpot(baseLn, progressOf(baseLn, pos).s, h.laneOff);
          ai.escapeTime = 3;
          const nearTree = (scenery?.trees ?? []).find((t) => Math.hypot(pos.x - t.x, pos.z - t.z) < t.r + 1.2);
          if (nearTree) {
            const away = flat(pos.clone().sub(new THREE.Vector3(nearTree.x, 0, nearTree.z)));
            if (away.lengthSq() > 1e-4) pos.addScaledVector(away.normalize(), 0.9);
          }
        }
        ai.lastPos.copy(pos);
        ai.stuckTime = 0;
      }
    } else {
      ai.lastPos.copy(pos);
      ai.stuckTime = 0;
    }
    if (h.spellCd <= 0 && !ai.retreat && ai.target?.alive && Math.random() < 0.06) {
      const d = ai.target.obj.position.distanceTo(pos);
      if ((h.spell === "execute" && isHero(ai.target) && ai.target.hp < ai.target.maxHp * 0.4 && d < 5.5) ||
          (h.spell === "retribution" && ai.target.kind === "monster" && d < 6.5) ||
          (h.spell === "aegis" && h.hp < h.maxHp * 0.55) ||
          (h.spell === "revitalize" && h.hp < h.maxHp * 0.65) ||
          (h.spell === "inspire" && isHero(ai.target) && d < h.def.range + 1) ||
          (h.spell === "petrify" && isHero(ai.target) && d < 4) ||
          (h.spell === "flameshot" && isHero(ai.target) && d < 14) ||
          (h.spell === "vengeance" && isHero(ai.target) && d < 5)) {
        castBattleSpell(h);
      }
    }
    // Detector de vaivén: caminó casi 4 s seguidos pero acabó en el mismo sitio (va y vuelve entre dos decisiones)
    if (!ai.oscFrom) ai.oscFrom = pos.clone();
    ai.oscT = (ai.oscT || 0) + delta;
    if (moved) ai.oscMoving = (ai.oscMoving || 0) + delta;
    if (ai.oscT >= 4) {
      if (ai.oscMoving > 3.2 && pos.distanceTo(ai.oscFrom) < 2.2 && !(ai.target?.alive && isHero(ai.target))) {
        ai.target = null;
        ai.roamLane = null;
        ai.skipJungleUntil = 8;
        ai.holding = false;
        // Ir con decisión a su puesto en el carril, unos pasos hacia el frente
        const baseLn = laneById(h.lane);
        const s = THREE.MathUtils.clamp(progressOf(baseLn, pos).s + fwdOf(h.team) * 6, 8, baseLn.length - 8);
        ai.escapeTo = laneSpot(baseLn, s, h.laneOff);
        ai.escapeTime = 3;
      }
      ai.oscFrom.copy(pos);
      ai.oscT = 0;
      ai.oscMoving = 0;
    }
    return moved;
  }

  /* ---------- volver a la base ---------- */
  const RECALL_TIME = 6;
  function startRecall(h) {
    if (!h.alive || h.recall || h.act) return;
    h.recall = { left: RECALL_TIME, fx: 0 };
    if (h === player) sound.cue("click");
  }
  function cancelRecall(h, why) {
    if (!h.recall) return;
    h.recall = null;
    if (h === player && why) say(why, 1.5);
  }
  function updateRecall(h, delta) {
    const r = h.recall;
    r.left -= delta;
    r.fx -= delta;
    if (r.fx <= 0) {
      r.fx = 0.6;
      ring(h.obj.position, 1.4, "#7fe0b0", 0.6);
    }
    if (r.left <= 0) {
      h.recall = null;
      h.obj.position.copy(h.spawn);
      h.act = null;
      h.ai.retreat = h.hp < h.maxHp * 0.9;
      h.ai.target = null;
      ring(h.obj.position, 2, "#7fe0b0", 0.8);
      if (h === player) {
        sound.cue("respawn");
        placeCamera();
      }
    }
  }

  function updateHero(h, delta) {
    h.anim.update(delta);
    updateBuffs(h, delta);
    for (const k in h.cd) h.cd[k] = Math.max(0, h.cd[k] - delta);
    h.spellCd = Math.max(0, h.spellCd - delta);
    h.inspire = Math.max(0, h.inspire - delta);
    h.purifyImmune = Math.max(0, h.purifyImmune - delta);
    h.sprintImmune = Math.max(0, h.sprintImmune - delta);
    h.vengeance = Math.max(0, h.vengeance - delta);
    if (h.purifyImmune > 0) { h.stun = 0; h.slow = 0; }
    if (h.sprintImmune > 0) h.slow = 0;
    h.haste = Math.max(0, h.haste - delta);
    if (h.shieldTime > 0) {
      h.shieldTime -= delta;
      if (h.shieldTime <= 0) h.shield = 0;
    }
    if (!h.alive) {
      if (h === player) {
        clearMoveOrder();
        if (input.pressed("follow")) toggleNearestAllyCamera();
        const stick = input.vector();
        const pan = SCREEN_RIGHT.clone().multiplyScalar(stick.x).addScaledVector(SCREEN_UP, stick.y);
        if (pan.lengthSq() > 0.0001) {
          if (camFollow) camFollow = null;
          if (!camFree) camFree = camLook.clone().setY(0);
          camFree.addScaledVector(pan.clone().normalize(), 24 * Math.min(1, pan.length()) * delta);
          clampToMap(scenery?.mode ?? "classic", camFree);
        }
      }
      h.respawn -= delta;
      if (h.respawn <= 0) {
        revive(h, h.spawn);
        h.maxHp = maxHpOf(h);
        h.hp = h.maxHp;
        h.mana = maxManaOf(h);
        h.recall = null;
        h.obj.position.y = 0;
        if (h === player) {
          clearCameraOverride();
          sound.cue("respawn");
        }
      }
      return;
    }
    h.maxHp = maxHpOf(h);
    // Fuente de la base: cura rápido (incluye la zona detrás del núcleo).
    const inBase = h.obj.position.distanceTo(new THREE.Vector3(0, 0, h.team === "blue" ? CORE_Z - 2 : -CORE_Z + 2)) < 11.5;
    const buffRegen = hasBuff(h, "blue") || hasBuff(h, "boss") ? h.maxHp * 0.02 : 0;
    h.hp = Math.min(h.maxHp, h.hp + ((inBase ? h.maxHp * 0.15 : 6) + buffRegen) * delta);
    const maxMana = maxManaOf(h);
    h.mana = Math.min(maxMana, h.mana + ((inBase ? maxMana * 0.2 : 4 + lvlK(h) * 0.3) + (hasBuff(h, "blue") ? 6 : 0)) * delta);
    // Experiencia que llega sola con el tiempo
    gainXp(h, 3 * delta);
    let moving;
    if (h === player) {
      // Sin tocar los controles durante un rato, la IA juega por ti hasta que vuelvas a usarlos.
      const stick = input.vector();
      const active = stick.x * stick.x + stick.y * stick.y > 0.01 || input.down("attack") || input.down("skill1") || input.down("skill2") || input.down("skill3") || input.pressed("follow") || !!moveTarget;
      if (h.recall && !autopilot && (stick.x * stick.x + stick.y * stick.y > 0.01 || input.down("attack"))) cancelRecall(h, "Vuelta a la base cancelada");
      if (active) {
        if (autopilot) say("Has recuperado el control", 1.5);
        idleTime = 0;
        autopilot = false;
        h.ai.holding = false;
        h.ai.target = null;
      } else if (!autopilot && (idleTime += delta) >= AUTOPILOT_AFTER) {
        autopilot = true;
        h.ai.holding = false;
        h.ai.retreat = false;
        h.ai.escapeTime = 0;
        say("La IA controla a tu héroe. Muévete para recuperar el control", 3);
      }
      autoTag.style.display = autopilot ? "block" : "none";
      moving = autopilot ? updateBot(h, delta) : updatePlayer(h, delta);
    } else if (h.slot.sessionId && remoteInputs.has(h.slot.sessionId)) {
      const ri = remoteInputs.get(h.slot.sessionId);
      const stick = ri.stick ?? { x: 0, y: 0 };
      const flip = h.team !== player.team ? -1 : 1;
      const move = SCREEN_RIGHT.clone().multiplyScalar(stick.x * flip).addScaledVector(SCREEN_UP, stick.y * flip);
      moving = false;
      if (!runAction(h, delta) && h.stun <= 0 && !h.recall) {
        if (move.lengthSq() > 0.0001) {
          h.obj.position.addScaledVector(move.clone().normalize(), speedOf(h) * Math.min(1, move.length()) * delta);
          faceTo(h.obj, move, delta);
          moving = true;
        } else if (ri.attack) {
          const target = nearestEnemy(h, Math.max(8, h.def.range + 1), { heroFirst: true });
          if (target) moving = engage(h, target, delta);
          else if (h.cd.attack <= 0) basicAttack(h, null);
        } else if (h.remoteMoveTarget) {
          const to = flat(h.remoteMoveTarget.clone().sub(h.obj.position));
          const dist = to.length();
          if (dist > 0.35) {
            const dir = steer(h.obj.position, to);
            h.obj.position.addScaledVector(dir, Math.min(dist, speedOf(h) * delta));
            faceTo(h.obj, dir, delta, 8);
            moving = true;
          } else h.remoteMoveTarget = null;
        }
      }
    } else moving = updateBot(h, delta);
    h.netMoving = moving;
    if (h.recall) {
      updateRecall(h, delta);
      moving = false;
    }
    keepInside(h.obj.position);
    if (!h.act) h.anim.base(moving ? h.def.anims.run : h.def.anims.idle);
  }

  /* ---------- final de partida ---------- */
  let ended = false;
  function finish(win) {
    if (ended) return;
    ended = true;
    endScreen.className = "end " + (win ? "win" : "lose");
    endScreen.style.display = "grid";
    endScreen.querySelector("h1").textContent = t(win ? "game.victory" : "game.defeat");
    endScreen.querySelector("p").textContent = `${t(win ? "game.victory.sub" : "game.defeat.sub")} · ${fmtTime(match.time)} · Azul ${match.kills.blue} - ${match.kills.red} Rojo${player ? ` · Tú: ${player.kills}/${player.deaths}/${player.assists}` : ""}`;
    endScreen.querySelector("button").textContent = "Volver al inicio";
    sound.cue(win ? "win" : "lose");
    sound.softMusic(true);
    flow.end({ win });
  }
  endScreen.querySelector("button").addEventListener("click", () => {
    sound.cue("click");
    resetMatch();
    hud.style.display = "none";
    lobby.show("menu");
  });
  tuning.action("win.now", () => {
    const c = cores[enemyTeam(player?.team ?? "blue")];
    if (c) damage(c, 1e9);
  });
  flow.on("restart", () => {
    if (match) startMatch(match.lineup);
  });

  /* ---------- oro y tienda ---------- */
  function drawGold() {
    const g = player ? Math.floor(player.gold) : 0;
    goldBtn.innerHTML = `${ICON.coin}<span>${g}</span><small>(${t("game.shop.key")})</small>`;
    slots.innerHTML = player ? ITEMS.filter((it) => player.owned.has(it.id)).map((it) => `<i>${svg(ICON[it.id], 24)}</i>`).join("") : "";
  }
  function drawShop() {
    const gold = player.gold;
    shop.innerHTML = `<header><span>${t("game.shop")} · ${Math.floor(gold)}</span><button data-close>${t("game.shop.close")}</button></header><div class="grid">${ITEMS.map((it) => {
      const have = player.owned.has(it.id);
      return `<div class="item${have ? " owned" : ""}">${svg(ICON[it.id])}<b>${t(`game.item.${it.id}`)}</b><span>${t(`game.item.${it.id}.fx`)}</span><button data-buy="${it.id}" ${have || gold < it.price ? "disabled" : ""}>${have ? t("game.shop.owned") : `${t("game.shop.buy")} · ${it.price}`}</button></div>`;
    }).join("")}</div>`;
  }
  let shopGold = -1;
  function refreshShop() {
    const head = shop.querySelector("header span");
    if (head) head.textContent = `${t("game.shop")} · ${Math.floor(player.gold)}`;
    for (const b of shop.querySelectorAll("[data-buy]")) {
      const it = ITEMS.find((i) => i.id === b.dataset.buy);
      b.disabled = player.owned.has(it.id) || player.gold < it.price;
    }
  }
  function toggleShop(open = !shop.classList.contains("open")) {
    if (!player) open = false;
    if (open !== shop.classList.contains("open")) sound.cue(open ? "shopOpen" : "shopClose");
    shop.classList.toggle("open", open);
    sound.softMusic(open);
    if (open) drawShop();
  }
  goldBtn.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    e.stopPropagation();
    toggleShop();
  });
  function buyItemFor(h, id) {
    const it = ITEMS.find((i) => i.id === id);
    if (!it || !h || h.owned.has(id) || h.gold < it.price) return false;
    h.gold -= it.price;
    h.owned.add(id);
    if (it.hp) h.hp += it.hp;
    if (h === player) {
      sound.cue("buy");
      ring(h.obj.position, 1.6, GOLD, 0.5);
      drawShop();
      drawGold();
    }
    return true;
  }
  shop.addEventListener("click", (e) => {
    if (e.target.closest("[data-close]")) return toggleShop(false);
    const id = e.target.closest("[data-buy]")?.dataset.buy;
    if (!id || !player) return;
    if (!isHost && net) {
      net.sendInput({ buyItem: id });
      return;
    }
    buyItemFor(player, id);
  });
  tuning.action("gold.add", () => player && giveGold(player, 1000));
  onLanguage(() => {
    drawGold();
    drawWords();
  });

  /* ---------- cámara (en diagonal a 45°) ---------- */
  const camGoal = new THREE.Vector3();
  const camLook = new THREE.Vector3(0, 0, SPAWN_Z.blue);
  let camZoom = 1;
  window.addEventListener("wheel", (e) => {
    if (!match || ended || e.target.closest?.(".tt-panel, .shop, .settings-panel")) return;
    e.preventDefault();
    camZoom = THREE.MathUtils.clamp(camZoom * (e.deltaY > 0 ? 1.09 : 0.92), 0.55, 1.85);
  }, { passive: false });
  function placeCamera(delta) {
    const h = tuning.get("camera.height") * camZoom;
    camera.position.sub(shakeOff);
    shakeOff.set(0, 0, 0);
    const focus = camFollow ? camFollow.obj.position : camFree && player && !player.alive ? camFree : player ? player.obj.position : new THREE.Vector3(0, 0, 20);
    camGoal.copy(focus).addScaledVector(CAM_DIR, h * 0.62).setY(h);
    if (delta == null) {
      camera.position.copy(camGoal);
      camLook.copy(focus);
    } else {
      damp(camera.position, camGoal, 8, delta);
      damp(camLook, focus, 10, delta);
    }
    camera.lookAt(camLook.x, camLook.y + 0.5, camLook.z);
    if (delta != null && shakeAmp > 0.005) {
      shakeOff.set((Math.random() - 0.5) * 2, (Math.random() - 0.5) * 1.2, (Math.random() - 0.5) * 2).multiplyScalar(shakeAmp);
      camera.position.add(shakeOff);
      shakeAmp *= Math.exp(-delta * 9);
    }
  }
  placeCamera();

  /* ---------- minimapa (girado igual que la cámara) ---------- */
  const MM = 300;
  let mmScale = (MM * 0.46) / 40;
  const mmPoint = (p) => [MM / 2 + p.x * SCREEN_RIGHT.x * mmScale + p.z * SCREEN_RIGHT.z * mmScale, MM / 2 - (p.x * SCREEN_UP.x + p.z * SCREEN_UP.z) * mmScale];
  function drawMinimap() {
    const mode = scenery.mode;
    mmScale = (MM * 0.46) / MODES[mode].minimapHalf;
    mm.clearRect(0, 0, MM, MM);
    mm.fillStyle = "#2f6b2a";
    mm.beginPath();
    const corners = (mode === "classic" ? [[-14, -50], [14, -50], [14, 50], [-14, 50]] : [[0, FIELD.z], [FIELD.x, 0], [0, -FIELD.z], [-FIELD.x, 0]]).map(([x, z]) => mmPoint({ x, z }));
    corners.forEach(([x, y], i) => (i ? mm.lineTo(x, y) : mm.moveTo(x, y)));
    mm.fill();
    mm.strokeStyle = "#d8b673";
    mm.lineWidth = 6.5 * mmScale;
    mm.lineCap = mm.lineJoin = "round";
    for (const lane of scenery.lanes) {
      mm.beginPath();
      lane.pts.forEach((p, i) => (i ? mm.lineTo(...mmPoint(p)) : mm.moveTo(...mmPoint(p))));
      mm.stroke();
    }
    if (mode === "battle") {
      // Mitad roja en tierra volcánica (del río hacia la base roja)
      const rp = riverPoints(4);
      mm.fillStyle = "#5a3f33";
      mm.beginPath();
      rp.forEach((p, i) => (i ? mm.lineTo(...mmPoint(p)) : mm.moveTo(...mmPoint(p))));
      mm.lineTo(...mmPoint({ x: 0, z: -FIELD.z }));
      mm.closePath();
      mm.fill();
      // Río en S y su laguna central
      mm.strokeStyle = "#3fa9e0";
      mm.lineWidth = RIVER.halfWidth * 2 * mmScale;
      mm.lineCap = "round";
      mm.beginPath();
      rp.forEach((p, i) => (i ? mm.lineTo(...mmPoint(p)) : mm.moveTo(...mmPoint(p))));
      mm.stroke();
      for (const pit of [BOSS_PIT, TURTLE_PIT]) {
        mm.fillStyle = "#3fa9e0";
        mm.beginPath();
        mm.arc(...mmPoint(pit), 7 * mmScale, 0, Math.PI * 2);
        mm.fill();
      }
      mm.strokeStyle = "#d8b673";
      mm.lineWidth = 6.5 * mmScale;
      for (const lane of scenery.lanes) {
        mm.beginPath();
        lane.pts.forEach((p, i) => (i ? mm.lineTo(...mmPoint(p)) : mm.moveTo(...mmPoint(p))));
        mm.stroke();
      }
      // La laguna central se traga el carril central
      mm.fillStyle = "#3fa9e0";
      mm.beginPath();
      mm.arc(...mmPoint({ x: 0, z: riverZ(0) }), riverHalf(0) * mmScale, 0, Math.PI * 2);
      mm.fill();
    }
    for (const team of ["blue", "red"]) {
      const [x, y] = mmPoint({ x: 0, z: team === "blue" ? CORE_Z - 2 : -CORE_Z + 2 });
      mm.fillStyle = team === "blue" ? "#2a5bc455" : "#a8261c55";
      mm.beginPath();
      mm.arc(x, y, 10 * mmScale, 0, Math.PI * 2);
      mm.fill();
    }
    for (const u of units) {
      if (!u.alive) continue;
      const [x, y] = mmPoint(u.obj.position);
      const c = u.team === "blue" ? "#5aa8ff" : "#ff5a4a";
      if (u.kind === "tower" || u.kind === "core") {
        const s = u.kind === "core" ? 18 : 13;
        mm.fillStyle = c;
        mm.strokeStyle = "#fff";
        mm.lineWidth = 3;
        mm.fillRect(x - s / 2, y - s / 2, s, s);
        mm.strokeRect(x - s / 2, y - s / 2, s, s);
      } else if (u.kind === "minion") {
        mm.fillStyle = c;
        mm.fillRect(x - 3, y - 3, 6, 6);
      } else if (u.kind === "monster" || u.kind === "summon") {
        mm.fillStyle = BUFF_COLOR[u.buff];
        // Los aliados invocados llevan el borde del color de su equipo
        mm.strokeStyle = u.kind === "summon" ? c : "#fff";
        mm.lineWidth = u.kind === "summon" ? 4 : 2;
        mm.beginPath();
        mm.arc(x, y, u.boss ? 12 : u.turtle ? 10 : 7, 0, Math.PI * 2);
        mm.fill();
        mm.stroke();
      }
    }
    for (const h of heroes) {
      if (!h.alive) continue;
      const [x, y] = mmPoint(h.obj.position);
      mm.fillStyle = h.team === "blue" ? "#5aa8ff" : "#ff5a4a";
      mm.strokeStyle = h.isPlayer ? "#7dff8a" : camFollow === h ? "#ffe08a" : "#fff";
      mm.lineWidth = h.isPlayer || camFollow === h ? 5 : 3;
      mm.beginPath();
      mm.arc(x, y, h.isPlayer ? 11 : 9, 0, Math.PI * 2);
      mm.fill();
      mm.stroke();
    }
    if ((camFree && player && !player.alive) || camFollow) {
      const [cx, cy] = mmPoint(camLook);
      mm.strokeStyle = "#ffe08a";
      mm.lineWidth = 2.5;
      mm.strokeRect(cx - 12, cy - 10, 24, 20);
    }
    if (moveTarget && player?.alive) {
      const [px, py] = mmPoint(player.obj.position);
      const [tx, ty] = mmPoint(moveTarget);
      mm.save();
      mm.strokeStyle = "#7dff8a88";
      mm.lineWidth = 2;
      mm.setLineDash([5, 4]);
      mm.beginPath();
      mm.moveTo(px, py);
      mm.lineTo(tx, ty);
      mm.stroke();
      mm.restore();
      mm.fillStyle = "#7dff8a";
      mm.beginPath();
      mm.arc(tx, ty, 5, 0, Math.PI * 2);
      mm.fill();
    }
  }

  // Clic o toque en el minimapa para mover al héroe a cualquier lugar del mapa (o seguir aliado si se toca su punto).
  minimap.addEventListener("pointerdown", (e) => {
    if (!scenery || !player || hud.style.display === "none") return;
    e.stopPropagation();
    const r = minimap.getBoundingClientRect();
    const mx = ((e.clientX - r.left) / r.width) * MM;
    const my = ((e.clientY - r.top) / r.height) * MM;
    const dx = (mx - MM / 2) / mmScale;
    const dy = -(my - MM / 2) / mmScale;
    const worldPos = SCREEN_RIGHT.clone().multiplyScalar(dx).addScaledVector(SCREEN_UP, dy);
    setMoveTarget(worldPos);
  });

  // Clic derecho en el mundo 3D: moverse a ese punto o seguir a un héroe aliado.
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const rayHit = new THREE.Vector3();
  function onWorldPointerDown(e) {
    if (e.button !== 2 || !scenery || !player || hud.style.display === "none") return;
    if (e.target.closest("#ui .hit, #touch")) return;
    ndc.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    if (!raycaster.ray.intersectPlane(groundPlane, rayHit)) return;
    const ally = heroes.find((h) => h !== player && h.team === player.team && h.alive && h.obj.position.distanceTo(rayHit) < 1.8);
    if (ally) toggleFollowAlly(ally);
    else setMoveTarget(rayHit);
  }
  function onContextMenu(e) {
    if (hud.style.display !== "none" && !ended) e.preventDefault();
  }
  window.addEventListener("pointerdown", onWorldPointerDown);
  window.addEventListener("contextmenu", onContextMenu);

  /* ---------- barras sobre las cabezas ---------- */
  const v = new THREE.Vector3();
  function toScreen(pos, lift) {
    v.set(pos.x, pos.y + lift, pos.z).project(camera);
    return { x: (v.x * 0.5 + 0.5) * innerWidth, y: (-v.y * 0.5 + 0.5) * innerHeight, behind: v.z > 1 };
  }

  /* ---------- héroes en 3D en la selección ---------- */
  // Un lienzo transparente sobre el fondo de la selección, sin marco: cada héroe elegido aparece en
  // 3D bajo la lista de su equipo, con su arma; al elegirlo hace una de sus habilidades. La pantalla
  // de selección dice dónde va cada puesto (anchor, en píxeles del panel).
  function createHeroPreview() {
    const pscene = new THREE.Scene();
    const pcam = new THREE.OrthographicCamera(0, 1, 0, -1, 0.1, 5000);
    pcam.position.set(0, 0, 2000);
    pscene.add(new THREE.HemisphereLight("#e6f2ff", "#3a2a1a", 1.8));
    const keyLight = new THREE.DirectionalLight("#ffffff", 2.6);
    keyLight.position.set(0.6, 1, 1);
    const rim = new THREE.DirectionalLight("#7fc4ff", 1.6);
    rim.position.set(-1, 0.6, -1);
    pscene.add(keyLight, rim);
    const figures = new Map(); // puesto → { group, ctl, heroId, glow, pulse }
    let renderer = null;
    let canvas = null;
    let ready = false;
    let host = null;
    let anchor = null;
    let raf = 0;
    let last = 0;
    function frame(now) {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(0.05, (now - last) / 1000 || 0);
      last = now;
      if (!ready || !host?.isConnected || !host.offsetParent) return;
      const w = host.clientWidth || 300;
      const h = host.clientHeight || 240;
      if (canvas.width !== Math.round(w * renderer.getPixelRatio()) || canvas.height !== Math.round(h * renderer.getPixelRatio())) {
        renderer.setSize(w, h, false);
      }
      pcam.left = 0;
      pcam.right = w;
      pcam.top = 0;
      pcam.bottom = -h;
      pcam.updateProjectionMatrix();
      const t = now / 1000;
      for (const [key, f] of figures) {
        const a = anchor?.(key);
        if (!a) continue;
        // La altura normal del modelo es 1,8 m: se escala a la altura en píxeles de su puesto
        f.group.position.set(a.x, -a.y, a.front ? 600 : 0);
        f.group.scale.setScalar(a.h / 1.8);
        // Miran un poco hacia el centro de la pantalla
        f.group.rotation.y = (a.team === "blue" ? 0.45 : -0.45) + Math.sin(t * 0.7 + f.phase) * 0.08;
        f.pulse = Math.max(0, f.pulse - dt);
        f.glow.material.opacity = 0.5 + 0.25 * Math.sin(t * 3 + f.phase) + f.pulse;
        f.glow.scale.setScalar(1 + f.pulse * 0.5);
        f.ctl.update(dt);
      }
      renderer.render(pscene, pcam);
    }
    function flourish(f, def) {
      // Una habilidad al azar (Q, E o R) y vuelta al reposo
      const k = ["s1", "s2", "s3"][Math.floor(Math.random() * 3)];
      f.ctl.once(def.anims[k], 1.3);
      f.pulse = 0.7;
    }
    function remove(key) {
      const f = figures.get(key);
      if (!f) return;
      f.ctl.dispose();
      f.group.removeFromParent();
      figures.delete(key);
    }
    return {
      mount(el, anchorOf) {
        host = el;
        anchor = anchorOf;
        if (!canvas) {
          canvas = document.createElement("canvas");
          try {
            const q = settings.get("quality");
            renderer = new THREE.WebGPURenderer({ canvas, antialias: q !== "low", alpha: true });
            renderer.setPixelRatio(q === "low" ? 0.9 : q === "medium" ? 1.25 : Math.min(2, devicePixelRatio));
            renderer.setClearColor(0x000000, 0);
            renderer.toneMapping = THREE.ACESFilmicToneMapping;
            renderer.init().then(() => (ready = true), () => (renderer = null));
          } catch {
            renderer = null;
          }
        }
        if (canvas.parentNode !== el) el.prepend(canvas);
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(frame);
      },
      // Pone (o cambia) el héroe de un puesto; flourish: hace una habilidad al aparecer
      set(key, id, { flourish: doIt = false } = {}) {
        const def = heroById(id);
        let f = figures.get(key);
        if (f && f.heroId === id) {
          if (doIt) {
            if (f.ctl.mixer) flourish(f, def);
            else f.pending = true;
          }
          return;
        }
        remove(key);
        const group = new THREE.Group();
        // Aro de luz del color del rol a sus pies
        const glow = new THREE.Mesh(
          new THREE.RingGeometry(0.42, 0.55, 48),
          new THREE.MeshBasicMaterial({ color: ROLES[def.role].color, transparent: true, opacity: 0.7, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending }),
        );
        glow.rotation.x = -Math.PI / 2;
        glow.position.y = 0.02;
        group.add(glow);
        pscene.add(group);
        f = { group, glow, heroId: id, pulse: doIt ? 0.7 : 0, phase: Math.random() * 6, pending: doIt, ctl: null };
        const rot = { x: tuning.get("sword.rx"), y: tuning.get("sword.ry"), z: tuning.get("sword.rz") };
        const fig = f;
        f.ctl = animated(def.model, group, null, {
          idle: def.anims.idle,
          onModel: (model) => {
            arm(model, def.weapon, rot);
            // Si se eligió antes de que cargara, la habilidad se hace en cuanto aparece
            if (fig.pending) {
              fig.pending = false;
              requestAnimationFrame(() => figures.get(key) === fig && flourish(fig, def));
            }
          },
        });
        figures.set(key, f);
      },
      clear() {
        for (const key of [...figures.keys()]) remove(key);
      },
      stop() {
        cancelAnimationFrame(raf);
        raf = 0;
      },
    };
  }

  /* ---------- pantallas previas ---------- */
  const lobby = createLobby({ ui, sound, preview: createHeroPreview(), openSettings: () => settingsPanel.open(), onDone: (lineup) => startMatch(lineup) });
  // Para comprobar la partida desde la consola del navegador.
  globalThis.__moba = { heroes, minions, units, monsters, summons, summon: (kind, team) => spawnSummon(kind, team), skip: (mode) => skipLobby(mode), get time() { return match?.time; }, get mode() { return match?.mode; } };
  tuning.action("lobby.skip", () => skipLobby("classic"));
  tuning.action("lobby.skip5", () => skipLobby("battle"));
  function skipLobby(mode = "classic") {
    lobby.hide();
    const size = MODES[mode].teamSize;
    const pick = (team, n) =>
      Array.from({ length: size }, (_, i) => {
        const h = HEROES[(i + n) % HEROES.length];
        return { heroId: h.id, role: h.role, label: i === 0 && team === "blue" ? "Tú" : `Bot ${i + 1}`, isPlayer: i === 0 && team === "blue" };
      });
    startMatch({ mode, blue: pick("blue", 0), red: pick("red", 2) });
  }
  if (state.match?.lineup) startMatch(state.match.lineup, state.match);
  else {
    sound.softMusic(true);
    lobby.show("start");
  }

  const mapEvents = { meteorRain: 0, earthquake: 0, goldRush: 0, frenzy: 0, iceAge: 0, lightningStorm: 0, noCooldown: 0, titanMode: 0, vampire: 0, enemySlow: 0, mTick: 0, eTick: 0, iTick: 0, lTick: 0, vTick: 0, sTick: 0 };
  // Equipo al que favorece cada evento del mapa (el del regalo); sin dato, el del jugador
  const eventSide = {};
  const side = (k) => eventSide[k] || player?.team || "blue";
  // Un héroe de ese equipo firma el daño del evento, así golpea al equipo contrario
  const champ = (team) => heroes.find((h) => h.team === team && h.alive) ?? heroes.find((h) => h.team === team) ?? player;
  function resetMapEvents() {
    for (const k in mapEvents) mapEvents[k] = 0;
    for (const k in eventSide) delete eventSide[k];
    for (const h of heroes) h.obj?.scale?.setScalar(1);
    eventsEl.innerHTML = "";
    ttFeed.length = 0;
    ttOvFeed.innerHTML = "";
    ttOvActive.innerHTML = `<div class="empty">Sin eventos activos</div>`;
  }
  function drawMapEvents() {
    const tags = [];
    if (mapEvents.meteorRain > 0) tags.push(`☄️ Meteoritos ${Math.ceil(mapEvents.meteorRain)}s`);
    if (mapEvents.earthquake > 0) tags.push(`🌋 Terremoto ${Math.ceil(mapEvents.earthquake)}s`);
    if (mapEvents.goldRush > 0) tags.push(`🪙 Fiebre de Oro ${Math.ceil(mapEvents.goldRush)}s`);
    if (mapEvents.frenzy > 0) tags.push(`⚡ Furia ${Math.ceil(mapEvents.frenzy)}s`);
    if (mapEvents.iceAge > 0) tags.push(`❄️ Edad de Hielo ${Math.ceil(mapEvents.iceAge)}s`);
    if (mapEvents.lightningStorm > 0) tags.push(`🌩️ Tormenta ${Math.ceil(mapEvents.lightningStorm)}s`);
    if (mapEvents.noCooldown > 0) tags.push(`⏳ Sin Cooldown ${Math.ceil(mapEvents.noCooldown)}s`);
    if (mapEvents.titanMode > 0) tags.push(`👑 Titán ${Math.ceil(mapEvents.titanMode)}s`);
    if (mapEvents.vampire > 0) tags.push(`🧛 Vampiro ${Math.ceil(mapEvents.vampire)}s`);
    if (mapEvents.enemySlow > 0) tags.push(`🐌 Pantano ${Math.ceil(mapEvents.enemySlow)}s`);
    const html = tags.map((x) => `<i>${x}</i>`).join("");
    if (eventsEl.innerHTML !== html) eventsEl.innerHTML = html;
  }
  function updateMapEvents(delta) {
    if (mapEvents.meteorRain > 0) {
      mapEvents.meteorRain = Math.max(0, mapEvents.meteorRain - delta);
      mapEvents.mTick -= delta;
      if (mapEvents.mTick <= 0 && scenery) {
        mapEvents.mTick = 1.1;
        const lane = scenery.lanes[Math.floor(Math.random() * scenery.lanes.length)];
        const at = keepInside(pointAt(lane, Math.random() * lane.length).add(new THREE.Vector3((Math.random() - 0.5) * 14, 0, (Math.random() - 0.5) * 14)));
        const mesh = new THREE.Mesh(new THREE.CircleGeometry(3.2, 32), new THREE.MeshBasicMaterial({ color: "#ff6a2a", transparent: true, opacity: 0.42, depthWrite: false }));
        mesh.rotation.x = -Math.PI / 2;
        mesh.position.set(at.x, 0.07, at.z);
        scene.add(mesh);
        zones.push({ at, s: { radius: 3.2, stun: 0.5, color: "#ff6a2a" }, t: 0, delay: 0.85, mesh, from: champ(side("meteorRain")), damage: ttConfig.meteorRain.val });
        // Cae el meteorito: la hoja pasa por la caída, el impacto y el humo
        sheetFx("mapa-meteorito", at.clone().setY(1.6), 8, { dur: 1.5 });
      }
    }
    if (mapEvents.earthquake > 0) {
      mapEvents.earthquake = Math.max(0, mapEvents.earthquake - delta);
      mapEvents.eTick -= delta;
      if (mapEvents.eTick <= 0) {
        mapEvents.eTick = 3;
        shake(0.6);
        cueAt(camLook, "slam");
        for (const u of units) {
          if (!u.alive || u.kind === "tower" || u.kind === "core") continue;
          if (u.team !== side("earthquake")) {
            u.slow = Math.max(u.slow ?? 0, 1.5);
            damage(u, ttConfig.earthquake.val, { from: champ(side("earthquake")) });
          }
        }
        if (player) ring(player.obj.position, 8, "#ff9a4d", 0.7);
        // Grietas y rocas junto a los enemigos cercanos y alrededor del jugador
        if (player) sheetFx("mapa-terremoto", player.obj.position.clone().setY(0.15), 9, { dur: 1.3, ground: true });
        for (const u of units) {
          if (u.alive && u.kind === "hero" && u.team !== side("earthquake")) sheetFx("mapa-terremoto", u.obj.position.clone().setY(0.15), 6, { dur: 1.1, ground: true });
        }
      }
    }
    if (mapEvents.goldRush > 0) {
      mapEvents.goldRush = Math.max(0, mapEvents.goldRush - delta);
      for (const h of heroes) if (h.alive && h.team === side("goldRush")) h.gold += ttConfig.goldRush.val * delta;
    }
    if (mapEvents.frenzy > 0) {
      mapEvents.frenzy = Math.max(0, mapEvents.frenzy - delta);
      for (const h of heroes) if (h.alive && h.team === side("frenzy")) h.haste = Math.max(h.haste, 0.5);
    }
    if (mapEvents.iceAge > 0) {
      mapEvents.iceAge = Math.max(0, mapEvents.iceAge - delta);
      mapEvents.iTick -= delta;
      if (mapEvents.iTick <= 0) {
        mapEvents.iTick = 2.8;
        cueAt(camLook, "hit");
        for (const u of units) {
          if (!u.alive || u.kind === "tower" || u.kind === "core") continue;
          if (u.team !== side("iceAge")) {
            u.slow = Math.max(u.slow ?? 0, 2.2);
            u.stun = Math.max(u.stun ?? 0, 0.65);
            if (u.kind === "hero") {
              ring(u.obj.position, 2.4, "#8be8ff", 0.6);
              sheetFx("mapa-hielo", u.obj.position.clone().setY(0.9), 4.5, { dur: 1.0 });
            }
          }
        }
      }
    }
    if (mapEvents.lightningStorm > 0) {
      mapEvents.lightningStorm = Math.max(0, mapEvents.lightningStorm - delta);
      mapEvents.lTick -= delta;
      if (mapEvents.lTick <= 0) {
        mapEvents.lTick = 2.0;
        const targets = [...units].filter((u) => u.alive && u.team !== side("lightningStorm") && (u.kind === "hero" || u.kind === "minion"));
        const target = targets.length ? targets[Math.floor(Math.random() * targets.length)] : null;
        if (target) {
          const at = target.obj.position.clone().setY(0);
          const mesh = new THREE.Mesh(new THREE.CircleGeometry(2.6, 28), new THREE.MeshBasicMaterial({ color: "#78e8ff", transparent: true, opacity: 0.55, depthWrite: false }));
          mesh.rotation.x = -Math.PI / 2;
          mesh.position.set(at.x, 0.08, at.z);
          scene.add(mesh);
          zones.push({ at, s: { radius: 2.6, stun: 0.6, color: "#78e8ff" }, t: 0, delay: 0.45, mesh, from: champ(side("lightningStorm")), damage: ttConfig.lightningStorm.val });
          sheetFx("mapa-rayo", at.clone().setY(2.2), 7, { dur: 0.9 });
        }
      }
    }
    if (mapEvents.noCooldown > 0) {
      mapEvents.noCooldown = Math.max(0, mapEvents.noCooldown - delta);
      for (const h of heroes) if (h.alive && h.team === side("noCooldown")) {
        h.cd.s1 = h.cd.s2 = h.cd.s3 = 0;
        h.mana = h.maxMana;
      }
    }
    if (mapEvents.titanMode > 0) {
      mapEvents.titanMode = Math.max(0, mapEvents.titanMode - delta);
      const scl = mapEvents.titanMode > 0 ? 1.32 : 1;
      for (const h of heroes) if (h.team === side("titanMode")) {
        h.obj?.scale?.setScalar(scl);
        if (mapEvents.titanMode > 0 && h.alive) {
          h.buffs.red = Math.max(h.buffs.red ?? 0, 1);
          h.buffs.blue = Math.max(h.buffs.blue ?? 0, 1);
          h.haste = Math.max(h.haste ?? 0, 0.4);
        }
      }
    }
    if (mapEvents.vampire > 0) {
      mapEvents.vampire = Math.max(0, mapEvents.vampire - delta);
      mapEvents.vTick -= delta;
      if (mapEvents.vTick <= 0) {
        mapEvents.vTick = 1.2;
        for (const h of heroes) {
          if (!h.alive || h.team !== side("vampire")) continue;
          let drained = 0;
          for (const u of units) {
            if (!u.alive || u.team === h.team || u.kind === "tower" || u.kind === "core") continue;
            if (u.obj.position.distanceTo(h.obj.position) <= 8) {
              damage(u, ttConfig.vampire.val, { from: h });
              drained += Math.round(ttConfig.vampire.val * 0.78);
            }
          }
          if (drained > 0) {
            h.hp = Math.min(h.maxHp, h.hp + drained);
            ring(h.obj.position, 2.2, "#c66bff", 0.5);
          }
        }
      }
    }
    if (mapEvents.enemySlow > 0) {
      mapEvents.enemySlow = Math.max(0, mapEvents.enemySlow - delta);
      // Charcos de pantano bajo los héroes enemigos
      mapEvents.sTick -= delta;
      if (mapEvents.sTick <= 0) {
        mapEvents.sTick = 1.6;
        for (const u of units) {
          if (u.alive && u.kind === "hero" && u.team !== side("enemySlow")) sheetFx("mapa-pantano", u.obj.position.clone().setY(0.15), 5, { dur: 1.6, ground: true });
        }
      }
      for (const u of units) {
        if (!u.alive || u.kind === "tower" || u.kind === "core") continue;
        if (u.team !== side("enemySlow")) u.slow = Math.max(u.slow ?? 0, 0.5);
      }
    }
  }
  function handleTikTokEvent(ev) {
    if (!match || !scenery || ended) return;
    const cfg = ttConfig[ev.type];
    const allyTeam = player?.team || "blue";
    const enemyTeam = allyTeam === "blue" ? "red" : "blue";
    const rawTeam = ev.team || cfg?.team || allyTeam;
    const team = rawTeam === "enemy" ? enemyTeam : rawTeam === "ally" ? allyTeam : rawTeam;
    const dur = ev.dur ?? cfg?.dur;
    const val = cfg?.val;
    if (ev.type !== "mysteryBox") pushTtFeed(ev, team, TT_DEFAULTS[ev.type]?.label || ev.gift || ev.type);
    if (ev.type === "minions") {
      say(`🎵 @${ev.user}: ¡Refuerzos para ${team === "blue" ? "Azul" : "Rojo"}!`, 2.2);
      if (isHost) {
        const lane = scenery.lanes[Math.floor(Math.random() * scenery.lanes.length)];
        const count = Math.max(1, val || 3);
        for (let i = 0; i < count; i++) {
          const off = (i - (count - 1) / 2) * 1.3;
          const s = team === "blue" ? 7 + i * 0.8 : lane.length - 7 - i * 0.8;
          spawnMinionUnit(team, lane, s, off);
        }
      }
    } else if (ev.type === "heal") {
      say(`🎵 @${ev.user} curó al equipo`, 2.2);
      if (isHost) {
        for (const h of heroes) {
          if (h.alive && h.team === team) {
            h.hp = Math.min(h.maxHp, h.hp + h.maxHp * ((val || 25) / 100));
            ring(h.obj.position, 2, "#7dff8a", 0.6);
          }
        }
      }
    } else if (ev.type === "like") {
      const g = val || 15;
      say(`🎵 +25 likes de @${ev.user} (+${g} oro)`, 2);
      if (isHost) {
        for (const h of heroes) if (h.alive && h.team === team) giveGold(h, g, h.obj.position);
      }
    } else if (ev.type === "buff") {
      const d = dur || 20;
      say(`🎁 @${ev.user} envió ${ev.gift} (¡Buff ${d}s!)`, 2.5);
      if (isHost) {
        for (const h of heroes) if (h.alive && h.team === team) {
          h.buffs.red = Math.max(h.buffs.red ?? 0, d);
          h.buffs.blue = Math.max(h.buffs.blue ?? 0, d);
          ring(h.obj.position, 2.2, GOLD, 0.7);
        }
      }
    } else if (ev.type === "turtle" || ev.type === "boss") {
      saySpoken(`🎁 @${ev.user} envió ${ev.gift} (¡Jefe ${team === "blue" ? "Azul" : "Rojo"}!)`, 3, "¡Jefe invocado!", "Boss summoned!");
      if (isHost) spawnSummon(ev.type, team);
    } else if (ev.type === "meteorRain") {
      mapEvents.meteorRain = Math.max(mapEvents.meteorRain, dur || 120);
      eventSide.meteorRain = team;
      saySpoken(`☄️ @${ev.user} (${ev.gift}): ¡LLUVIA DE METEORITOS (${dur || 120}s)!`, 3.5, "¡Lluvia de meteoritos!", "Meteor shower!");
    } else if (ev.type === "earthquake") {
      mapEvents.earthquake = Math.max(mapEvents.earthquake, dur || 60);
      eventSide.earthquake = team;
      saySpoken(`🌋 @${ev.user} (${ev.gift}): ¡TERREMOTO EN EL MAPA (${dur || 60}s)!`, 3.5, "¡Terremoto!", "Earthquake!");
    } else if (ev.type === "goldRush") {
      mapEvents.goldRush = Math.max(mapEvents.goldRush, dur || 45);
      eventSide.goldRush = team;
      saySpoken(`🪙 @${ev.user} (${ev.gift}): ¡FIEBRE DE ORO (${dur || 45}s)!`, 3, "¡Fiebre de oro!", "Gold rush!");
    } else if (ev.type === "frenzy") {
      mapEvents.frenzy = Math.max(mapEvents.frenzy, dur || 45);
      eventSide.frenzy = team;
      saySpoken(`⚡ @${ev.user} (${ev.gift}): ¡FURIA DE VELOCIDAD (${dur || 45}s)!`, 3, "¡Furia de velocidad!", "Fury activated!");
    } else if (ev.type === "iceAge") {
      mapEvents.iceAge = Math.max(mapEvents.iceAge, dur || 30);
      eventSide.iceAge = team;
      saySpoken(`❄️ @${ev.user} (${ev.gift || "Hielo"}): ¡EDAD DE HIELO (${dur || 30}s)!`, 3, "¡Edad de hielo!", "Ice age!");
    } else if (ev.type === "lightningStorm") {
      mapEvents.lightningStorm = Math.max(mapEvents.lightningStorm, dur || 35);
      eventSide.lightningStorm = team;
      saySpoken(`🌩️ @${ev.user} (${ev.gift || "Tormenta"}): ¡TORMENTA ELÉCTRICA (${dur || 35}s)!`, 3, "¡Tormenta eléctrica!", "Lightning storm!");
    } else if (ev.type === "shieldWall") {
      saySpoken(`🛡️ @${ev.user} (${ev.gift || "Escudo"}): ¡ESCUDO DIVINO!`, 2.8, "¡Escudo divino!", "Divine shield!");
      if (isHost) {
        for (const h of heroes) if (h.alive && h.team === team) {
          h.shield = Math.max(h.shield || 0, val || 450);
          h.shieldTime = Math.max(h.shieldTime || 0, dur || 25);
          ring(h.obj.position, 2.5, "#6ad7ff", 0.7);
        }
      }
    } else if (ev.type === "noCooldown") {
      mapEvents.noCooldown = Math.max(mapEvents.noCooldown, dur || 20);
      eventSide.noCooldown = team;
      saySpoken(`⏳ @${ev.user} (${ev.gift || "Reloj"}): ¡PODERES SIN ENFRIAMIENTO (${dur || 20}s)!`, 3, "¡Poder ilimitado!", "Unlimited power!");
    } else if (ev.type === "xpBoost") {
      saySpoken(`⭐ @${ev.user} (${ev.gift || "Estrella"}): ¡LLUVIA DE EXPERIENCIA!`, 2.8, "¡Lluvia de experiencia!", "Experience boost!");
      if (isHost) {
        for (const h of heroes) if (h.team === team) {
          gainXp(h, val || 350);
          ring(h.obj.position, 2.3, GOLD, 0.7);
        }
      }
    } else if (ev.type === "titanMode") {
      const d = dur || 30;
      mapEvents.titanMode = Math.max(mapEvents.titanMode, d);
      eventSide.titanMode = team;
      saySpoken(`👑 @${ev.user} (${ev.gift || "Corona"}): ¡MODO TITÁN ACTIVADO (${d}s)!`, 3, "¡Modo titán!", "Titan mode!");
      if (isHost) {
        for (const h of heroes) if (h.alive && h.team === team) {
          h.hp = Math.min(h.maxHp, h.hp + h.maxHp * 0.35);
          h.shield = Math.max(h.shield || 0, val || 350);
          h.shieldTime = Math.max(h.shieldTime || 0, d);
          ring(h.obj.position, 3, GOLD, 0.8);
        }
      }
    } else if (ev.type === "reviveAll") {
      saySpoken(`👼 @${ev.user} (${ev.gift || "Fénix"}): ¡RESURRECCIÓN DEL EQUIPO!`, 3, "¡Equipo resucitado!", "Team resurrected!");
      if (isHost) {
        for (const h of heroes) if (h.team === team) {
          if (!h.alive) h.respawn = 0.05;
          else h.hp = Math.min(h.maxHp, h.hp + h.maxHp * 0.35);
          ring(h.obj.position, 2.5, "#fff2a6", 0.7);
        }
      }
    } else if (ev.type === "vampire") {
      mapEvents.vampire = Math.max(mapEvents.vampire, dur || 30);
      eventSide.vampire = team;
      saySpoken(`🧛 @${ev.user} (${ev.gift || "Murciélago"}): ¡ROBO DE VIDA ACTIVO (${dur || 30}s)!`, 3, "¡Robo de vida!", "Vampire mode!");
    } else if (ev.type === "chaosWave") {
      const label = team === "blue" ? "AZUL" : "ROJA";
      saySpoken(`⚔️ @${ev.user} (${ev.gift || "Ejército"}): ¡MEGA OLEADA ${label} EN LOS 3 CARRILES!`, 3, team === allyTeam ? "¡Llega una mega oleada aliada!" : "¡Cuidado, mega oleada enemiga!", team === allyTeam ? "Mega wave incoming!" : "Enemy mega wave incoming!");
      if (isHost) {
        const cnt = Math.max(1, val || 4);
        for (const lane of scenery.lanes) {
          for (let i = 0; i < cnt; i++) {
            const off = (i - (cnt - 1) / 2) * 1.25;
            const s = team === "blue" ? 7 + i * 0.8 : lane.length - 7 - i * 0.8;
            spawnMinionUnit(team, lane, s, off);
          }
        }
      }
    } else if (ev.type === "nuke") {
      saySpoken(`💣 @${ev.user} (${ev.gift || "Bomba"}): ¡MEGA BOMBARDEO ENEMIGO!`, 3, "¡Bombardeo en camino!", "Bombardment incoming!");
      if (isHost) {
        shake(0.8);
        const enemies = heroes.filter((h) => h.alive && h.team !== team);
        for (const e of enemies) {
          const at = e.obj.position.clone().setY(0);
          const mesh = new THREE.Mesh(new THREE.CircleGeometry(4.2, 32), new THREE.MeshBasicMaterial({ color: "#ff3d5a", transparent: true, opacity: 0.55, depthWrite: false }));
          mesh.rotation.x = -Math.PI / 2;
          mesh.position.set(at.x, 0.08, at.z);
          scene.add(mesh);
          zones.push({ at, s: { radius: 4.2, stun: 1.0, color: "#ff3d5a" }, t: 0, delay: 0.75, mesh, from: champ(team), damage: val || 320 });
          sheetFx("mapa-bombardeo", at.clone().setY(1.8), 11, { dur: 1.8 });
        }
      }
    } else if (ev.type === "enemySlow") {
      mapEvents.enemySlow = Math.max(mapEvents.enemySlow, dur || 25);
      eventSide.enemySlow = team;
      saySpoken(`🐌 @${ev.user} (${ev.gift || "Pantano"}): ¡PANTANO ENEMIGO (${dur || 25}s)!`, 3, "¡Enemigos atrapados en el pantano!", "Enemies slowed!");
    } else if (ev.type === "megaGold") {
      const g = val || 250;
      saySpoken(`💰 @${ev.user}: ¡+${g} Oro al equipo!`, 2.8, "¡Lluvia de oro!", "Gold shower!");
      if (isHost) {
        for (const h of heroes) if (h.team === team) {
          giveGold(h, g, h.obj.position);
          ring(h.obj.position, 2.2, GOLD, 0.7);
        }
      }
    } else if (ev.type === "mysteryBox") {
      const pool = ["meteorRain", "earthquake", "iceAge", "lightningStorm", "titanMode", "vampire", "nuke", "megaGold", "noCooldown"];
      const pick = pool[Math.floor(Math.random() * pool.length)];
      say(`🎁 @${ev.user}: ¡CAJA MISTERIOSA!`, 2);
      handleTikTokEvent({ ...ev, type: pick, gift: "Caja Misteriosa" });
    }
  }

  function buildNetState() {
    return {
      t: Number(match.time.toFixed(2)),
      k: match.kills,
      win: ended ? (!cores.red?.alive ? "blue" : "red") : null,
      h: heroes.map((h) => ({
        x: Number(h.obj.position.x.toFixed(2)),
        y: Number(h.obj.position.y.toFixed(2)),
        z: Number(h.obj.position.z.toFixed(2)),
        ry: Number(h.obj.rotation.y.toFixed(2)),
        hp: Math.round(h.hp),
        mhp: Math.round(h.maxHp),
        mp: Math.round(h.mana),
        lv: h.level,
        xp: Math.round(h.xp),
        g: Math.round(h.gold),
        k: h.kills,
        d: h.deaths,
        a: h.assists,
        cs: h.cs || 0,
        ow: [...h.owned],
        al: h.alive ? 1 : 0,
        rs: Number(Math.max(0, h.respawn).toFixed(1)),
        sl: h.skillLvls,
        sp: h.skillPts,
        sc: Number(Math.max(0, h.spellCd).toFixed(1)),
        spId: h.spell,
        cd: [Number(h.cd.s1.toFixed(1)), Number(h.cd.s2.toFixed(1)), Number(h.cd.s3.toFixed(1))],
        rc: h.recall ? Number(h.recall.left.toFixed(1)) : 0,
        mv: h.netMoving ? 1 : 0,
      })),
      m: minions.filter((m) => m.alive).map((m) => ({
        id: m.id,
        tm: m.team === "blue" ? 0 : 1,
        x: Number(m.obj.position.x.toFixed(2)),
        z: Number(m.obj.position.z.toFixed(2)),
        ry: Number(m.obj.rotation.y.toFixed(2)),
        hp: Math.round(m.hp),
        mhp: Math.round(m.maxHp),
        mv: m.netMoving ? 1 : 0,
        ak: (m.netAtk || 0) > 0.2 ? 1 : 0,
      })),
      st: [...units]
        .filter((u) => u.kind === "tower" || u.kind === "core")
        .map((u) => ({ hp: Math.round(u.hp), al: u.alive ? 1 : 0 })),
    };
  }
  function applyNetState(snap) {
    if (!match || !snap) return;
    if (snap.t < match.time - 0.5) return;
    const dt = Math.max(0.03, Math.min(0.2, snap.t - (match.time || snap.t) || 0.05));
    match.time = snap.t;
    match.kills = snap.k;
    if (snap.win && !ended) finish(snap.win === player?.team);
    snap.h?.forEach((sh, i) => {
      const h = heroes[i];
      if (!h) return;
      if (!h.netPos) h.netPos = new THREE.Vector3(sh.x, sh.y, sh.z);
      else {
        if (!h.netVel) h.netVel = new THREE.Vector3();
        h.netVel.set((sh.x - h.netPos.x) / dt, 0, (sh.z - h.netPos.z) / dt);
        if (h.netVel.lengthSq() > 144) h.netVel.set(0, 0, 0);
        h.netPos.set(sh.x, sh.y, sh.z);
      }
      h.netExtrap = 0;
      h.netRot = sh.ry;
      if (h.obj.position.distanceToSquared(h.netPos) > 64) h.obj.position.copy(h.netPos);
      const wasAlive = h.alive;
      h.alive = !!sh.al;
      h.hp = sh.hp;
      h.maxHp = sh.mhp;
      h.mana = sh.mp;
      h.level = sh.lv;
      h.xp = sh.xp;
      h.gold = sh.g;
      h.kills = sh.k;
      h.deaths = sh.d;
      h.assists = sh.a;
      h.cs = sh.cs ?? 0;
      if (Array.isArray(sh.ow)) h.owned = new Set(sh.ow);
      h.respawn = sh.rs;
      h.skillLvls = sh.sl;
      h.skillPts = sh.sp;
      if (sh.sc != null) h.spellCd = sh.sc;
      if (sh.spId) h.spell = sh.spId;
      h.cd.s1 = sh.cd[0];
      h.cd.s2 = sh.cd[1];
      h.cd.s3 = sh.cd[2];
      h.recall = sh.rc > 0 ? { left: sh.rc } : null;
      h.netMoving = !!sh.mv;
      if (wasAlive && !h.alive) {
        h.bar.style.display = "none";
        h.anim.once(h.def.anims.dead, 1.2, { lock: true });
      } else if (!wasAlive && h.alive) {
        revive(h);
        if (h === player) clearCameraOverride();
      }
      if (h.alive && h !== player) {
        const movingNow = h.netMoving || (h.netVel && h.netVel.lengthSq() > 0.25);
        h.anim.base(movingNow ? h.def.anims.run : h.def.anims.idle);
      }
    });
    const structs = [...units].filter((u) => u.kind === "tower" || u.kind === "core");
    snap.st?.forEach((st, i) => {
      const u = structs[i];
      if (!u) return;
      u.hp = st.hp;
      if (u.alive && !st.al) die(u, null);
    });
    const seen = new Set();
    for (const sm of snap.m ?? []) {
      seen.add(sm.id);
      let m = minions.find((x) => x.id === sm.id);
      if (!m) {
        const team = sm.tm === 0 ? "blue" : "red";
        m = { id: sm.id, kind: "minion", team, radius: 0.4, maxHp: sm.mhp, hp: sm.hp, alive: true, gone: 0 };
        m.obj = buildMinion(team, m);
        m.obj.position.set(sm.x, 0, sm.z);
        m.obj.rotation.y = sm.ry;
        scene.add(m.obj);
        addUnit(m);
        makeBar(m, `${team} mini`, "");
        m.lift = 1.8;
        minions.push(m);
      }
      m.hp = sm.hp;
      m.maxHp = sm.mhp;
      if (!m.netPos) m.netPos = new THREE.Vector3(sm.x, 0, sm.z);
      else {
        if (!m.netVel) m.netVel = new THREE.Vector3();
        m.netVel.set((sm.x - m.netPos.x) / dt, 0, (sm.z - m.netPos.z) / dt);
        if (m.netVel.lengthSq() > 64) m.netVel.set(0, 0, 0);
        m.netPos.set(sm.x, 0, sm.z);
      }
      m.netExtrap = 0;
      m.netRot = sm.ry;
      m.netMoving = !!sm.mv;
      if (sm.ak && !m._wasAk) m.anim.once("Left_Slash", 0.6);
      m._wasAk = !!sm.ak;
      m.anim.base(m.netMoving || (m.netVel && m.netVel.lengthSq() > 0.15) ? "Spear_Walk_inplace" : "Idle_02");
    }
    for (let i = minions.length - 1; i >= 0; i--) {
      const m = minions[i];
      if (!seen.has(m.id)) {
        m.anim.dispose();
        removeUnit(m);
        scene.remove(m.obj);
        minions.splice(i, 1);
      }
    }
  }

  const api = {
    update(delta) {
      delta = Math.min(delta, 0.05);
      notices.update(delta);
      if (!match || !player || !scenery) return;
      if (ended || flow.state !== "playing") {
        for (const h of heroes) h.anim.update(delta);
        placeCamera(delta);
        return;
      }
      if (!isHost && net) {
        const stick = input.vector();
        const move = SCREEN_RIGHT.clone().multiplyScalar(stick.x).addScaledVector(SCREEN_UP, stick.y);
        const localMoving = player.alive && move.lengthSq() > 0.0001 && !player.recall && player.stun <= 0;
        if (localMoving) {
          clearMoveOrder();
          const dir = steer(player.obj.position, move);
          player.obj.position.addScaledVector(dir, speedOf(player) * Math.min(1, move.length()) * delta);
          keepInside(player.obj.position);
          faceTo(player.obj, dir, delta);
          player.anim.base(player.def.anims.run);
        } else if (player.alive && moveTarget && !player.recall && player.stun <= 0) {
          const to = flat(moveTarget.clone().sub(player.obj.position));
          const dist = to.length();
          if (dist > 0.45) {
            const dir = steer(player.obj.position, to);
            player.obj.position.addScaledVector(dir, Math.min(dist, speedOf(player) * delta));
            keepInside(player.obj.position);
            faceTo(player.obj, dir, delta, 8);
            player.anim.base(player.def.anims.run);
          } else {
            clearMoveOrder();
            player.anim.base(player.def.anims.idle);
          }
        } else if (player.alive) {
          player.anim.base(player.netMoving ? player.def.anims.run : player.def.anims.idle);
        }
        const lerpAngle = (obj, target) => {
          const diff = Math.atan2(Math.sin(target - obj.rotation.y), Math.cos(target - obj.rotation.y));
          obj.rotation.y += diff * Math.min(1, delta * 14);
        };
        for (const h of heroes) {
          h.anim.update(delta);
          if (h === player) {
            if (h.netPos) {
              const distSq = h.obj.position.distanceToSquared(h.netPos);
              if (distSq > 49) h.obj.position.copy(h.netPos);
              else if (!localMoving && !moveTarget && distSq > 0.25) h.obj.position.lerp(h.netPos, Math.min(1, delta * 5));
              else if (distSq > 16) h.obj.position.lerp(h.netPos, Math.min(1, delta * 2.5));
            }
          } else {
            if (h.netPos) {
              h.netExtrap = (h.netExtrap || 0) + delta;
              if (h.netVel && h.alive && h.netExtrap < 0.16) h.netPos.addScaledVector(h.netVel, delta);
              h.obj.position.lerp(h.netPos, Math.min(1, delta * 10));
            }
            if (h.netRot != null) lerpAngle(h.obj, h.netRot);
          }
        }
        for (const m of minions) {
          m.anim.update(delta);
          if (m.netPos) {
            m.netExtrap = (m.netExtrap || 0) + delta;
            if (m.netVel && m.netExtrap < 0.16) m.netPos.addScaledVector(m.netVel, delta);
            m.obj.position.lerp(m.netPos, Math.min(1, delta * 10));
          }
          if (m.netRot != null) lerpAngle(m.obj, m.netRot);
        }
        if (input.pressed("shop")) toggleShop();
        if (input.pressed("follow")) toggleNearestAllyCamera();
        if (input.pressed("recall")) net.sendInput({ recall: true });
        if (input.pressed("skill1")) net.sendInput({ cast: 0 });
        else if (input.pressed("skill2")) net.sendInput({ cast: 1 });
        else if (input.pressed("skill3")) net.sendInput({ cast: 2 });
        if (!player.alive) {
          const stick = input.vector();
          const pan = SCREEN_RIGHT.clone().multiplyScalar(stick.x).addScaledVector(SCREEN_UP, stick.y);
          if (pan.lengthSq() > 0.0001) {
            if (camFollow) camFollow = null;
            if (!camFree) camFree = camLook.clone().setY(0);
            camFree.addScaledVector(pan.clone().normalize(), 24 * Math.min(1, pan.length()) * delta);
            clampToMap(scenery?.mode ?? "classic", camFree);
          }
          deadText.style.display = "block";
          deadText.textContent = `${t("game.dead", { n: Math.ceil(Math.max(player.respawn, 0)) })} · WASD / minimapa: mover cámara · Clic en aliado: seguir cámara`;
        } else {
          deadText.style.display = "none";
          netSendTimer += delta;
          const sx = Number(stick.x.toFixed(2));
          const sy = Number(stick.y.toFixed(2));
          const atk = input.down("attack");
          const changed = sx !== api._lx || sy !== api._ly || atk !== api._la;
          if (changed || (netSendTimer >= (sx || sy || atk ? 0.045 : 0.15))) {
            netSendTimer = 0;
            api._lx = sx;
            api._ly = sy;
            api._la = atk;
            net.sendInput({ stick: { x: sx, y: sy }, attack: atk });
          }
        }
        if (Math.floor(player.gold) !== shopGold) {
          shopGold = Math.floor(player.gold);
          goldBtn.children[1].textContent = shopGold;
          if (shop.classList.contains("open")) refreshShop();
        }
      } else {
      match.time += delta;

      /* oro y tienda */
      for (const h of heroes) h.gold += tuning.get("gold.perSecond") * delta;
      if (Math.floor(player.gold) !== shopGold) {
        shopGold = Math.floor(player.gold);
        goldBtn.children[1].textContent = shopGold;
        if (shop.classList.contains("open")) refreshShop();
      }
      if (input.pressed("shop")) toggleShop();

      /* oleadas */
      waveTimer -= delta;
      if (waveTimer <= 0) {
        waveTimer = tuning.get("wave.every");
        spawnWave();
        say(t("game.wave"), 2);
        sound.cue("wave");
      }
      for (let i = minions.length - 1; i >= 0; i--) {
        const m = minions[i];
        if (updateMinion(m, delta)) {
          m.anim.dispose();
          removeUnit(m);
          scene.remove(m.obj);
          minions.splice(i, 1);
        }
      }

      for (const m of monsters) updateMonster(m, delta);
      updateSummons(delta);
      updateMapEvents(delta);
      for (let i = revitalizeZones.length - 1; i >= 0; i--) {
        const z = revitalizeZones[i];
        z.left -= delta;
        z.tick -= delta;
        if (z.tick <= 0) {
          z.tick = 0.5;
          ring(z.pos, 4.0, "#7dff8a", 0.5);
          for (const h of heroes) if (h.alive && h.team === z.team && h.obj.position.distanceTo(z.pos) <= 4.3) h.hp = Math.min(h.maxHp, h.hp + z.rate * 0.5);
        }
        if (z.left <= 0) revitalizeZones.splice(i, 1);
      }

      /* héroes */
      for (const h of heroes) updateHero(h, delta);
      drawBuffs();
      if (!player.alive) {
        deadText.style.display = "block";
        deadText.textContent = `${t("game.dead", { n: Math.ceil(Math.max(player.respawn, 0)) })} · WASD / minimapa: mover cámara · Clic en aliado: seguir cámara`;
      } else deadText.style.display = "none";

      /* demás unidades y empujes para que no se atraviesen */
      for (const u of units) {
        u.stun = Math.max(0, u.stun - delta);
        u.slow = Math.max(0, u.slow - delta);
        u.flash = Math.max(0, u.flash - delta);
        if (u.kind === "tower" || u.kind === "core") u.update?.(delta);
        if (!u.alive || u.kind === "tower" || u.kind === "core" || u.kind === "monster" || u.kind === "summon" || u.act) continue;
        for (const o of units) {
          if (o === u || !o.alive) continue;
          if (isHero(u) && o.kind === "minion" && o.team === u.team) continue;
          const d = u.obj.position.clone().sub(o.obj.position).setY(0);
          const min = u.radius + o.radius;
          const len = d.length();
          if (len < min) {
            if (len < 1e-4) d.set(Math.random() - 0.5, 0, Math.random() - 0.5);
            // De frente contra una estructura: desliza hacia un lado para no quedarse pegado.
            if ((o.kind === "tower" || o.kind === "core") && Math.abs(d.x) < 0.3) d.x += u.obj.position.x >= o.obj.position.x ? 0.6 : -0.6;
            u.obj.position.addScaledVector(d.normalize(), (min - Math.max(len, 0)) * (o.kind === "tower" || o.kind === "core" ? 1 : 0.5));
          }
        }
      }

      updateProjectiles(delta);

      /* efectos */
      for (let i = fx.length - 1; i >= 0; i--) {
        const f = fx[i];
        f.life -= delta;
        const k = 1 - f.life / f.max;
        f.mesh.scale.setScalar(0.4 + k * 0.8);
        f.mesh.material.opacity = Math.max(0, 1 - k);
        if (f.life <= 0) {
          scene.remove(f.mesh);
          f.mesh.geometry.dispose();
          f.mesh.material.dispose();
          fx.splice(i, 1);
        }
      }
      if (net && isHost) {
        netSendTimer += delta;
        if (netSendTimer >= 0.05) {
          netSendTimer = 0;
          net.sendState(buildNetState());
        }
      }
      }

      updateHitFx(delta);
      placeCamera(delta);

      /* HUD */
      score.children[0].textContent = match.kills[player.team];
      score.children[1].textContent = fmtTime(match.time);
      score.children[2].textContent = match.kills[enemyTeam(player.team)];
      drawTeamAllies();
      drawMapEvents();
      drawTtOverlay();
      const kdaNums = kdaEl.querySelectorAll("b");
      kdaNums[0].textContent = player.kills;
      kdaNums[1].textContent = player.deaths;
      kdaNums[2].textContent = player.assists;
      drawBoard();
      if (goldBtn.querySelector("span")?.textContent !== String(Math.floor(player.gold))) {
        drawGold();
        if (shop.classList.contains("open")) refreshShop();
      }
      if (net) {
        const ms = net.ping;
        pingEl.style.display = "flex";
        pingEl.classList.toggle("mid", ms != null && ms >= 80 && ms <= 160);
        pingEl.classList.toggle("bad", ms != null && ms > 160);
        pingEl.lastElementChild.textContent = ms != null ? `${ms} ms` : "-- ms";
      } else {
        pingEl.style.display = "none";
      }
      drawMinimap();
      if (moveMarker.visible) {
        const pulse = 1 + Math.sin(match.time * 8) * 0.14;
        moveMarker.scale.setScalar(pulse);
      }
      for (const u of units) {
        if (!u.alive) continue;
        const s = toScreen(u.obj.position, u.lift ?? 2.5);
        u.bar.style.display = s.behind ? "none" : "";
        u.bar.style.left = `${s.x}px`;
        u.bar.style.top = `${s.y}px`;
        u.bar.querySelector("i").style.width = `${Math.max(0, (u.hp / u.maxHp) * 100)}%`;
        if (isHero(u)) {
          const [mp, xp] = u.bar.querySelectorAll("p i");
          mp.style.width = `${(u.mana / maxManaOf(u)) * 100}%`;
          xp.style.width = u.level >= MAX_LEVEL ? "100%" : `${(u.xp / xpToNext(u.level)) * 100}%`;
          const lv = u.bar.querySelector("s");
          if (lv.textContent !== String(u.level)) lv.textContent = u.level;
        }
      }
      // Botón y barra de volver a la base
      recallBtn.classList.toggle("on", !!player.recall);
      channel.style.display = player.recall ? "block" : "none";
      if (player.recall) {
        channel.firstChild.textContent = `Volviendo a la base… ${player.recall.left.toFixed(1)} s`;
        channel.lastChild.style.width = `${(1 - player.recall.left / RECALL_TIME) * 100}%`;
      }
      for (let i = numbers.length - 1; i >= 0; i--) {
        const n = numbers[i];
        n.life -= delta;
        n.pos.y += delta * 1.6;
        const s = toScreen(n.pos, 0);
        n.el.style.left = `${s.x}px`;
        n.el.style.top = `${s.y}px`;
        n.el.style.opacity = Math.min(1, n.life * 2.5);
        if (n.life <= 0) {
          n.el.remove();
          numbers.splice(i, 1);
        }
      }
      const max = { attack: intervalOf(player), skill1: cdOf(player, player.def.skills[0], 0), skill2: cdOf(player, player.def.skills[1], 1), skill3: cdOf(player, player.def.skills[2], 2) };
      const left = { attack: player.cd.attack, skill1: player.cd.s1, skill2: player.cd.s2, skill3: player.cd.s3 };
      const spObj = spellById(player.spell);
      const spFrac = player.spellCd > 0 ? Math.min(1, player.spellCd / spObj.cd) : 0;
      spellBtn.style.setProperty("--cd", spFrac);
      spellBtn.lastElementChild.textContent = player.spellCd > 0 ? Math.ceil(player.spellCd) : "";
      for (const s of SKILLS) {
        const l = left[s.action];
        const frac = l > 0 ? Math.min(1, l / max[s.action]) : 0;
        const label = s.atk || l <= 0 ? "" : Math.ceil(l);
        const sLvl = s.atk ? 0 : player.skillLvls[s.i];
        const noMana = !s.atk && sLvl > 0 && player.mana < manaCost(player, s.i);
        const canUp = !s.atk && canUpgradeSkill(player, s.i);
        for (const el of [skillEls[s.action], document.querySelector(`#touch .touch-button[data-action="${s.action}"]`)]) {
          if (!el) continue;
          el.classList.toggle("locked", !s.atk && sLvl <= 0);
          el.classList.toggle("nomana", noMana);
          el.style.setProperty("--cd", frac);
          let em = el.querySelector("em");
          if (!em) {
            em = document.createElement("em");
            el.append(em);
          }
          if (em.textContent !== String(label)) em.textContent = label;
          if (!s.atk) {
            const pips = el.querySelectorAll(".pips i");
            for (let k = 0; k < pips.length; k++) pips[k].classList.toggle("on", k < sLvl);
          }
        }
        if (!s.atk) {
          for (const up of [lvlUpEls[s.i], document.querySelector(`#touch .touch-buttons .lvlup[data-skill="${s.i}"]`)]) {
            if (up) up.style.display = canUp ? "grid" : "none";
          }
        }
      }
    },
    save() {
      if (!match || ended) return {};
      return {
        match: {
          lineup: match.lineup,
          time: match.time,
          kills: match.kills,
          waveTimer,
          player: player && { at: player.obj.position.toArray(), gold: player.gold, owned: [...player.owned], level: player.level, xp: player.xp, skillLvls: player.skillLvls, skillPts: player.skillPts, kills: player.kills, deaths: player.deaths, assists: player.assists },
        },
      };
    },
    dispose() {
      window.removeEventListener("pointerdown", onWorldPointerDown);
      window.removeEventListener("contextmenu", onContextMenu);
      scene.remove(moveMarker);
      moveMarker.geometry.dispose();
      moveMarker.material.dispose();
      notices.clear();
      unsubscribeNoticeSettings();
      sound.dispose();
      lobby.dispose();
      style.remove();
      hud.remove();
      for (const n of numbers) n.el.remove();
      for (const el of document.querySelectorAll("#touch .touch-button em")) el.remove();
      document.documentElement.classList.remove("lobby-on");
    },
  };
  // Prueba: avanza la simulación por código (sin depender de los fotogramas de la pestaña).
  globalThis.__moba.step = (seconds) => {
    for (let k = 0; k < seconds * 20; k++) api.update(0.05);
  };
  return api;
}

