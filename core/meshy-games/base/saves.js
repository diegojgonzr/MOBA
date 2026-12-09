// What a player keeps between visits: progress, unlocks, a run to continue, settings. The game
// names a few slots and gives each a JSON value; where they are kept is the page's to decide, not
// the game's. createGame gets `saves`:
//
//   const progress = saves.slot("progress", { version: 1, initial: { level: 1 } });
//   progress.value              the kept value (migrated to this version), else a copy of initial
//   progress.set({ level: 2 })  keeps it: written soon after, and again when the page hides
//   progress.clear()            forgets it: value is initial again
//
// Where the slots go (`saves.where`):
// - "host": the page that frames the game keeps them for the player, over postMessage
//   (`meshy-games:save`, below). It may keep them in the cloud, so they follow a signed-in player
//   to another browser or device.
// - "local": this browser's localStorage, under storageKey("save:<slot>"), when nothing frames the
//   game or what frames it does not answer.
// - "memory": neither works (a page in the browser's sandbox). The game plays; nothing is kept.
//
// A slot is named by letters, digits, "-" and "_" (at most 32), a game has at most 8, and a
// value is plain JSON of at most 64 KB once written out: set() refuses more and returns false.
// `version` is the slot's format. A value kept by an earlier version goes through
// migrate(value, from) before the game sees it, so an update never loses what a player kept.
//
// The page that frames the game may hand it other slots while it runs (a player signed in and
// their cloud saves won). saves.onChange(fn) hears it; a game that does not listen is reloaded,
// so it starts again from what is kept.
//
// The protocol, version 1, between the game (G) and the page that frames it (H). Every message
// is { type: "meshy-games:save", v: 1, op, ... }; H answers only messages from its game's frame.
// G sends a slot's next write only once H has answered the last, so H answers a write as soon as
// it holds the value, before keeping it anywhere slower.
//   G → H  hello                                   is anyone keeping saves?
//   H → G  hello    { slots }                      yes: every slot it keeps for this player
//   G → H  write    { slot, version, value, rev }  keep this; rev is the one G last had, or null
//   G → H  clear    { slot, rev }                  forget this slot
//   H → G  written  { slot, rev }                  kept (or forgotten) as rev
//   H → G  conflict { slot, version, value, rev }  H keeps a newer one: G takes it
//   H → G  changed  { slots }                      these slots are now as given (null: forgotten)
// A slot in `slots` is { version, value, rev }. After the hello G writes to H's origin only. A
// slot G kept in localStorage before any page kept saves for it is written to H once, the first
// time H has none of that name, and leaves localStorage when H says it is kept.
import { storageKey } from "./storage.js";

export const SAVE_MESSAGE = "meshy-games:save";
const PROTOCOL = 1;
const NAME = /^[A-Za-z0-9_-]{1,32}$/;
const MAX_SLOTS = 8;
const MAX_BYTES = 64 * 1024;
const WRITE_DELAY_MS = 500;

/**
 * The game's saves, kept by the page that frames it when that page answers within `wait`, else
 * in localStorage, else in memory.
 * @param {object} [options]
 * @param {any} [options.win] the window the game runs in
 * @param {number} [options.wait] how long to wait for the framing page's hello, in milliseconds
 */
