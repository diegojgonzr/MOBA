// Mapas de Leyendas del Carril. Las bases están siempre en z = +46 (azul) y z = -46 (rojo); la
// cámara gira 45°, así que la azul queda abajo a la izquierda y la roja arriba a la derecha.
//   classic  1 carril central, 3v3
//   battle   3 carriles (superior, central, inferior) con jungla entre ellos, 5v5, sobre una isla
//            flotante: mitad azul de bosque y cristales, mitad roja volcánica, y un río en S que
//            cruza la otra diagonal y se traga el centro del carril central.
// Un carril es una línea quebrada de la base azul a la roja; las torres y las oleadas se colocan
// por la distancia recorrida a lo largo de ella.
import * as THREE from "three";

export const CORE_Z = 46;
// Terreno del mapa de 3 carriles: un rombo con estas medias diagonales (los carriles quedan dentro con margen)
export const FIELD = { x: 56, z: 60 };
const fieldK = (x, z) => Math.abs(x) / FIELD.x + Math.abs(z) / FIELD.z;

export const MODES = {
  classic: {
    id: "classic",
    name: "Clásico",
    desc: "1 carril · 3 contra 3",
    teamSize: 3,
    lanes: { mid: [[0, 46], [0, -46]] },
    // Puestos de los bots por rol (todos al centro)
    laneOf: () => "mid",
    minimapHalf: 40,
    // Torres de cada equipo: a qué parte del carril (desde su propio núcleo) y su nivel.
    towers: [
      { tier: 1, at: 0.33 },
      { tier: 2, at: 0.2 },
    ],
  },
  battle: {
    id: "battle",
    name: "Batalla",
    desc: "3 carriles · 5 contra 5",
    teamSize: 5,
    lanes: {
      top: [[0, 46], [-38, 8], [-38, -8], [0, -46]],
      mid: [[0, 46], [0, -46]],
      bot: [[0, 46], [38, 8], [38, -8], [0, -46]],
    },
    laneOf: (role) => ({ fighter: "top", mage: "mid", assassin: "mid", marksman: "bot", tank: "bot" })[role] ?? "mid",
    minimapHalf: 43,
    // Tres torres por carril: exterior (junto al río), interior y la de la base.
    towers: [
      { tier: 1, at: 0.37 },
      { tier: 2, at: 0.25 },
      { tier: 3, at: 0.13 },
    ],
  },
};
// Compatibilidad: las torres del modo clásico
export const TOWER_SPOTS = MODES.classic.towers;

// Río en S de esquina a esquina por la diagonal sin bases (z ≈ 0 en el mundo). Es estrecho en
// los extremos y se abre en una laguna en el centro, que se traga el carril central.
export const RIVER = { halfWidth: 3.6 };
export const riverZ = (x) => 5 * Math.sin((Math.PI * x) / 38);
export const riverHalf = (x) => RIVER.halfWidth + 4.6 * Math.exp(-((x / 9) ** 2));
/** Cuánto queda fuera del agua (negativo: dentro del río). */
export const riverDist = (x, z) => Math.abs(z - riverZ(x)) - riverHalf(x);
// Pozas en las curvas del río: el boss en la mitad roja (entre el carril superior y el central),
// la tortuga de cristal en la mitad azul (entre el central y el inferior).
export const BOSS_PIT = { x: -19, z: -5 };
export const TURTLE_PIT = { x: 19, z: 5 };
export const CAMPS = [
  { id: "blue-red", buff: "red", side: "blue", x: 14, z: 21 },
  { id: "blue-blue", buff: "blue", side: "blue", x: -14, z: 21 },
  { id: "red-red", buff: "red", side: "red", x: -14, z: -21 },
  { id: "red-blue", buff: "blue", side: "red", x: 14, z: -21 },
];

