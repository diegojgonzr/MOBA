// How fast and how sharp a game draws on the machine that plays it, and only there: nothing here
// is saved with the game, so a game made on a slow machine plays in full on a fast one.
//
// A game draws no more than it is seen to: the picture's pixel ratio stops at 1.5 and a display of
// 110 Hz or more is drawn every other refresh (60 on 120 Hz, 72 on 144 Hz). Drawing every pixel of
// a 2x screen at 120 fps costs a laptop's graphics chip several times the power of this, for a
// difference few players see in a 3D scene; the page's text and HUD are the browser's and stay at
// the screen's own sharpness either way. A game that needs more says so in src/game.js:
//
//   export const pace = { pixelRatio: 2, frameRate: "display" };
//
// `pixelRatio` is the most the picture is drawn at (1 to 2; the screen's own when that is lower),
// `frameRate: "display"` draws every refresh while the machine keeps up. Either may be given alone.
//
// A frame can only be shown on a refresh, so the lower rate is a steady half of the display's and
// never a fixed number: 60 on a 144 Hz screen would land on every third refresh and give 48.
// Displays under 110 Hz are not halved. A game that draws every refresh and does not keep up
// (three seconds in a row under nine tenths of the display's rate) draws every other one for a
// minute, since a rate wandering below the display's looks worse than a steady one. Only below 60
// does the picture give way: three seconds in
// a row under 45 fps lower the resolution a step (a tenth of the full pixel ratio, down to six
// tenths), then turn shadows off; eight seconds in a row at 57 fps or more raise it a step again,
// so a busy moment does not lower it for good. A hidden page, whose frames the browser throttles,
// and a single long stall (a model loading) say nothing about the machine and are not counted.
//
// A paused game changes nothing a player watches: it is drawn ten times a second, enough for its
// pause screen, a resized window and a picture taken of it, and not counted either.

/** The most a picture is drawn at unless the game declares its own. */
export const PIXEL_RATIO = 1.5;
/** A display from this rate up is drawn every other refresh unless the game declares otherwise. */
const HALVED_FROM_HZ = 110;
/** A paused game's frames are at least this far apart (ms). */
const IDLE_MS = 100;
/** The display's rate is read again from this many refreshes, as the game runs. */
const RATE_SAMPLES = 120;

/**
 * What a game's `pace` export asks for, with the defaults for what it leaves out or misstates:
 * `pixelRatio` the most the picture is drawn at, `full` whether every refresh is drawn.
 */
export function paceOf(declared) {
  const ratio = declared?.pixelRatio;
  return {
    pixelRatio:
      typeof ratio === "number" && Number.isFinite(ratio)
        ? Math.min(Math.max(ratio, 0.65), 2)
        : PIXEL_RATIO,
    full: declared?.frameRate === "display",
    shadows: declared?.shadows !== false,
  };
}

/** Quality steps from the full pixel ratio: scales down cleanly and disables shadows when needed. */
export function qualitySteps(fullRatio, allowShadows = true) {
  if (!allowShadows) {
    return [1, 0.85, 0.72].map((scale) => ({ ratio: Math.max(0.75, fullRatio * scale), shadows: false }));
  }
  return [
    ...[1, 0.88, 0.78].map((scale) => ({ ratio: Math.max(0.85, fullRatio * scale), shadows: true })),
    { ratio: Math.max(0.75, fullRatio * 0.75), shadows: false },
  ];
}

const HELD_FOR_MS = 60_000;

/**
 * The display's refresh rate, from the median interval of a few frames while the loading screen
 * shows, when frames are light: a game's own frames cannot tell it, since a game that keeps up
 * with 90 fps on a 120 Hz screen draws at uneven intervals. 0 when it cannot be told (a hidden
 * page gets no frames).
 */
export function measureDisplayRate(frames = 40, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const intervals = [];
    let last = 0;
    const timeout = setTimeout(() => resolve(0), timeoutMs);
    const tick = (time) => {
      if (last) intervals.push(time - last);
      last = time;
      if (intervals.length < frames) {
        requestAnimationFrame(tick);
        return;
      }
      clearTimeout(timeout);
      const sorted = intervals.sort((a, b) => a - b);
      resolve(Math.round(1000 / sorted[Math.floor(sorted.length / 2)]));
    };
    requestAnimationFrame(tick);
  });
}

