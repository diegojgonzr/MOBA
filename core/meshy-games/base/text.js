// The game's text in the player's language. Every text a player reads is in text/<code>.json in
// the game's folder, one flat table per language, keys under `game.` (what the game draws) and
// `page.` (`page.title`, `page.loading`); the main table is the page's <html lang>.
//
//   const text = createText({ tables, languages });   the game's wiring makes one for its page
//   await text.start();                                 (the Desktop template's core/text.js, which
//   label.textContent = text.t("game.score", { n: 3 }); bundles text/*.json with the build)
//   text.onLanguage(() => drawHud());                   draw the words again after a switch
//
// The tables in text/ are part of the build. The game speaks the languages meshy-game.json lists
// (`languages`) that have a table of its words; without the list, every table of its words. A
// table of only its rules' names (`rules.*`) is for the platform's room card, not a language of
// the game. The language is the first of: the address's `?lang=`, the one this page's player
// picked here, the browser's languages, English, the main language; each tried also as its near
// relative (zh and zh-Hant, pt-BR and pt-PT), among the languages the game speaks. `?lang=x-pseudo` shows the main
// text about 40% longer between marks, to check a layout holds longer languages.
//
// The page around a framed game may change the language while it plays:
// `{ type: "meshy-games:language", v: 1, language: "<code>" | null }` from window.parent (null:
// follow the page's own; `v` is the message's version, and one without it is version 1). setLanguage(code), for the game's own language menu, asks the page around the
// same way, so the room and the game change together. A page by itself posts the message to
// itself, as the multiplayer kit's room menu does, and switches and remembers what it hears.
// Elements with `data-text="<key>"` (the loading screen's words) are filled in on each switch.
// Text always goes into the page as text, never as HTML.

import { storageKey } from "./storage.js";
import { NEAR, PSEUDO, formatText, pseudo, readTag, tagOf } from "./text-format.js";

export const LANGUAGE_MESSAGE = "meshy-games:language";
/** The language message's version (core/meshy-games/meshy-games.json `language`). */
export const LANGUAGE_VERSION = 1;

/** A table as it may be: flat, every value a string. */
function readTable(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  return Object.fromEntries(Object.entries(value).filter(([, text]) => typeof text === "string"));
}

/** Whether a table holds the game's words, not only its rules' names. */
const hasWords = (table) => Object.keys(table).some((key) => !key.startsWith("rules."));

/**
 * The language a table is for, from its file's name as the build's glob gives it
 * ("../text/zh-Hant.json") or a code: only a file named exactly by a code, as packaging reads it.
 */