export function makeLane(id, points) {
  const pts = points.map(([x, z]) => new THREE.Vector3(x, 0, z));
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + pts[i].distanceTo(pts[i - 1]));
  return { id, pts, cum, length: cum[cum.length - 1] };
}
export function pointAt(lane, s, out = new THREE.Vector3()) {
  s = THREE.MathUtils.clamp(s, 0, lane.length);
  let i = 1;
  while (i < lane.pts.length - 1 && lane.cum[i] < s) i++;
  const a = lane.pts[i - 1];
  const b = lane.pts[i];
  const k = (s - lane.cum[i - 1]) / Math.max(1e-6, lane.cum[i] - lane.cum[i - 1]);
  return out.copy(a).lerp(b, k);
}
/** Dirección del carril (de azul a rojo) en la distancia s. */
export function dirAt(lane, s) {
  s = THREE.MathUtils.clamp(s, 0, lane.length);
  let i = 1;
  while (i < lane.pts.length - 1 && lane.cum[i] < s) i++;
  return lane.pts[i].clone().sub(lane.pts[i - 1]).normalize();
}
/** Distancia a lo largo del carril del punto más cercano a pos, y lo lejos que queda. */
export function progressOf(lane, pos) {
  let best = { s: 0, off: Infinity };
  const ab = new THREE.Vector3();
  const ap = new THREE.Vector3();
  for (let i = 1; i < lane.pts.length; i++) {
    const a = lane.pts[i - 1];
    ab.copy(lane.pts[i]).sub(a);
    ap.set(pos.x - a.x, 0, pos.z - a.z);
    const len = ab.length();
    const k = THREE.MathUtils.clamp(ap.dot(ab) / (len * len), 0, 1);
    const off = Math.hypot(ap.x - ab.x * k, ap.z - ab.z * k);
    if (off < best.off) best = { s: lane.cum[i - 1] + len * k, off };
  }
  return best;
}
/** Desplaza un punto del carril hacia un lado (lado > 0: derecha mirando de azul a rojo). */
export function laneSpot(lane, s, side = 0) {
  const p = pointAt(lane, s);
  const d = dirAt(lane, s);
  return p.add(new THREE.Vector3(-d.z, 0, d.x).multiplyScalar(-side));
}

export function lanesOf(mode) {
  return Object.entries(MODES[mode].lanes).map(([id, pts]) => makeLane(id, pts));
}

/** Mantiene a un héroe dentro del terreno jugable del mapa. */
export function clampToMap(mode, pos) {
  if (mode === "classic") {
    pos.x = THREE.MathUtils.clamp(pos.x, -55, 55);
    pos.z = THREE.MathUtils.clamp(pos.z, -60, 60);
    return pos;
  }
  // Rombo que rodea los tres carriles y las bases
  const k = fieldK(pos.x, pos.z) / 0.97;
  if (k > 1) {
    pos.x /= k;
    pos.z /= k;
  }
  pos.z = THREE.MathUtils.clamp(pos.z, -55, 55);
  return pos;
}

/** Puntos del río para el minimapa: [{x, z, h}] de un extremo al otro, dentro del terreno. */
export function riverPoints(step = 2) {
  const out = [];
  for (let x = -FIELD.x; x <= FIELD.x + 0.01; x += step) out.push({ x, z: riverZ(x), h: riverHalf(x) });
  return out;
}

function mulberry(seed) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let r = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

