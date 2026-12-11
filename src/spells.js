export const BATTLE_SPELLS = [
  { id: "execute", name: "Ejecutar", en: "Execute", icon: "🗡️", cd: 90, desc: "Daño verdadero para rematar enemigos con poca vida." },
  { id: "retribution", name: "Retribución", en: "Retribution", icon: "⚡", cd: 35, jungleOnly: true, desc: "Daño verdadero a monstruos de jungla y súbditos (solo jungla)." },
  { id: "inspire", name: "Inspirar", en: "Inspire", icon: "🔥", cd: 75, desc: "Aumenta mucho la velocidad de ataque, ignora defensa y cura por golpe." },
  { id: "sprint", name: "Sprint", en: "Sprint", icon: "💨", cd: 100, desc: "Aumenta la velocidad de movimiento e inmunidad a ralentizaciones." },
  { id: "revitalize", name: "Revitalizar", en: "Revitalize", icon: "💚", cd: 75, desc: "Invoca un área curativa que restaura vida a los aliados cercanos." },
  { id: "aegis", name: "Égida", en: "Aegis", icon: "🛡️", cd: 75, desc: "Otorga un escudo protector temporal para absorber daño." },
  { id: "petrify", name: "Petrificar", en: "Petrify", icon: "🗿", cd: 75, desc: "Daño mágico y petrifica (aturde) a los enemigos cercanos." },
  { id: "purify", name: "Purificar", en: "Purify", icon: "✨", cd: 90, desc: "Elimina aturdimientos/ralentizaciones y da inmunidad breve." },
  { id: "flameshot", name: "Tiro de Fuego", en: "Flameshot", icon: "☄️", cd: 50, desc: "Dispara una ráfaga de largo alcance; empuja cerca y hace más daño lejos." },
  { id: "flicker", name: "Parpadeo", en: "Flicker", icon: "⚡", cd: 120, desc: "Teletransporta al héroe una corta distancia hacia adelante." },
  { id: "arrival", name: "Llegada", en: "Arrival", icon: "🌀", cd: 75, desc: "Teletransporta al héroe hacia la torreta o súbdito aliado más cercano." },
  { id: "vengeance", name: "Venganza", en: "Vengeance", icon: "💢", cd: 75, desc: "Reduce el daño recibido y devuelve daño mágico al atacante." },
];

export const spellById = (id) => BATTLE_SPELLS.find((s) => s.id === id) ?? BATTLE_SPELLS[0];

export function defaultSpellFor(role) {
  return ({ assassin: "retribution", tank: "aegis", marksman: "flicker", mage: "flameshot", fighter: "execute" })[role] ?? "execute";
}