function tableLanguage(name) {
  const code = String(name)
    .replace(/^.*\//, "")
    .replace(/\.json$/i, "");
  return code !== PSEUDO && readTag(code) === code ? code : undefined;
}

/**
 * The text of a page. `tables` are the tables the build holds, by file (`../text/<code>.json`) or
 * by code; `languages` the languages the game is played in, as meshy-game.json lists them; `win`
 * the page.
 * @param {{ tables?: Record<string, unknown>, languages?: string[], win?: any, prefer?: string }} [options]
 */
export function createText({ tables = {}, languages, win = globalThis, prefer } = {}) {
  const bundled = Object.fromEntries(
    Object.entries(tables).flatMap(([name, table]) => {
      const language = tableLanguage(name);
      const read = readTable(table);
      return language && read ? [[language, read]] : [];
    }),
  );
  const framed = Boolean(win.parent && win.parent !== win);
  const asked = () => new URLSearchParams(win.location?.search ?? "").get("lang");
  const browser = () => [...(win.navigator?.languages ?? [win.navigator?.language])];
  const listeners = new Set();
  let main = readTag(win.document?.documentElement?.lang);
  let available = [];
  let current;
  /** @type {Record<string, string>} */
  let table = {};
  let switches = 0;
  let heard = 0;
  let started;

  const remembered = () => {
    try {
      return win.localStorage?.getItem(storageKey("language")) ?? null;
    } catch {
      return null;
    }
  };
  const remember = (code) => {
    try {
      if (code) {
        win.localStorage?.setItem(storageKey("language"), code);
      } else {
        win.localStorage?.removeItem(storageKey("language"));
      }
    } catch {
      // A page without storage keeps the choice for this visit.
    }
  };

  /** The first of `wanted` the game speaks, itself or its near relative; else English, else main. */
  function choose(wanted) {
    for (const tag of wanted) {
      const code = readTag(tag);
      if (code === PSEUDO) {
        return PSEUDO;
      }
      for (const candidate of [code, NEAR[code]]) {
        if (candidate && available.includes(candidate)) {
          return candidate;
        }
      }
    }
    return available.includes("en") ? "en" : main;
  }

  /** Fills the page's own words: its title, its language and each element marked data-text. */
  function fillPage() {
    const document = win.document;
    if (!document?.documentElement) {
      return;
    }
    document.documentElement.lang = tagOf(current === PSEUDO ? main : current);
    if (lookup("page.title") !== undefined) {
      document.title = text("page.title");
    }
    for (const element of /** @type {HTMLElement[]} */ ([
      ...(document.querySelectorAll?.("[data-text]") ?? []),
    ])) {
      if (lookup(element.dataset.text) !== undefined) {
        element.textContent = text(element.dataset.text);
      }
    }
  }

  /** Speaks `code`: its table in place first, then the page's words, then the game is told. */
  async function speak(code) {
    const call = ++switches;
    const next = code === PSEUDO ? (bundled[main ?? ""] ?? {}) : (bundled[code] ?? {});
    if (call !== switches) {
      return;
    }
    const changed = current !== undefined && current !== code;
    current = code;
    table = next;
    fillPage();
    if (changed) {
      for (const fn of [...listeners]) {
        try {
          fn(code);
        } catch (error) {
          console.error(error);
        }
      }
    }
  }

  function lookup(key) {
    return table[key] ?? bundled[main ?? ""]?.[key];
  }

  /** The text of `key` in the language spoken now, the main language's where it has none. */
  function text(key, values) {
    const own = table[key];
    const found = own ?? bundled[main ?? ""]?.[key];
    if (found === undefined) {
      return key;
    }
    const spoken = own !== undefined && current !== PSEUDO ? current : main;
    const filled = formatText(found, values, tagOf(spoken ?? "en"));
    return current === PSEUDO ? pseudo(filled) : filled;
  }

  /**
   * A language from the page around (framed), or a choice announced in this page (by itself:
   * the multiplayer kit's room menu, or setLanguage), which is remembered here.
   */
  function hear(event) {
    if (event?.source !== win.parent || event.data?.type !== LANGUAGE_MESSAGE) {
      return;
    }
    heard += 1;
    const { language } = event.data;
    if (!framed && (language === null || readTag(language))) {
      remember(language === null ? null : readTag(language));
    }
    if (language === null) {
      void speak(choose([asked(), ...browser()]));
    } else if (readTag(language)) {
      void speak(choose([language, ...browser()]));
    }
  }

  return {
    /** Finds the languages the game speaks and speaks the player's; never rejects. */
    start() {
      started ??= (async () => {
        main = main && bundled[main ?? ""] ? main : (Object.keys(bundled)[0] ?? main ?? "en");
        const listed = Array.isArray(languages) ? languages.map(readTag) : undefined;
        const spoken = Object.keys(bundled).filter(
          (code) => hasWords(bundled[code]) && (!listed || listed.includes(code)),
        );
        available = [...new Set([main, ...spoken])];
        win.addEventListener?.("message", hear);
        await speak(choose([prefer, asked(), remembered(), ...browser()]));
      })();
      return started;
    },
    /** Stops hearing messages: a newer copy of this module took over. */
    stop: () => win.removeEventListener?.("message", hear),
    t: text,
    /** The language spoken now: a code of core/text-format.js's LANGUAGES, or "x-pseudo". */
    language: () => current ?? main ?? "en",
    /** The languages the game speaks, its main one first. */
    languages: () => [...available],
    /** Calls `fn(code)` after each switch, once the new table is in; answers how to stop. */
    onLanguage(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    clearListeners: () => listeners.clear(),
    /**
     * The player picked a language in the game (null: follow the page). A framed game asks the
     * page around, which answers with the language to speak. By itself it announces the choice
     * in this page, where the multiplayer kit's room hears it too, and switches.
     */
    setLanguage(code) {
      const language = code === null ? null : readTag(code);
      if (language === undefined) {
        return;
      }
      const wanted = choose([language ?? asked(), ...browser()]);
      if (framed) {
        win.parent.postMessage({ type: LANGUAGE_MESSAGE, v: LANGUAGE_VERSION, language }, "*");
        // A page around that does not answer (an older one) leaves the switch to the game, which
        // tells the multiplayer kit in this page, as a page by itself does.
        const before = heard;
        setTimeout(() => {
          if (heard === before) {
            win.postMessage?.({ type: LANGUAGE_MESSAGE, v: LANGUAGE_VERSION, language }, "*");
            void speak(wanted);
          }
        }, 1000);
        return;
      }
      remember(language);
      win.postMessage?.({ type: LANGUAGE_MESSAGE, v: LANGUAGE_VERSION, language }, "*");
      void speak(wanted);
    },
  };
}