/** Cielo de estrellas y nebulosa que rodea la isla flotante (textura de fondo). */
export function makeStarSky() {
  const c = document.createElement("canvas");
  c.width = 1024;
  c.height = 1024;
  const g = c.getContext("2d");
  const base = g.createLinearGradient(0, 0, 0, 1024);
  base.addColorStop(0, "#1f3394");
  base.addColorStop(0.5, "#3440b0");
  base.addColorStop(1, "#1c2a80");
  g.fillStyle = base;
  g.fillRect(0, 0, 1024, 1024);
  const rng = mulberry(5);
  // Nubes de la nebulosa
  for (let i = 0; i < 40; i++) {
    const x = rng() * 1024;
    const y = rng() * 1024;
    const r = 120 + rng() * 260;
    const hue = [200, 260, 290, 190][i % 4];
    const blob = g.createRadialGradient(x, y, 0, x, y, r);
    blob.addColorStop(0, `hsla(${hue},90%,68%,0.45)`);
    blob.addColorStop(1, `hsla(${hue},90%,50%,0)`);
    g.fillStyle = blob;
    g.fillRect(0, 0, 1024, 1024);
  }
  for (let i = 0; i < 700; i++) {
    const s = rng() < 0.93 ? 1 + rng() : 2.5 + rng() * 1.5;
    g.fillStyle = `rgba(255,255,255,${0.4 + rng() * 0.6})`;
    g.beginPath();
    g.arc(rng() * 1024, rng() * 1024, s * 1.3, 0, Math.PI * 2);
    g.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Suelo, caminos, bosque y rocas del mapa. Los árboles son instancias (pocas llamadas de dibujo).
 * Devuelve { group, trees, lanes } con los troncos y rocas de la jungla que bloquean el paso.
 */
export function buildScenery(mode, { mat, BLUE, RED }) {
  const group = new THREE.Group();
  const rng = mulberry(mode === "classic" ? 7 : 11);
  const lanes = lanesOf(mode);
  const battle = mode === "battle";
  const pathMat = mat(battle ? "#cbb48a" : "#d8b673", { roughness: 0.9 });
  const glow = (color, k = 1.2) => mat(color, { emissive: new THREE.Color(color), emissiveIntensity: k, roughness: 0.3, flatShading: true });
  // Mitad azul: z mayor que el río
  const blueSide = (x, z) => z > riverZ(x);

  if (!battle) {
    const outside = new THREE.Mesh(new THREE.PlaneGeometry(220, 220), mat("#4fa83a", { roughness: 0.95 }));
    outside.rotation.x = -Math.PI / 2;
    outside.receiveShadow = true;
    group.add(outside);
  } else {
    buildIsland(group, { mat, rng, blueSide });
  }

  // Caminos de los carriles (losas de piedra clara)
  for (const lane of lanes) {
    for (let i = 1; i < lane.pts.length; i++) {
      const a = lane.pts[i - 1];
      const b = lane.pts[i];
      const len = a.distanceTo(b);
      const strip = new THREE.Mesh(new THREE.PlaneGeometry(9, len + 9), pathMat);
      strip.rotation.x = -Math.PI / 2;
      strip.rotation.z = -Math.atan2(b.x - a.x, -(b.z - a.z));
      strip.position.set((a.x + b.x) / 2, 0.012 + i * 0.001, (a.z + b.z) / 2);
      strip.receiveShadow = true;
      group.add(strip);
    }
  }
  for (const team of [1, -1]) {
    const plaza = new THREE.Mesh(new THREE.CircleGeometry(11, 40), pathMat);
    plaza.rotation.x = -Math.PI / 2;
    plaza.position.set(0, 0.02, team * (CORE_Z - 2));
    plaza.receiveShadow = true;
    group.add(plaza);
    const rim = new THREE.Mesh(new THREE.RingGeometry(10.6, 11.4, 40), mat(team > 0 ? BLUE : RED, { roughness: 0.6 }));
    rim.rotation.x = -Math.PI / 2;
    rim.position.set(0, 0.03, team * (CORE_Z - 2));
    group.add(rim);
    if (battle) buildCastle(group, team, { mat, glow, BLUE, RED });
  }

  // Árboles: fuera del terreno (clásico) o en la jungla y el borde de la isla (batalla).
  const spots = [];
  const solid = [];
  const nearLane = (x, z, gap) => lanes.some((l) => progressOf(l, { x, z }).off < gap);
  const nearBase = (x, z) => Math.hypot(x, z - CORE_Z) < 16 || Math.hypot(x, z + CORE_Z) < 16;
  const nearCamp = (x, z, gap) => battle && ([...CAMPS, BOSS_PIT, TURTLE_PIT].some((c) => Math.hypot(x - c.x, z - c.z) < gap) || riverDist(x, z) < 2.5);
  if (!battle) {
    for (let i = 0; i < 160; i++) {
      const side = i % 2 ? 1 : -1;
      const x = side * (13 + rng() * 44);
      const z = -CORE_Z - 16 + rng() * (CORE_Z * 2 + 32);
      if (Math.abs(z) > CORE_Z - 16 && Math.abs(x) < 20) continue;
      spots.push([x, z, 0.9 + rng() * 0.7]);
      solid.push({ x, z, r: 0.9 });
    }
  } else {
    for (let i = 0; i < 1200 && spots.length < 300; i++) {
      const x = (rng() - 0.5) * 120;
      const z = (rng() - 0.5) * 128;
      const k = fieldK(x, z);
      if (k > 1.03) continue;
      if (nearLane(x, z, 8) || nearBase(x, z) || nearCamp(x, z, 8)) continue;
      const inside = k < 0.97;
      // En la jungla, árboles en grupos dejando pasillos; en el borde, una fila que cierra la isla
      if (inside && (Math.sin(x * 0.35) + Math.cos(z * 0.3) > 0.9 || rng() < 0.35)) continue;
      spots.push([x, z, 0.9 + rng() * 0.7]);
      if (inside) solid.push({ x, z, r: 0.9 });
    }
  }
  plantTrees(group, spots, { mat, rng, battle, blueSide });

  if (battle) {
    buildRiver(group, { mat, glow });
    // Claros de los buffs
    for (const c of CAMPS) {
      const clearing = new THREE.Mesh(new THREE.CircleGeometry(4.5, 32), mat(c.side === "blue" ? "#6db84a" : "#6b5444", { roughness: 0.95 }));
      clearing.rotation.x = -Math.PI / 2;
      clearing.position.set(c.x, 0.01, c.z);
      group.add(clearing);
      const glyph = new THREE.Mesh(new THREE.RingGeometry(2.6, 3, 6), new THREE.MeshBasicMaterial({ color: c.buff === "red" ? "#ff6a4a" : "#4ab8ff", transparent: true, opacity: 0.5, depthWrite: false }));
      glyph.rotation.x = -Math.PI / 2;
      glyph.position.set(c.x, 0.02, c.z);
      group.add(glyph);
    }
    // Rocas grandes en la jungla (bloquean el paso): grises con musgo en la mitad azul,
    // negras volcánicas con grietas de lava en la mitad roja.
    const rockBlue = mat("#7f8c93", { roughness: 0.85, flatShading: true });
    const rockRed = mat("#3d3232", { roughness: 0.8, flatShading: true });
    const lava = glow("#ff6a1a", 1.6);
    let placed = 0;
    for (let i = 0; i < 400 && placed < 30; i++) {
      const x = (rng() - 0.5) * 100;
      const z = (rng() - 0.5) * 110;
      if (fieldK(x, z) > 0.9 || nearLane(x, z, 7.5) || nearBase(x, z) || nearCamp(x, z, 7.5)) continue;
      if (solid.some((t) => Math.hypot(t.x - x, t.z - z) < 4)) continue;
      const blue = blueSide(x, z);
      const r = 1 + rng() * 1.1;
      const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(r, 0), blue ? rockBlue : rockRed);
      rock.scale.set(1, 0.7 + rng() * 0.4, 1);
      rock.position.set(x, r * 0.35, z);
      rock.rotation.set(rng() * 3, rng() * 3, rng() * 3);
      rock.castShadow = rock.receiveShadow = true;
      group.add(rock);
      if (!blue) addLavaCracks(group, x, z, r + 0.3, lava, rng);
      solid.push({ x, z, r: r * 0.95 });
      placed++;
    }
    // Cristales que brillan: azules en la mitad azul, rojos en la roja (decoración, no bloquean)
    const crystalBlue = glow("#4fd2ff", 1.4);
    const crystalRed = glow("#ff4a3a", 1.4);
    let crystals = 0;
    for (let i = 0; i < 400 && crystals < 26; i++) {
      const x = (rng() - 0.5) * 100;
      const z = (rng() - 0.5) * 110;
      if (fieldK(x, z) > 0.9 || nearLane(x, z, 6) || nearBase(x, z) || nearCamp(x, z, 4.5)) continue;
      const blue = blueSide(x, z);
      if (!blue && rng() < 0.45) continue;
      addCrystalCluster(group, x, z, blue ? crystalBlue : crystalRed, rng, 0.6 + rng() * 0.5);
      crystals++;
    }
    // Más grietas de lava sueltas en el suelo de la mitad roja
    for (let i = 0, n = 0; i < 300 && n < 22; i++) {
      const x = (rng() - 0.5) * 100;
      const z = (rng() - 0.5) * 110;
      if (blueSide(x, z) || fieldK(x, z) > 0.92 || nearLane(x, z, 5.5) || nearBase(x, z) || nearCamp(x, z, 3)) continue;
      addLavaCracks(group, x, z, 1.5 + rng() * 1.5, lava, rng);
      n++;
    }
  }
  // Rocas en los bordes de los caminos
  const rockMat = mat("#9aa3a8", { roughness: 0.85, flatShading: true });
  for (let i = 0; i < (battle ? 60 : 40); i++) {
    const lane = lanes[i % lanes.length];
    const s = 8 + rng() * (lane.length - 16);
    const side = (rng() > 0.5 ? 1 : -1) * (5.5 + rng() * 2.5);
    const p = laneSpot(lane, s, side);
    if (nearBase(p.x, p.z) || (battle && riverDist(p.x, p.z) < 1)) continue;
    const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(0.5 + rng() * 0.7, 0), rockMat);
    rock.position.set(p.x, 0.2, p.z);
    rock.rotation.set(rng() * 3, rng() * 3, rng() * 3);
    rock.castShadow = rock.receiveShadow = true;
    group.add(rock);
  }
  return { group, trees: solid, lanes };
}

