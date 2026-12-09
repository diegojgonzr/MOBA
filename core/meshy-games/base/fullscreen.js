// Fullscreen belongs to whatever holds the game, not to the game: the platform's game page has
// the button, and here is the key for it (Alt+Enter, Option+Enter on a Mac), which has to be
// heard inside the game's frame because that is where the keyboard is while someone plays.
//
// In a frame the page around it is asked first ({ type: "meshy-games:fullscreen" }): it knows whether
// it is fullscreen already and has its own way where the browser has none (a phone). A page
// that does not answer, or that the browser would not let do it, leaves it to this frame.
// Alone (the game's page opened by itself) the page does it.
//
// A game that wants a button of its own calls toggleFullscreen() from the click.

/** How long the page around is given to answer before this frame does it itself (ms). */
const ANSWER_MS = 250;
/**
 * The page's fullscreen state, under a key every copy of this file shares: a game holds this file
 * twice (the kit's, and the game SDK's, packages/sdk/src/base/fullscreen.js, kept byte for byte the
 * same). One key is heard once, and a page's answer stops the wait whichever copy asked.
 * @type {{ waiting: ReturnType<typeof setTimeout> | undefined, mounted: boolean }}
 */
const state =
  /** @type {any} */ (globalThis)[Symbol.for("meshy-games:fullscreen")] ??
  Object.defineProperty(globalThis, Symbol.for("meshy-games:fullscreen"), {
    value: { waiting: undefined, mounted: false },
    configurable: true,
  })[Symbol.for("meshy-games:fullscreen")];

function own() {
  if (document.fullscreenElement) {
    void document.exitFullscreen?.().catch(() => {});
  } else {
    void document.documentElement.requestFullscreen?.().catch(() => {});
  }
}

export function toggleFullscreen() {
  if (typeof document === "undefined") {
    return;
  }
  if (window.parent === window || document.fullscreenElement) {
    own();
    return;
  }
  window.parent.postMessage({ type: "meshy-games:fullscreen" }, "*");
  clearTimeout(state.waiting);
  state.waiting = setTimeout(own, ANSWER_MS);
}

export function mountFullscreen() {
  // mounted already, by this copy or the other: the key would toggle twice
  if (typeof document === "undefined" || state.mounted) {
    return () => {};
  }
  state.mounted = true;
  const onKey = (/** @type {KeyboardEvent} */ event) => {
    if (event.altKey && event.code === "Enter" && !event.repeat) {
      event.preventDefault();
      toggleFullscreen();
    }
  };
  const onMessage = (/** @type {MessageEvent} */ event) => {
    if (event.source !== window.parent || event.data?.type !== "meshy-games:fullscreen") {
      return;
    }
    // The page around answered: it did it, or (`enter`) it could not and this frame should.
    clearTimeout(state.waiting);
    if (event.data.enter) {
      // If the browser will not let this frame either, the page around falls back to its own way.
      const failed = () =>
        window.parent.postMessage({ type: "meshy-games:fullscreen", failed: true }, "*");
      if (typeof document.documentElement.requestFullscreen === "function") {
        document.documentElement.requestFullscreen().catch(failed);
      } else {
        failed();
      }
    }
  };
  window.addEventListener("keydown", onKey);
  window.addEventListener("message", onMessage);
  return () => {
    state.mounted = false;
    window.removeEventListener("keydown", onKey);
    window.removeEventListener("message", onMessage);
  };
}
