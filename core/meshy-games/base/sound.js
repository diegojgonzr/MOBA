// The page's sound, as the platform's overlay sets it (lobby-ui.js): one volume and a mute over
// everything the page plays, whatever the game is and without the game's code knowing.
//
// It has to be done here, inside the page: a published game's page runs in the browser's
// sandbox, so the page around it can reach neither its audio nor a setting of its own.
//
//   Web Audio      every node a page connects to an AudioContext's destination is connected to
//                  one gain of this file's instead, which alone reaches the destination. A game
//                  with a master gain of its own keeps it: this one comes after it.
//   <audio>,       an element plays at its own volume times the platform's. Its `volume` still
//   <video>        reads what the page set. One that feeds a Web Audio graph
//                  (createMediaElementSource) is left alone: the graph's gain covers it.
//
// What a page connected before this was installed is not found again, so boot.js installs it
// before the game's view starts.
//
// The setting outlives a reload. A page with storage keeps it under SOUND_KEY. A framed page has
// none: it tells its host page (`meshy-games:sound`, frame.js), which hands it back in its next
// `start`. A host that does not speak this ignores it, and the setting then lasts the visit.

/**
 * @typedef {{ volume: number, muted: boolean }} Sound `volume` from 0 to 1
 * @typedef {{ get(): Sound | null, set(sound: Sound): void }} SoundKeeper where the setting is kept
 * @typedef {ReturnType<typeof installSound>} SoundControl
 */

/** The storage key of the setting, where the page has storage. */
export const SOUND_KEY = "meshy-games:sound";
/** What a page plays at before anyone chose. */
export const FULL = Object.freeze({ volume: 1, muted: false });

/**
 * A setting reduced to what it may say, or null for anything else: what a host page handed in,
 * or what storage held.
 * @param {unknown} value
 * @returns {Sound | null}
 */
export function readSound(value) {
  const { volume, muted } = /** @type {Record<string, unknown>} */ (
    value && typeof value === "object" ? value : {}
  );
  if (typeof volume !== "number" || !(volume >= 0 && volume <= 1)) {
    return null;
  }
  return { volume, muted: muted === true };
}

/**
 * What everything is multiplied by.
 * @param {Sound} sound
 */
export const level = (sound) => (sound.muted ? 0 : sound.volume);

/** This page's own storage, for a page that has one; it never throws. @type {SoundKeeper} */
export const ownKeeper = {
  get() {
    try {
      return readSound(JSON.parse(localStorage.getItem(SOUND_KEY) ?? "null"));
    } catch {
      return null;
    }
  },
  set(sound) {
    try {
      localStorage.setItem(SOUND_KEY, JSON.stringify(sound));
    } catch {
      // A page without storage keeps the setting for this visit.
    }
  },
};

/**
 * Puts one gain between a page's Web Audio graphs and what they play on.
 * @param {any} scope the page's globals
 * @param {() => number} now the level to play at
 * @returns {() => void} applies the level again, after it changed
 */
function gateWebAudio(scope, now) {
  const { AudioNode, AudioDestinationNode, OfflineAudioContext } = scope;
  if (typeof AudioNode !== "function" || typeof AudioDestinationNode !== "function") {
    return () => {};
  }
  const { connect, disconnect } = AudioNode.prototype;
  /** @type {WeakMap<object, any>} A context → the one gain that reaches its destination. */
  const gates = new WeakMap();
  /** @type {Set<WeakRef<any>>} The gains there are, to set again. */
  const made = new Set();
  /** @param {any} destination */
  const gateOf = (destination) => {
    const { context } = destination;
    // Rendering to a buffer is not playing: what it makes is the page's data.
    if (typeof OfflineAudioContext === "function" && context instanceof OfflineAudioContext) {
      return null;
    }
    let gate = gates.get(context);
    if (!gate) {
      gate = context.createGain();
      gate.gain.value = now();
      connect.call(gate, destination);
      gates.set(context, gate);
      made.add(new WeakRef(gate));
    }
    return gate;
  };
  /** @param {unknown} target */
  const swap = (target) => (target instanceof AudioDestinationNode ? gateOf(target) : null);
  AudioNode.prototype.connect = function (/** @type {any} */ target, /** @type {any[]} */ ...rest) {
    const gate = swap(target);
    if (!gate) {
      return connect.call(this, target, ...rest);
    }
    connect.call(this, gate, ...rest);
    // connect() answers what was connected to, for a chain: the page named the destination.
    return target;
  };
  AudioNode.prototype.disconnect = function (/** @type {any[]} */ ...args) {
    const gate = swap(args[0]);
    return gate ? disconnect.call(this, gate, ...args.slice(1)) : disconnect.apply(this, args);
  };
  return () => {
    for (const ref of made) {
      const gate = ref.deref();
      if (gate) {
        gate.gain.value = now();
      } else {
        made.delete(ref);
      }
    }
  };
}

/**
 * Makes every media element play at its own volume times the platform's.
 * @param {any} scope the page's globals
 * @param {() => number} now the level to play at
 * @returns {() => void} applies the level again, after it changed
 */