/* ---------- isla flotante ---------- */
function buildIsland(group, { mat, rng, blueSide }) {
  const S = 1.05; // la isla sobresale un poco del área jugable
  // Cielo de estrellas: una esfera grande vista por dentro, que tapa el cielo de día
  const sky = new THREE.Mesh(new THREE.SphereGeometry(115, 32, 16), new THREE.MeshBasicMaterial({ map: makeStarSky(), color: new THREE.Color(2.6, 2.6, 3), side: THREE.BackSide, fog: false }));
  sky.name = "star-sky";
  group.add(sky);
  // Suelo con color por vértice: hierba en la mitad azul, tierra volcánica en la roja
  const geo = new THREE.PlaneGeometry(FIELD.x * 2 * S, FIELD.z * 2 * S, 112, 120);
  geo.rotateX(-Math.PI / 2);
  const p = geo.attributes.position;
  const colors = new Float32Array(p.count * 3);
  const c = new THREE.Color();
  const grass = new THREE.Color("#58b043");
  const grassDark = new THREE.Color("#3f8f3a");
  const soil = new THREE.Color("#5e4638");
  const soilDark = new THREE.Color("#45332b");
  const sand = new THREE.Color("#cdb47c");
  for (let i = 0; i < p.count; i++) {
    // Los vértices de fuera se llevan al borde del rombo: borde recto, sin dientes
    const kk = fieldK(p.getX(i), p.getZ(i));
    if (kk > S) {
      p.setX(i, (p.getX(i) * S) / kk);
      p.setZ(i, (p.getZ(i) * S) / kk);
    }
    const x = p.getX(i);
    const z = p.getZ(i);
    const n = 0.5 + 0.5 * Math.sin(x * 0.21 + Math.cos(z * 0.17) * 2) * Math.cos(z * 0.19);
    if (blueSide(x, z)) c.copy(grassDark).lerp(grass, n);
    else c.copy(soilDark).lerp(soil, n);
    const rd = riverDist(x, z);
    if (rd < 2) c.lerp(sand, THREE.MathUtils.clamp(1 - rd / 2, 0, 1));
    c.toArray(colors, i * 3);
  }
  geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  const ground = new THREE.Mesh(geo, mat("#ffffff", { roughness: 0.95, vertexColors: true }));
  ground.position.y = 0.005;
  ground.receiveShadow = true;
  group.add(ground);

  // Acantilados: el rombo extruido hacia abajo, y una segunda capa más estrecha debajo
  const rhombus = (k) => new THREE.Shape([new THREE.Vector2(0, FIELD.z * k), new THREE.Vector2(FIELD.x * k, 0), new THREE.Vector2(0, -FIELD.z * k), new THREE.Vector2(-FIELD.x * k, 0)]);
  const layers = [
    { k: S, depth: 12, y: 0, color: "#a5876c" },
    { k: S * 0.86, depth: 10, y: -12, color: "#7e6552" },
    { k: S * 0.62, depth: 9, y: -22, color: "#5e4b3f" },
  ];
  for (const l of layers) {
    const cliff = new THREE.Mesh(new THREE.ExtrudeGeometry(rhombus(l.k), { depth: l.depth, bevelEnabled: false }), mat(l.color, { roughness: 0.9, flatShading: true }));
    cliff.rotation.x = Math.PI / 2; // la forma queda en el suelo y la profundidad baja
    cliff.position.y = l.y - 0.02;
    cliff.castShadow = false;
    cliff.receiveShadow = true;
    group.add(cliff);
  }
  // Rocas colgando bajo la isla
  const hang = mat("#4a3c33", { roughness: 0.9, flatShading: true });
  for (let i = 0; i < 26; i++) {
    const a = rng() * Math.PI * 2;
    const r = 0.25 + rng() * 0.45;
    const x = Math.cos(a) * FIELD.x * r;
    const z = Math.sin(a) * FIELD.z * r;
    const h = 6 + rng() * 10;
    const cone = new THREE.Mesh(new THREE.ConeGeometry(2 + rng() * 3, h, 6), hang);
    cone.rotation.x = Math.PI;
    cone.position.set(x, -31 - h / 2 + 1, z);
    group.add(cone);
  }
  // Raíces que cuelgan del borde de la mitad azul
  const root = mat("#5a3a4a", { roughness: 0.9 });
  for (let i = 0; i < 14; i++) {
    const t = rng();
    // Bordes inferiores del rombo en pantalla (lado azul: z > 0)
    const side = rng() < 0.5 ? 1 : -1;
    const x = side * FIELD.x * S * (1 - t);
    const z = FIELD.z * S * t;
    const len = 5 + rng() * 9;
    const r = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.4, len, 5), root);
    r.position.set(x * 1.01, -len / 2 - 1, z * 1.01);
    r.rotation.z = (rng() - 0.5) * 0.3;
    group.add(r);
  }
  // Cascadas donde el río cae por los dos extremos de la isla
  const fallMat = new THREE.MeshStandardMaterial({ color: "#7fd8ff", emissive: new THREE.Color("#2a8fd0"), emissiveIntensity: 0.6, transparent: true, opacity: 0.85, roughness: 0.55, side: THREE.DoubleSide, depthWrite: false });
  for (const sx of [-1, 1]) {
    const fall = new THREE.Mesh(new THREE.PlaneGeometry(4, 30), fallMat);
    fall.position.set(sx * FIELD.x * S + sx * 0.3, -15, 0);
    fall.rotation.y = Math.PI / 2;
    fall.name = "waterfall";
    group.add(fall);
    const mist = new THREE.Mesh(new THREE.SphereGeometry(3, 10, 8), new THREE.MeshBasicMaterial({ color: "#d8f4ff", transparent: true, opacity: 0.35, depthWrite: false }));
    mist.position.set(sx * FIELD.x * S, -30, 0);
    group.add(mist);
  }
}

