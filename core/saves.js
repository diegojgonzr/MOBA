// What a player keeps between visits: the game SDK's saves (core/meshy-games/base/saves.js, synced from
// meshy-game-platform's packages/sdk), here at the path games made earlier import. See that file.
//
//   const progress = saves.slot("progress", { version: 1, initial: { level: 1 } });
export * from "./meshy-games/base/saves.js";
