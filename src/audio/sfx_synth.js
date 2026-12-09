// Game sound effects made in code, from measured presets (synth_presets.json).
//
//   import { render, play, buffer } from "./sfx_synth.js";
//   import presets from "./synth_presets.json" with { type: "json" };   // or fetch() it
//   play(audio.context, audio.bus("sfx"), presets.coin, { rate: 1 + streak * 0.06 });
//
// render(preset, sampleRate) returns the samples (Float32Array, mono), the same in a game and in
// the measuring script: a preset sounds exactly as it was measured. Nothing here is random at
// play time; vary a repeated sound with `rate` (0.94 to 1.06) and `gain`.
//
// A preset is { seconds, loop?, layers: [...] }. A layer is one of
//   tone  { wave: sine|square|saw|triangle, f: [from, to] | notes: [[hz, seconds], ...], duty? }
//   fm    { f: [from, to], ratio, index: [from, to] }            a bell or a metallic ring
//   noise { color: white|pink|brown, filter?: [lp|hp|bp, fromHz, toHz, q] }
// with, on any layer: at (start, s), dur (s), amp, env: [attack s, decay s, hold s?] ("flat" for a
// loop), vib: [hz, semitones], am: [hz, depth 0..1], repeat: [count, every s].

const TAU = Math.PI * 2;

function noiseSource(color, seed) {
  let s = seed >>> 0, brown = 0, b0 = 0, b1 = 0, b2 = 0;
  const white = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2147483648 - 1; };
  if (color === "brown") {return () => { brown = (brown + 0.02 * white()) / 1.02; return brown * 3.5; };}
  if (color === "pink") {return () => {
    const w = white();
    b0 = 0.99765 * b0 + w * 0.099046; b1 = 0.963 * b1 + w * 0.2965164; b2 = 0.57 * b2 + w * 1.0526913;
    return (b0 + b1 + b2 + w * 0.1848) * 0.25;
  };}
  return white;
}

function wave(kind, phase, duty) {
  const p = phase - Math.floor(phase);
  if (kind === "square") {return p < (duty ?? 0.5) ? 1 : -1;}
  if (kind === "saw") {return 2 * p - 1;}
  if (kind === "triangle") {return 1 - 4 * Math.abs(p - 0.5);}
  return Math.sin(TAU * p);
}

function renderLayer(layer, out, rate, start, seed) {
  const total = out.length / rate;
  const dur = Math.min(layer.dur ?? total - start, total - start);
  const n = Math.max(0, Math.floor(dur * rate)), i0 = Math.floor(start * rate);
  const amp = layer.amp ?? 1;
  const flat = layer.env === "flat";
  const [attack, decay, hold] = flat ? [0, 0, 0] : [layer.env?.[0] ?? 0.002, layer.env?.[1] ?? dur, layer.env?.[2] ?? 0];
  const noise = layer.kind === "noise" ? noiseSource(layer.color ?? "white", seed) : null;
  let phase = 0, mod = 0, low = 0, band = 0;
  // stepped notes: where each one starts
  let steps = null;
  if (layer.notes) { steps = []; let t = 0; for (const [hz, len] of layer.notes) { steps.push([t, hz]); t += len; } }
  for (let i = 0; i < n && i0 + i < out.length; i++) {
    const t = i / rate, u = n > 1 ? i / (n - 1) : 0;
    let hz = 0;
    if (steps) { let k = 0; while (k + 1 < steps.length && steps[k + 1][0] <= t) {k++;} hz = steps[k][1]; }
    else if (layer.f) {hz = layer.f[0] * Math.pow(layer.f[1] / layer.f[0], u);}
    if (layer.vib) {hz *= Math.pow(2, (layer.vib[1] * Math.sin(TAU * layer.vib[0] * t)) / 12);}
    let v;
    if (layer.kind === "noise") {
      v = noise();
      if (layer.filter) {
        const [type, fa, fb, q] = layer.filter;
        const fc = Math.min(fa * Math.pow(fb / fa, u), rate / 6.5);
        const f = 2 * Math.sin((Math.PI * fc) / rate), damp = 1 / (q ?? 0.8);
        low += f * band; const high = v - low - damp * band; band += f * high;
        if (type === "lp") {v = low;} else if (type === "hp") {v = high;} else {v = band;}
      }
    } else if (layer.kind === "fm") {
      const index = layer.index[0] + (layer.index[1] - layer.index[0]) * u;
      mod += (hz * layer.ratio) / rate; phase += hz / rate;
      v = Math.sin(TAU * phase + index * Math.sin(TAU * mod));
    } else {
      phase += hz / rate;
      v = wave(layer.wave ?? "sine", phase, layer.duty);
    }
    let e = 1;
    if (!flat) {
      if (t < attack) {e = t / attack;} else if (t >= attack + hold) {e = Math.exp(-(t - attack - hold) / (decay / 4));}
      const tail = dur - t; if (tail < 0.004) {e *= tail / 0.004;}        // never end on a click
    }
    if (layer.am) {e *= 1 - layer.am[1] * (0.5 + 0.5 * Math.sin(TAU * layer.am[0] * t));}
    out[i0 + i] += v * e * amp;
  }
}

export function render(preset, rate = 44100) {
  const out = new Float32Array(Math.round(preset.seconds * rate));
  preset.layers.forEach((layer, index) => {
    const [count, every] = layer.repeat ?? [1, 0];
    for (let k = 0; k < count; k++) {renderLayer(layer, out, rate, (layer.at ?? 0) + k * every, 12345 + index * 977 + k * 131);}
  });
  if (preset.loop) {                                   // fold the last 30 ms over the first so the seam is silent
    const fade = Math.min(Math.floor(0.03 * rate), out.length >> 2), body = out.length - fade;
    for (let i = 0; i < fade; i++) { const w = i / fade; out[i] = out[i] * w + out[body + i] * (1 - w); }
    return level(out.subarray(0, body));
  }
  return level(out);
}

// One loudness for every preset, the library's: the sounding part at -20 dBFS RMS, peaks under -1 dBFS.
function level(x) {
  let peak = 0; for (const v of x) {peak = Math.max(peak, Math.abs(v));}
  if (!peak) {return x;}
  let sum = 0, count = 0; const floor = peak * 0.0032;
  for (const v of x) {if (Math.abs(v) > floor) { sum += v * v; count++; }}
  const rms = Math.sqrt(sum / Math.max(1, count));
  const gain = Math.min(0.1 / rms, 0.891 / peak);
  const y = new Float32Array(x.length); for (let i = 0; i < x.length; i++) {y[i] = x[i] * gain;}
  return y;
}

const cache = new WeakMap();
export function buffer(context, preset) {
  let made = cache.get(preset);
  if (!made || made.sampleRate !== context.sampleRate) {
    const data = render(preset, context.sampleRate);
    made = context.createBuffer(1, data.length, context.sampleRate);
    made.copyToChannel(data, 0);
    cache.set(preset, made);
  }
  return made;
}

export function play(context, destination, preset, { rate = 1, gain = 1, when = 0 } = {}) {
  const source = context.createBufferSource(), volume = context.createGain();
  source.buffer = buffer(context, preset); source.loop = !!preset.loop; source.playbackRate.value = rate;
  volume.gain.value = gain; source.connect(volume).connect(destination); source.start(when);
  return source;                                       // a loop: keep it, set playbackRate to follow speed, stop() it
}