/* ---------- río en S con laguna central y dos pozas ---------- */
function buildRiver(group, { mat, glow }) {
  // Cinta de agua (y otra algo más ancha de arena debajo) recortada al borde del rombo
  const ribbon = (extra, y, material) => {
    const pos = [];
    const index = [];
    const pts = riverPoints(1);
    pts.forEach((p, i) => {
      const lim = FIELD.z * 1.04 * Math.max(0, 1 - Math.abs(p.x) / FIELD.x);
      const a = THREE.MathUtils.clamp(p.z - p.h - extra, -lim, lim);
      const b = THREE.MathUtils.clamp(p.z + p.h + extra, -lim, lim);
      pos.push(p.x, y, a, p.x, y, b);
      if (i) {
        const k = i * 2;
        index.push(k - 2, k, k - 1, k - 1, k, k + 1);
      }
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(index);
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, material);
    mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  };
  // Por encima de los caminos: el agua se traga el centro del carril central y los vados laterales
  ribbon(0.9, 0.028, mat("#cdb47c", { roughness: 0.9, side: THREE.DoubleSide }));
  const water = ribbon(0, 0.034, new THREE.MeshStandardMaterial({ color: "#36b4e8", roughness: 0.55, metalness: 0, emissive: new THREE.Color("#1b6fb0"), emissiveIntensity: 0.3, side: THREE.DoubleSide }));
  water.name = "river";
  // Remolinos claros en la laguna central
  for (let i = 0; i < 3; i++) {
    const swirl = new THREE.Mesh(new THREE.RingGeometry(1.5 + i * 2, 1.8 + i * 2, 40, 1, i, Math.PI * 1.2), new THREE.MeshBasicMaterial({ color: "#bff0ff", transparent: true, opacity: 0.45, depthWrite: false, side: THREE.DoubleSide }));
    swirl.rotation.x = -Math.PI / 2;
    swirl.position.set(0, 0.04, riverZ(0));
    swirl.name = "swirl";
    group.add(swirl);
  }
  // Pozas: la del boss (cristales morados) y la de la tortuga (cristales turquesa)
  for (const [pit, color] of [[BOSS_PIT, "#9a7bff"], [TURTLE_PIT, "#4fe0d0"]]) {
    const pool = new THREE.Mesh(new THREE.CircleGeometry(7, 40), new THREE.MeshStandardMaterial({ color: "#2b86c2", roughness: 0.55, emissive: new THREE.Color("#123f73"), emissiveIntensity: 0.35 }));
    pool.rotation.x = -Math.PI / 2;
    pool.position.set(pit.x, 0.036, pit.z);
    group.add(pool);
    const rim = new THREE.Mesh(new THREE.RingGeometry(7, 7.9, 40), mat("#8d8f94", { roughness: 0.85 }));
    rim.rotation.x = -Math.PI / 2;
    rim.position.set(pit.x, 0.038, pit.z);
    group.add(rim);
    const crystal = glow(color, 1.5);
    const rng = mulberry(Math.round(pit.x * 7 + 100));
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2 + 0.4;
      addCrystalCluster(group, pit.x + Math.cos(a) * 7.6, pit.z + Math.sin(a) * 7.6, crystal, rng, 0.7);
    }
  }
}