export async function createSaves({ win = globalThis, wait = 300 } = {}) {
  const prefix = storageKey("save:");
  const host = await findHost(win, wait);
  const storage = host ? null : usableStorage(win);
  const where = whereOf(host, storage);
  /** @type {Map<string, { version: number, value: unknown, rev?: unknown } | null>} */
  const records = new Map();
  const dirty = new Set();
  const listeners = new Set();
  /** @type {ReturnType<typeof setTimeout> | null} */
  let timer = null;

  if (host) {
    keepHostSlots(host.slots, records);
    adoptLocal();
  }

  /** Slots this browser kept before a page kept them: handed over once, where the page has none. */
  function adoptLocal() {
    const local = usableStorage(win);
    if (!local) {
      return;
    }
    for (const [name, text] of slotsKept(local, prefix)) {
      const record = parse(text);
      if (!record || records.has(name)) {
        continue;
      }
      records.set(name, record);
      host.sent.add(name);
      host.post({
        op: "write",
        slot: name,
        version: record.version,
        value: record.value,
        rev: null,
      });
      host.adopted.set(name, () => safely(() => local.removeItem(prefix + name)));
    }
  }

  function read(name) {
    if (!records.has(name)) {
      records.set(name, storage ? parse(safely(() => storage.getItem(prefix + name))) : null);
    }
    return records.get(name);
  }

  /**
   * Writes what is waiting. To a host, one write per slot at a time, the page going away included:
   * a second write would carry the rev before the first and lose to it, so it waits for the answer.
   */
  function flush() {
    clearTimeout(timer ?? undefined);
    timer = null;
    for (const name of [...dirty]) {
      const record = records.get(name);
      if (host) {
        if (host.sent.has(name)) {
          continue;
        }
        const rev = host.revs.get(name) ?? null;
        host.sent.add(name);
        host.post(
          record
            ? { op: "write", slot: name, version: record.version, value: record.value, rev }
            : { op: "clear", slot: name, rev },
        );
      } else if (storage) {
        safely(() =>
          record
            ? storage.setItem(
                prefix + name,
                JSON.stringify({ version: record.version, value: record.value }),
              )
            : storage.removeItem(prefix + name),
        );
      }
      dirty.delete(name);
    }
  }

  function schedule(name) {
    dirty.add(name);
    timer ??= setTimeout(flush, WRITE_DELAY_MS);
  }

  /** The framing page's answers: kept slots get their rev, newer ones replace what the game had. */
  function heard(message) {
    if (message.op === "written" && NAME.test(message.slot)) {
      host.revs.set(message.slot, message.rev);
      host.sent.delete(message.slot);
      host.adopted.get(message.slot)?.();
      host.adopted.delete(message.slot);
      if (dirty.has(message.slot)) {
        schedule(message.slot);
      }
      return;
    }
    const slots = slotsHanded(message);
    if (!slots) {
      return;
    }
    const names = Object.keys(slots).filter((name) => NAME.test(name));
    for (const name of names) {
      records.set(name, slots[name] ?? null);
      host.revs.set(name, slots[name]?.rev ?? null);
      host.sent.delete(name);
      dirty.delete(name);
    }
    if (names.length === 0) {
      return;
    }
    if (listeners.size === 0) {
      win.location?.reload?.();
      return;
    }
    for (const listener of listeners) {
      listener(names);
    }
  }
  host?.listen(heard);

  const flushOnHide = () => {
    if (win.document?.visibilityState !== "visible") {
      flush();
    }
  };
  win.addEventListener?.("pagehide", () => flush());
  win.document?.addEventListener?.("visibilitychange", flushOnHide);

  const named = new Set(records.keys());

  /** Every slot as kept, by name. */
  function list() {
    if (storage) {
      for (const [name] of slotsKept(storage, prefix)) {
        read(name);
      }
    }
    return Object.fromEntries(
      [...records].flatMap(([name, record]) =>
        record ? [[name, { version: record.version, value: record.value }]] : [],
      ),
    );
  }

  return {
    where,

    /**
     * A slot of the game's saves.
     * @param {string} name letters, digits, "-" and "_", at most 32
     * @param {object} [options]
     * @param {number} [options.version] the format the game writes now (default 1)
     * @param {unknown} [options.initial] the value before anything is kept (default null)
     * @param {(value: unknown, from: number) => unknown} [options.migrate] an earlier format to this one
     */
    slot(name, { version = 1, initial = null, migrate } = {}) {
      if (!NAME.test(name)) {
        throw new TypeError(
          `A save slot is named by letters, digits, "-" and "_" (at most 32): ${name}`,
        );
      }
      if (!named.has(name) && named.size >= MAX_SLOTS) {
        throw new RangeError(`A game keeps at most ${MAX_SLOTS} save slots.`);
      }
      named.add(name);
      let seen;
      let shown;
      return {
        name,
        get value() {
          const record = read(name);
          if (record !== seen) {
            seen = record;
            if (!record) {
              shown = structuredClone(initial);
            } else if (record.version < version && migrate) {
              shown = migrate(structuredClone(record.value), record.version);
            } else {
              shown = record.value;
            }
          }
          return shown;
        },
        /** Keeps `value`; false when it is not plain JSON or larger than 64 KB. */
        set(value) {
          let text;
          try {
            text = JSON.stringify(value);
          } catch {
            text = undefined;
          }
          if (text === undefined || new TextEncoder().encode(text).length > MAX_BYTES) {
            console.warn(
              `Save slot "${name}" was not kept: it must be plain JSON of at most 64 KB.`,
            );
            return false;
          }
          records.set(name, { version, value: JSON.parse(text) });
          schedule(name);
          return true;
        },
        clear() {
          records.set(name, null);
          schedule(name);
        },
      };
    },

    /** fn(names) runs when the framing page hands the game other slots; listening stops the reload. */
    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },

    /** Drops the listeners of the game version that is being replaced. */
    clearListeners() {
      listeners.clear();
    },

    /** Writes now what set() and clear() left waiting. */
    flush: () => flush(),

    /** For window.__game.saves: every slot as kept, by name. */
    list,

    /** For window.__game.saves: forgets one slot, or every slot. */
    clear(name) {
      for (const each of name ? [name] : Object.keys(list())) {
        records.set(each, null);
        dirty.add(each);
      }
      flush();
    },
  };
}

