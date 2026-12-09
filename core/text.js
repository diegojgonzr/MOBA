// The game's text in the player's language: the game SDK's createText (core/meshy-games/base/text.js,
// synced from meshy-game-platform's packages/sdk, which says how a language is chosen and how the
// page around changes it), with the tables of this game's text/ folder. Every text a player reads
// is in text/<code>.json, one flat table per language, keys under `game.` (what the game draws) and
// `page.` (`page.title`, `page.loading`); the main table is the page's <html lang>.
//
//   import { t, onLanguage } from "../core/text.js";
//   label.textContent = t("game.score", { n: 3 });   // "Score {n}" → "Score 3"
//   onLanguage(() => drawHud());                       // draw the words again after a switch

import { createText } from "./meshy-games/base/text.js";

export { LANGUAGE_MESSAGE, LANGUAGE_VERSION, createText } from "./meshy-games/base/text.js";

// The page's own text, with the tables of this game's text/ folder, which the build bundles. A
// table edited while the game is built comes back here as a new copy of this module, which keeps
// the language spoken.
const page = createText({
  tables: import.meta.glob("../text/*.json", { eager: true, import: "default" }),
  languages: Object.values(
    import.meta.glob("../meshy-game.json", { eager: true, import: "default" }),
  )[0]?.languages,
  prefer: import.meta.hot?.data?.language,
});
import.meta.hot?.dispose((data) => {
  data.language = page.language();
  page.stop();
});

/** The runtime calls it once, behind the loading screen, before the game is created. */
export const startText = () => page.start();
export const t = page.t;
export const language = page.language;
export const languages = page.languages;
export const onLanguage = page.onLanguage;
export const setLanguage = page.setLanguage;
/** The runtime calls it before each version of the game is created. */
export const clearTextListeners = page.clearListeners;