/* ---------- castillos de las bases ---------- */
function buildCastle(group, team, { mat, glow }) {
  const blue = team > 0;
  const wall = mat(blue ? "#d6d0c2" : "#7a5a50", { roughness: 0.8, flatShading: true });
  const roof = mat(blue ? "#3b6fd8" : "#9a2a22", { roughness: 0.6, flatShading: true });
  const light = glow(blue ? "#5ad8ff" : "#ff4a2a", 1.6);
  const z0 = team * 57.5;
  const castle = new THREE.Group();
  castle.position.set(0, 0, z0);
  castle.scale.setScalar(0.75);
  castle.rotation.y = blue ? 0 : Math.PI;
  // Plataforma de piedra que sobresale de la esquina de la isla
  const plat = new THREE.Mesh(new THREE.CylinderGeometry(8.5, 6, 12, 10), mat(blue ? "#7a6f63" : "#3c302c", { roughness: 0.9, flatShading: true }));
  plat.position.y = -6;
  castle.add(plat);
  const keep = new THREE.Mesh(new THREE.BoxGeometry(7, 6, 4.5), wall);
  keep.position.set(0, 3, 2.2);
  castle.add(keep);
  const keepRoof = new THREE.Mesh(new THREE.ConeGeometry(4.6, 3.5, 4), roof);
  keepRoof.position.set(0, 7.75, 2.2);
  keepRoof.rotation.y = Math.PI / 4;
  castle.add(keepRoof);
  for (const [x, z, h] of [[-5, 0, 6], [5, 0, 6], [-3.2, 4.5, 7.5], [3.2, 4.5, 7.5]]) {
    const tower = new THREE.Mesh(new THREE.CylinderGeometry(1.2, 1.4, h, 10), wall);
    tower.position.set(x, h / 2, z);
    tower.castShadow = true;
    castle.add(tower);
    const cap = new THREE.Mesh(blue ? new THREE.ConeGeometry(1.7, 3, 10) : new THREE.ConeGeometry(1.6, 2.6, 6), roof);
    cap.position.set(x, h + 1.4, z);
    castle.add(cap);
    const orb = new THREE.Mesh(new THREE.OctahedronGeometry(0.45, 0), light);
    orb.position.set(x, h + 3.3, z);
    castle.add(orb);
  }
  // Ventanas que brillan
  for (const x of [-2, 0, 2]) {
    const win = new THREE.Mesh(new THREE.PlaneGeometry(0.8, 1.3), light);
    win.position.set(x, 3.5, -0.03);
    win.rotation.y = Math.PI;
    castle.add(win);
  }
  castle.traverse((o) => {
    if (o.isMesh) o.receiveShadow = true;
  });
  group.add(castle);
}