/**
 * The slots the page's hello handed over, each a record or null, into `records`.
 * @param {Record<string, any>} slots @param {Map<string, any>} records
 */
function keepHostSlots(slots, records) {
  for (const [name, record] of Object.entries(slots)) {
    if (NAME.test(name)) {
      records.set(name, record ?? null);
    }
  }
}

/** Where the slots go: "host", "local" or "memory". @param {unknown} host @param {unknown} storage */
function whereOf(host, storage) {
  if (host) {
    return "host";
  }
  return storage ? "local" : "memory";
}

/**
 * The slots this browser keeps under `prefix`, as [name, text].
 * @param {Storage} local @param {string} prefix
 * @returns {[string, string | null][]}
 */
function slotsKept(local, prefix) {
  /** @type {[string, string | null][]} */
  const found = [];
  for (let i = 0; i < local.length; i += 1) {
    const key = local.key(i);
    if (key?.startsWith(prefix) && NAME.test(key.slice(prefix.length))) {
      found.push([key.slice(prefix.length), local.getItem(key)]);
    }
  }
  return found;
}

/**
 * The slots a page's `conflict` or `changed` hands the game, by name; null for any other message.
 * @param {any} message
 */
function slotsHanded(message) {
  if (message.op === "conflict" && NAME.test(message.slot)) {
    return { [message.slot]: { version: message.version, value: message.value, rev: message.rev } };
  }
  if (message.op === "changed" && message.slots && typeof message.slots === "object") {
    return message.slots;
  }
  return null;
}

/** The framing page that keeps saves, when it answers the hello in time; null otherwise. */
function findHost(win, wait) {
  const parent = win.parent;
  if (!parent || parent === win || typeof win.addEventListener !== "function") {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    /** @type {string | null} */
    let origin = null;
    /** @type {((message: any) => void) | null} */
    let onMessage = null;
    const host = {
      slots: {},
      revs: new Map(),
      sent: new Set(),
      adopted: new Map(),
      // A page framed in a sandbox has no origin of its own ("null"), which no target can name.
      post: (message) =>
        safely(() =>
          parent.postMessage(
            { type: SAVE_MESSAGE, v: PROTOCOL, ...message },
            origin === "null" ? "*" : origin,
          ),
        ),
      listen: (fn) => {
        onMessage = fn;
      },
    };
    const timeout = setTimeout(() => {
      win.removeEventListener("message", receive);
      resolve(null);
    }, wait);
    function receive(event) {
      const message = event.data;
      if (event.source !== parent || message?.type !== SAVE_MESSAGE || message.v !== PROTOCOL) {
        return;
      }
      if (origin === null) {
        if (message.op !== "hello") {
          return;
        }
        clearTimeout(timeout);
        origin = event.origin;
        const slots = message.slots && typeof message.slots === "object" ? message.slots : {};
        host.slots = slots;
        for (const [name, record] of Object.entries(slots)) {
          host.revs.set(name, record?.rev ?? null);
        }
        resolve(host);
        return;
      }
      if (event.origin === origin) {
        onMessage?.(message);
      }
    }
    win.addEventListener("message", receive);
    try {
      parent.postMessage({ type: SAVE_MESSAGE, v: PROTOCOL, op: "hello" }, "*");
    } catch {
      clearTimeout(timeout);
      win.removeEventListener("message", receive);
      resolve(null);
    }
  });
}

/** localStorage when this page may write it; a sandboxed page throws on reading the property. */
function usableStorage(win) {
  try {
    const storage = win.localStorage;
    if (!storage) {
      return null;
    }
    const probe = storageKey("save-probe");
    storage.setItem(probe, "1");
    storage.removeItem(probe);
    return storage;
  } catch {
    return null;
  }
}

function parse(text) {
  if (typeof text !== "string") {
    return null;
  }
  try {
    const record = JSON.parse(text);
    return record && typeof record === "object" && Number.isFinite(record.version)
      ? { version: record.version, value: record.value }
      : null;
  } catch {
    return null;
  }
}

function safely(action) {
  try {
    return action();
  } catch {
    return null;
  }
}
