// A localStorage key of this game's own: games served from one site share its storage. It names
// the game's folder, not its version: a published game is served from a folder per version
// (`<slug>/v3/`) or from `<slug>/latest/`, and what a player kept must outlive an update. The
// same keys as the Desktop template's core/paths.js, which takes them from here, so what a game
// kept before it held this package is found again.
//
//   localStorage.getItem(storageKey("save:progress"))

/** @param {string} name */
export const storageKey = (name) => `${gameFolder()}:${name}`;

/** The page's folder without its file name and without a version folder at its end. */
function gameFolder() {
  if (!globalThis.location) {
    return "/";
  }
  const { pathname } = new URL(globalThis.document?.baseURI ?? globalThis.location.href);
  return pathname.replace(/[^/]*$/, "").replace(/(?<=\/)(?:latest|v[1-9]\d*)\/$/, "");
}