/* ---------- detalles ---------- */
function addCrystalCluster(group, x, z, material, rng, size = 1) {
  const n = 3 + Math.floor(rng() * 3);
  for (let i = 0; i < n; i++) {
    const s = size * (0.35 + rng() * 0.4);
    const c = new THREE.Mesh(new THREE.OctahedronGeometry(s, 0), material);
    c.scale.set(0.6, 2.2, 0.6);
    c.position.set(x + (rng() - 0.5) * size * 1.4, s * 1.4, z + (rng() - 0.5) * size * 1.4);
    c.rotation.set((rng() - 0.5) * 0.7, rng() * 3, (rng() - 0.5) * 0.7);
    c.castShadow = true;
    group.add(c);
  }
}
function addLavaCracks(group, x, z, r, material, rng) {
  const n = 2 + Math.floor(rng() * 2);
  for (let i = 0; i < n; i++) {
    const a = rng() * Math.PI * 2;
    const len = r * (0.5 + rng() * 0.5);
    const crack = new THREE.Mesh(new THREE.PlaneGeometry(0.09, len), material);
    crack.rotation.x = -Math.PI / 2;
    crack.rotation.z = a;
    crack.position.set(x + Math.cos(a) * len * 0.5, 0.018, z - Math.sin(a) * len * 0.5);
    group.add(crack);
  }
}