/**
 * The pacer of one page, for a display of `state.refresh` Hz (measureDisplayRate; 0 when unknown).
 * `state` carries over a hot update. `frame(time, idle)` runs at every display
 * frame and says whether to draw it (`idle` for a paused game); `watch(elapsed)` runs after each
 * drawn frame and returns the new quality step when it changes, or null. `full` draws every
 * refresh of a fast display (paceOf); `set` takes a game's new steps and rate on a hot update.
 */
export function createPacer(steps, state = {}, { full = false } = {}) {
  const s = Object.assign(
    {
      refresh: 0,
      held: false,
      heldAt: 0,
      last: 0,
      seen: 0,
      gaps: [],
      frames: 0,
      time: 0,
      slowAtDisplay: 0,
      slow: 0,
      fast: 0,
      step: 0,
    },
    state,
  );
  s.step = Math.min(s.step, steps.length - 1);
  /**
   * A faster display than the one measured at load: the page was hidden then (0), or the window
   * moved to a faster screen. `frame` is called at every refresh whether it draws or not, and a
   * refresh never comes sooner than the display's, so short gaps between calls can only mean a
   * faster display. The rate is never lowered from here: a game that drops frames has long gaps
   * too, and on a slower screen every other refresh of the old rate already draws every frame.
   */
  const observe = (time) => {
    const gap = time - s.seen;
    s.seen = time;
    if (!(gap > 2 && gap < 50)) {
      return;
    }
    s.gaps.push(gap);
    if (s.gaps.length < RATE_SAMPLES) {
      return;
    }
    const sorted = s.gaps.sort((a, b) => a - b);
    s.gaps = [];
    const rate = Math.round(1000 / sorted[Math.floor(sorted.length / 10)]);
    if (rate > s.refresh * 1.08) {
      s.refresh = rate;
    }
  };
  /** Whether the display is drawn every other refresh now. */
  const halved = () => s.refresh >= HALVED_FROM_HZ && (s.held || !full);

  return {
    state: s,
    get steps() {
      return steps;
    },
    get halved() {
      return halved();
    },
    /** A game's new quality steps and rate, keeping the step it was at where there is one. */
    set(nextSteps, next = {}) {
      steps = nextSteps;
      full = next.full === true;
      s.step = Math.min(s.step, steps.length - 1);
      if (!full) {
        s.held = false;
        s.slowAtDisplay = 0;
      }
    },
    /** Whether to draw the display frame at `time` (milliseconds); `idle` for a paused game. */
    frame(time, idle = false) {
      observe(time);
      if (s.held && time - s.heldAt > HELD_FOR_MS) {
        s.held = false;
      }
      // A refresh may come a little early: half a 240 Hz one of slack.
      if (idle && time - s.last < IDLE_MS - 2) {
        return false;
      }
      // Every other refresh: skip a frame that comes sooner than one and a half refreshes.
      if (halved() && time - s.last < (1000 / s.refresh) * 1.5) {
        return false;
      }
      s.last = time;
      return true;
    },
    /** After a drawn frame of `elapsed` seconds; `hidden` when the page cannot be seen. */
    watch(elapsed, hidden = false, now = 0) {
      if (hidden || elapsed > 0.25) {
        s.frames = 0;
        s.time = 0;
        return null;
      }
      s.frames += 1;
      s.time += elapsed;
      if (s.time < 1) {
        return null;
      }
      const fps = s.frames / s.time;
      s.frames = 0;
      s.time = 0;
      if (full && s.refresh >= HALVED_FROM_HZ && !s.held) {
        s.slowAtDisplay = fps < s.refresh * 0.9 ? s.slowAtDisplay + 1 : 0;
        if (s.slowAtDisplay >= 3) {
          s.held = true;
          s.heldAt = now;
          s.slowAtDisplay = 0;
        }
      }
      s.slow = fps < 45 ? s.slow + 1 : 0;
      // Sharpness comes back once the game keeps its rate: every other refresh of a 110 Hz
      // display is 55 a second, which a fixed 57 would never count as kept.
      const kept = Math.min(57, (halved() ? s.refresh / 2 : 60) * 0.95);
      s.fast = fps >= kept ? s.fast + 1 : 0;
      if (s.slow >= 3 && s.step < steps.length - 1) {
        s.step += 1;
      } else if (s.fast >= 8 && s.step > 0) {
        s.step -= 1;
      } else {
        return null;
      }
      s.slow = 0;
      s.fast = 0;
      return s.step;
    },
  };
}