function gateMedia(scope, now) {
  const { HTMLMediaElement, AudioContext, document } = scope;
  const native =
    typeof HTMLMediaElement === "function"
      ? Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "volume")
      : undefined;
  if (!native?.get || !native.set) {
    return () => {};
  }
  /** @param {any} element @returns {number} what the browser itself plays it at */
  const read = (element) => native.get?.call(element);
  /** @param {any} element @param {unknown} value */
  const write = (element, value) => {
    native.set?.call(element, value);
  };
  /** @type {WeakMap<object, number>} An element → the volume its page gave it. */
  const own = new WeakMap();
  /** @type {WeakSet<object>} Elements that feed a Web Audio graph: its gain covers them. */
  const routed = new WeakSet();
  /** @type {Set<WeakRef<any>>} */
  const known = new Set();
  /** @param {any} element */
  const apply = (element) => write(element, (own.get(element) ?? 1) * now());
  /** @param {any} element */
  const adopt = (element) => {
    if (!own.has(element) && !routed.has(element)) {
      own.set(element, read(element));
      known.add(new WeakRef(element));
      apply(element);
    }
  };
  Object.defineProperty(HTMLMediaElement.prototype, "volume", {
    configurable: true,
    enumerable: native.enumerable,
    get() {
      return own.get(this) ?? read(this);
    },
    set(value) {
      const volume = Number(value);
      if (routed.has(this) || !(volume >= 0 && volume <= 1)) {
        // Left alone, or not a volume: the browser's own answer, an error included.
        write(this, value);
        return;
      }
      if (!own.has(this)) {
        known.add(new WeakRef(this));
      }
      own.set(this, volume);
      apply(this);
    },
  });
  const { play } = HTMLMediaElement.prototype;
  HTMLMediaElement.prototype.play = function (/** @type {any[]} */ ...args) {
    adopt(this);
    return play.apply(this, args);
  };
  const source = AudioContext?.prototype?.createMediaElementSource;
  if (typeof source === "function") {
    AudioContext.prototype.createMediaElementSource = function (/** @type {any} */ element) {
      // From here on its sound is the graph's: it plays at the volume the page gave it.
      const mine = own.get(element);
      routed.add(element);
      own.delete(element);
      if (mine !== undefined) {
        write(element, mine);
      }
      return source.call(this, element);
    };
  }
  return () => {
    // Elements the page wrote into its markup and never called play() on.
    for (const element of document?.querySelectorAll?.("audio,video") ?? []) {
      adopt(element);
    }
    for (const ref of known) {
      const element = ref.deref();
      if (element && own.has(element)) {
        apply(element);
      } else {
        known.delete(ref);
      }
    }
  };
}

/**
 * Where a page keeps its one control, under a key every copy of this file shares: a game holds
 * this file twice (the kit's, and the game SDK's, packages/sdk/src/base/sound.js, kept byte for byte
 * the same) and two controls would each put a gain in the way, the volume applied twice.
 */
const INSTALLED = Symbol.for("meshy-games:sound-control");

/**
 * @param {any} scope
 * @param {SoundKeeper} first
 */
function create(scope, first) {
  let keeper = first;
  /** @type {Sound} */
  let sound = keeper.get() ?? { ...FULL };
  /** @type {Set<(sound: Sound) => void>} */
  const listeners = new Set();
  const now = () => level(sound);
  const gates = [gateWebAudio(scope, now), gateMedia(scope, now)];
  const apply = () => {
    gates.forEach((gate) => gate());
    listeners.forEach((fn) => fn(sound));
  };
  apply();
  return {
    /** The setting now. */
    get sound() {
      return sound;
    },
    /**
     * Changes the volume, the mute or both, and keeps what it is now. Setting a volume above
     * nothing lifts the mute: whoever drags it wants to hear.
     * @param {Partial<Sound>} change
     */
    set(change) {
      const next = readSound({ ...sound, ...change });
      if (!next) {
        return;
      }
      if (change.volume !== undefined && change.muted === undefined && next.volume > 0) {
        next.muted = false;
      }
      if (next.volume === sound.volume && next.muted === sound.muted) {
        return;
      }
      sound = next;
      keeper.set(sound);
      apply();
    },
    /**
     * From here on the setting is kept somewhere else, and is what was kept there, if anything:
     * a framed page learns from its host's `start` what the host kept.
     * @param {SoundKeeper} next
     */
    keptBy(next) {
      keeper = next;
      const kept = keeper.get();
      if (kept) {
        sound = kept;
        apply();
      }
    },
    /**
     * @param {(sound: Sound) => void} fn called after every change
     * @returns {() => void} stops calling it
     */
    on(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

/**
 * The page's sound control: installed the first time it is asked for, the same one after.
 * @param {any} [scope] the page's globals
 */
export function installSound(scope = globalThis) {
  /** @type {ReturnType<typeof create> | undefined} */
  let control = scope[INSTALLED];
  if (!control) {
    control = create(scope, ownKeeper);
    Object.defineProperty(scope, INSTALLED, { value: control, configurable: true });
  }
  return control;
}