/* ---------- árboles ---------- */
// Clásico y mitad azul: árboles frondosos (verdes y turquesa); mitad roja: árboles secos con hojas
// rojizas y escasas.
function plantTrees(group, spots, { mat, rng, battle, blueSide }) {
  const trunkGeo = new THREE.CylinderGeometry(0.25, 0.35, 1.6, 7);
  trunkGeo.translate(0, 0.8, 0);
  const leafGeo = new THREE.IcosahedronGeometry(1, 1);
  const kinds = {
    blue: { trunk: "#8a5a35", leaves: battle ? ["#2f9a7a", "#46b86a"] : ["#2f7d4a", "#3f9a4f"], tufts: 3, size: 1 },
    red: { trunk: "#3a2a26", leaves: ["#a8442a", "#d26a2a"], tufts: 2, size: 0.7 },
  };
  const groups = { blue: [], red: [] };
  for (const s of spots) groups[battle && !blueSide(s[0], s[1]) ? "red" : "blue"].push(s);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  for (const [kind, list] of Object.entries(groups)) {
    if (!list.length) continue;
    const k = kinds[kind];
    const trunks = new THREE.InstancedMesh(trunkGeo, mat(k.trunk), list.length);
    const leaves = k.leaves.map((c) => new THREE.InstancedMesh(leafGeo, mat(c), list.length * k.tufts));
    const counts = [0, 0];
    list.forEach(([x, z, s], i) => {
      const tall = kind === "red" ? 1.25 : 1;
      m.compose(new THREE.Vector3(x, 0, z), q, new THREE.Vector3(s, s * tall, s));
      trunks.setMatrixAt(i, m);
      const which = rng() > 0.5 ? 1 : 0;
      for (let j = 0; j < k.tufts; j++) {
        const r = (1.1 - j * 0.2) * s * k.size;
        m.compose(new THREE.Vector3(x + (rng() - 0.5) * 0.9 * s, (2.1 * tall + j * 0.75) * s, z + (rng() - 0.5) * 0.9 * s), q, new THREE.Vector3(r, r, r));
        leaves[which].setMatrixAt(counts[which]++, m);
      }
    });
    leaves.forEach((l, i) => (l.count = counts[i]));
    for (const im of [trunks, ...leaves]) {
      im.castShadow = true;
      im.receiveShadow = true;
      group.add(im);
    }
  }
}
