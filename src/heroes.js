// Los héroes de Leyendas del Carril: rol, estadísticas, animaciones del modelo y tres habilidades.
// Cada habilidad es de un tipo que game.js sabe ejecutar:
//   dash     avanza `distance` dañando a quien atraviesa (stun opcional)
//   spin     daño en círculo alrededor del héroe (slow opcional)
//   leap     salta hacia el objetivo y aplasta al caer (stun)
//   pounce   salta sobre un enemigo concreto y lo golpea
//   bolt     proyectil en línea recta (pierce: atraviesa)
//   meteor   zona marcada que estalla tras `delay`
//   shield   escudo que absorbe daño y ralentiza alrededor
//   tumble   voltereta hacia atrás y ataques más rápidos (`haste` s)
//   execute  golpe fuerte que hace el doble a enemigos con poca vida

export const ROLES = {
  fighter: { name: "Luchador", color: "#ffb347" },
  mage: { name: "Mago", color: "#c58bff" },
  tank: { name: "Tanque", color: "#6fdc8c" },
  assassin: { name: "Asesino", color: "#3fd0c9" },
  marksman: { name: "Tirador", color: "#ff9a4d" },
};

export const HEROES = [
  {
    id: "kael",
    name: "Kael",
    role: "fighter",
    blurb: "Guerrero equilibrado: embiste, gira y aplasta desde el aire.",
    model: "models/kael.glb",
    portrait: "ui/heroes/kael.jpg",
    hp: 1300,
    speed: 5.5,
    damage: 62,
    interval: 0.8,
    range: 2.3,
    weapon: "sword",
    anims: { idle: "Combat_Stance", run: "Standard_Forward_Charge_inplace", attack: "Left_Slash", s1: "Thrust_Slash", s2: "Axe_Spin_Attack", s3: "Basic_Jump", dead: "Dead" },
    skills: [
      { name: "Embestida", type: "dash", cd: 6, damage: 140, distance: 6, range: 7, sound: "dash" },
      { name: "Torbellino", type: "spin", cd: 8, damage: 160, radius: 3, slow: 1.5, range: 3, color: "#7fd0ff", sound: "spin" },
      { name: "Salto heroico", type: "leap", cd: 25, damage: 380, radius: 3.5, stun: 1.2, range: 7, sound: "leap" },
    ],
  },
  {
    id: "mago",
    name: "Elian",
    role: "mage",
    blurb: "Hechicero a distancia: orbes, estallidos y un meteoro devastador.",
    model: "models/mago.glb",
    portrait: "ui/heroes/mago.jpg",
    hp: 950,
    speed: 5.2,
    damage: 55,
    interval: 0.95,
    range: 6.5,
    ranged: { color: "#c58bff", speed: 16 },
    weapon: "staff",
    anims: { idle: "Idle_02", run: "Standard_Forward_Charge_inplace", attack: "mage_soell_cast_5", s1: "Charged_Spell_Cast_1", s2: "mage_soell_cast_1", s3: "Charged_Spell_Cast", dead: "Dead" },
    skills: [
      { name: "Orbe arcano", type: "bolt", cd: 5, damage: 230, range: 10, speed: 20, width: 1, color: "#c58bff", sound: "bolt" },
      { name: "Estallido", type: "spin", cd: 9, damage: 180, radius: 3.2, slow: 2, range: 3, color: "#d9a8ff", sound: "bolt" },
      { name: "Meteoro", type: "meteor", cd: 22, damage: 460, radius: 3.5, range: 9, delay: 0.8, stun: 1, color: "#ff8a4d", sound: "slam" },
    ],
  },
  {
    id: "tanque",
    name: "Gorrak",
    role: "tank",
    blurb: "Muralla con escudo: aturde, aguanta y protege a su equipo.",
    model: "models/tanque.glb",
    portrait: "ui/heroes/tanque.jpg",
    hp: 2100,
    speed: 5,
    damage: 48,
    interval: 1,
    range: 2.4,
    weapon: "mace",
    anims: { idle: "Combat_Stance", run: "Standard_Forward_Charge_inplace", attack: "Double_Combo_Attack", s1: "Shield_Push_Left", s2: "Charged_Ground_Slam", s3: "Jump_and_Slam_Back_Down", dead: "Dead" },
    skills: [
      { name: "Embate de escudo", type: "dash", cd: 7, damage: 100, distance: 4, stun: 0.8, range: 5, sound: "dash" },
      { name: "Fortaleza", type: "shield", cd: 12, amount: 500, duration: 4, radius: 3, slow: 1.5, damage: 80, range: 3, sound: "shieldUp" },
      { name: "Terremoto", type: "leap", cd: 24, damage: 260, radius: 4.5, stun: 1.6, range: 6, sound: "leap" },
    ],
  },
  {
    id: "asesina",
    name: "Vexa",
    role: "assassin",
    blurb: "Sombra veloz: salta sobre su presa y remata a los heridos.",
    model: "models/asesina.glb",
    portrait: "ui/heroes/asesina.jpg",
    hp: 1050,
    speed: 6.2,
    damage: 70,
    interval: 0.65,
    range: 2.2,
    weapon: "daggers",
    anims: { idle: "Idle_5", run: "Lean_Forward_Sprint_inplace", attack: "Left_Slash", s1: "Flying_Fist_Kick", s2: "Backflip_Sweep_Kick_inplace", s3: "Triple_Combo_Attack", dead: "Dead" },
    skills: [
      { name: "Salto sombrío", type: "pounce", cd: 6, damage: 160, range: 7.5, sound: "leap" },
      { name: "Barrido", type: "spin", cd: 7, damage: 140, radius: 2.8, slow: 1, range: 2.8, color: "#3fd0c9", sound: "spin" },
      { name: "Ejecución", type: "execute", cd: 16, damage: 300, range: 3, sound: "slam" },
    ],
  },
  {
    id: "tiradora",
    name: "Lira",
    role: "marksman",
    blurb: "Arquera certera: mucho daño a distancia y una lluvia de flechas.",
    model: "models/tiradora.glb",
    portrait: "ui/heroes/tiradora.jpg",
    hp: 950,
    speed: 5.4,
    damage: 74,
    interval: 0.75,
    range: 7,
    ranged: { color: "#ffd27a", speed: 24, arrow: true },
    weapon: "bow",
    anims: { idle: "Idle_02", run: "Female_Bow_Charge_Left_Hand_inplace", attack: "Archery_Shot_2", s1: "Archery_Shot", s2: "Back_Jump_inplace", s3: "Draw_and_Shoot_from_Back_1", dead: "Dead" },
    skills: [
      { name: "Flecha perforante", type: "bolt", cd: 6, damage: 210, range: 11, speed: 28, width: 0.8, pierce: true, arrow: true, color: "#ffd27a", sound: "swing" },
      { name: "Voltereta", type: "tumble", cd: 8, distance: 4, haste: 3, range: 6, sound: "dash" },
      { name: "Lluvia de flechas", type: "meteor", cd: 20, damage: 380, radius: 4, range: 9, delay: 0.5, slow: 2, color: "#ffd27a", sound: "spin" },
    ],
  },
];

export const heroById = (id) => HEROES.find((h) => h.id === id) ?? HEROES[0];
export const heroForRole = (role) => HEROES.find((h) => h.role === role);

// Orden de compra de los bots según su rol.
export const BUILDS = {
  tank: ["leather", "boots", "plate", "clock", "sword", "dragon"],
  fighter: ["sword", "boots", "leather", "dragon", "plate", "clock"],
  default: ["sword", "boots", "dragon", "clock", "leather", "plate"],
};
