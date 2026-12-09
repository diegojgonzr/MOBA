// What a game's text says, with its values filled in, and which language a tag names. Plain
// functions with no page, so the packaging scripts read a game's tables with the same rules the
// page shows them by (core/text.js).
//
//   "Score {n}"                                       {n} is the value named n, as text
//   "{n, plural, =0 {No lives} one {# life} other {# lives}}"
//                                                     an exact =N first, then the language's
//                                                     plural category, then other; # is the number
//
// Nothing is quoted: a text cannot show a literal brace.

/** Every language a game may speak: the codes Meshy's website uses (`ph` is Filipino). */
export const LANGUAGES = [
  "cs",
  "de",
  "en",
  "es",
  "fr",
  "hi",
  "id",
  "it",
  "ja",
  "ko",
  "ms",
  "nl",
  "ph",
  "pl",
  "pt-BR",
  "pt-PT",
  "ru",
  "sv",
  "th",
  "tr",
  "uk",
  "vi",
  "zh",
  "zh-Hant",
];

/** The language that shows the main one's text stretched and marked, for checking a layout. */
export const PSEUDO = "x-pseudo";

/**
 * Tags whose language is not their first subtag, read as Desktop reads a system's: Portuguese
 * outside Portugal is Brazil's, Chinese in the traditional script or set in Taiwan, Hong Kong or
 * Macao is Traditional, and Filipino is `fil` or `tl` where the website says `ph`.
 */
const READ_AS = {
  pt: "pt-BR",
  fil: "ph",
  tl: "ph",
  "zh-hant": "zh-Hant",
  "zh-tw": "zh-Hant",
  "zh-hk": "zh-Hant",
  "zh-mo": "zh-Hant",
};

/** The same language in another script or country, tried when a version does not have the one asked. */
export const NEAR = { zh: "zh-Hant", "zh-Hant": "zh", "pt-BR": "pt-PT", "pt-PT": "pt-BR" };

/**
 * The language of a tag such as "en-US", "zh-TW", "pt" or a code ("zh-Hant", "ph"), from its most
 * specific part; undefined for none of LANGUAGES. PSEUDO is read as itself.
 * @param {unknown} tag
 * @returns {string | undefined}
 */
export function readTag(tag) {
  if (typeof tag !== "string") {
    return undefined;
  }
  if (tag.toLowerCase() === PSEUDO) {
    return PSEUDO;
  }
  const parts = tag.toLowerCase().split(/[-_]/);
  for (let end = parts.length; end > 0; end -= 1) {
    const candidate = parts.slice(0, end).join("-");
    const match = READ_AS[candidate] ?? LANGUAGES.find((code) => code.toLowerCase() === candidate);
    if (match) {
      return match;
    }
  }
  return undefined;
}

/** The BCP 47 tag of a code, for `Intl` and a page's `lang`. */
export const tagOf = (code) => (code === "ph" ? "fil" : code);

/** Where the brace opened at `from` closes, or -1. */
function closing(text, from) {
  let depth = 0;
  for (let at = from; at < text.length; at += 1) {
    if (text[at] === "{") {
      depth += 1;
    } else if (text[at] === "}" && --depth === 0) {
      return at;
    }
  }
  return -1;
}

const PLACEHOLDER = /^\s*([A-Za-z_][\w.]*)\s*(?:,\s*plural\s*,([\s\S]*))?$/;
const BRANCH = /^\s*(=\d+(?:\.\d+)?|zero|one|two|few|many|other)\s*\{/;

/** A plural's branches by selector, or a reason it is not one. */
function branches(body) {
  const found = new Map();
  let rest = body;
  while (rest.trim()) {
    const head = BRANCH.exec(rest);
    const open = head ? head[0].length - 1 : -1;
    const close = head ? closing(rest, open) : -1;
    if (close < 0) {
      return "a plural's branches are `one {…}`, `other {…}` or `=0 {…}`";
    }
    found.set(/** @type {RegExpExecArray} */ (head)[1], rest.slice(open + 1, close));
    rest = rest.slice(close + 1);
  }
  return found.has("other") ? found : "a plural needs an `other {…}` branch";
}

/**
 * Why `text` is not a well-formed game text, or undefined when it is: braces close, a
 * placeholder is a name, and a plural has an `other` branch.
 * @param {string} text
 */
export function textProblem(text) {
  for (let at = 0; at < text.length; at += 1) {
    if (text[at] === "}") {
      return "a `}` closes nothing";
    }
    if (text[at] !== "{") {
      continue;
    }
    const end = closing(text, at);
    if (end < 0) {
      return "a `{` is never closed";
    }
    const parts = PLACEHOLDER.exec(text.slice(at + 1, end));
    if (!parts) {
      return "a placeholder is `{name}` or `{name, plural, …}`";
    }
    if (parts[2] !== undefined) {
      const found = branches(parts[2]);
      if (typeof found === "string") {
        return found;
      }
      for (const branch of found.values()) {
        const inner = textProblem(branch);
        if (inner) {
          return inner;
        }
      }
    }
    at = end;
  }
  return undefined;
}

const pluralRules = new Map();
/** The plural category of `n` in a language. */
function category(n, tag) {
  try {
    if (!pluralRules.has(tag)) {
      pluralRules.set(tag, new Intl.PluralRules(tag));
    }
    return pluralRules.get(tag).select(n);
  } catch {
    return n === 1 ? "one" : "other";
  }
}

/**
 * The text with its placeholders filled from `values`, plurals chosen by the language `tag`. A
 * placeholder without a value stays as written, so a missing value shows rather than vanishes.
 * @param {string} text
 * @param {Record<string, unknown>} [values]
 * @param {string} [tag]
 * @returns {string}
 */
export function formatText(text, values = {}, tag = "en") {
  let out = "";
  for (let at = 0; at < text.length; at += 1) {
    const end = text[at] === "{" ? closing(text, at) : -1;
    if (end < 0) {
      out += text[at];
      continue;
    }
    const whole = text.slice(at, end + 1);
    at = end;
    const parts = PLACEHOLDER.exec(whole.slice(1, -1));
    const value = parts ? values[parts[1]] : undefined;
    const body = parts?.[2];
    if (value === undefined || value === null) {
      out += whole;
    } else if (body === undefined) {
      out += String(/** @type {string | number} */ (value));
    } else {
      const found = branches(body);
      const n = Number(value);
      const branch =
        typeof found === "string"
          ? undefined
          : (found.get(`=${n}`) ?? found.get(category(n, tag)) ?? found.get("other"));
      out +=
        branch === undefined
          ? whole
          : formatText(branch.replaceAll("#", n.toLocaleString(tag)), values, tag);
    }
  }
  return out;
}

/**
 * A text about 40% longer, between marks, for seeing whether a layout holds longer languages
 * without translating anything.
 * @param {string} text
 */
export function pseudo(text) {
  const longer = Math.ceil(Array.from(text).length * 0.4);
  return `⟦${text}${"·".repeat(Math.max(longer - 2, 1))}⟧`;
}
