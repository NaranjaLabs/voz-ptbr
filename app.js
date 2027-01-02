// The page: controls, playback state, statistics, WAV export and the score (the drawing of the phonemes).
// Speech itself comes from worker.js; gapless playback from player.js (global livePlayer).

const $ = (id) => document.getElementById(id);
const el = Object.fromEntries(["text", "mirror", "count", "clear", "speed", "speedValue", "speak", "speakLabel", "state",
  "status", "detail", "engine", "retry", "rail", "download", "lines", "phonemesEmpty", "modKey", "instrument",
  "statAudio", "statModel", "statFactor", "statProvider"].map((id) => [id, $(id)]));
const number = (value, digits = 0) =>
  value.toLocaleString("pt-BR", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const PROVIDERS = { webgpu: "WebGPU", wasm: "WASM" };
const calm = matchMedia("(prefers-reduced-motion: reduce)");

/* ---------------------------------------------------------------- state */

let worker, ready = false;
let context, player;
let request = 0;          // the newest request; messages with any other id are stale
let working = 0;          // the id the worker is still busy with, 0 when it is free
let waiting = null;       // a request held back until the worker is free
let generating = false;   // the newest request has not finished yet
let whole = null;         // AudioBufferSource of the whole clip, when the live playback was refused
let clip = null;          // { audio, rate, voice } of the last finished request
let tracks = [];          // spoken sentences: { index, start, duration, levels, glyphs, x, width, line }
let ranges = null;        // [from, to] of each sentence in the textarea, null when they no longer match
let current = -1;         // index in `tracks` of the sentence being heard

const busy = () => generating || Boolean(whole) || Boolean(player && player.playing);

function say(text, kind = "ready", detail = "") {
  if (el.status.textContent !== text) el.status.textContent = text;   // only real changes reach a screen reader
  el.detail.textContent = detail;
  el.state.dataset.kind = kind;
}

/* ---------------------------------------------------------------- worker */

function start(provider) {
  if (worker) worker.terminate();
  ready = false; working = 0; waiting = null;
  el.retry.hidden = true;
  el.rail.setAttribute("role", "progressbar");
  say("Preparando o gerador de voz", "loading");
  worker = new Worker("worker.js", { type: "module" });
  worker.onmessage = ({ data }) => receive[data.type]?.(data);
  worker.onerror = (event) => {
    event.preventDefault();
    console.error("worker:", event.message);
    if (ready) receive.error({ id: working || request, message: event.message });
    else failed();
  };
  worker.postMessage({ type: "load", provider });
  render();
}

function failed() {
  score.load(0);
  el.rail.classList.remove("waiting");
  el.rail.style.setProperty("--done", 0);
  say("Não foi possível carregar o gerador de voz. Verifique a conexão.", "error");
  el.retry.hidden = false;
}

const receive = {
  status({ text, progress }) {
    if (ready) return;
    const known = typeof progress === "number";
    say(text, "loading", known ? `${Math.round(progress * 100)}%` : "");
    el.rail.classList.toggle("waiting", !known);
    el.rail.style.setProperty("--done", known ? progress : 0);
    if (known) el.rail.setAttribute("aria-valuenow", Math.round(progress * 100));
    else el.rail.removeAttribute("aria-valuenow");
    // The drawing is coloured in as the files arrive; the model is most of the measurable wait.
    if (/modelo/i.test(text)) score.load(known ? 0.1 + progress * 0.6 : 0.8);
  },

  ready({ provider, sampleRate }) {
    ready = true;
    el.rail.classList.remove("waiting");
    el.rail.removeAttribute("role");
    el.rail.removeAttribute("aria-valuenow");
    el.rail.style.setProperty("--done", 0);
    el.engine.textContent = `${PROVIDERS[provider] || provider}, ${number(sampleRate / 1000)} kHz`;
    say("Pronto para falar");
    score.load(1);
    render();
  },

  sentence({ id, index, total, phonemes, audio, sampleRate }) {
    if (id !== request || !generating) return;    // an older request, or one that was stopped
    if (ranges && ranges.length !== total) ranges = null;
    // The same start the player computes (its 50 ms lead included), kept here to follow the sound on screen.
    const last = tracks[tracks.length - 1];
    const begins = Math.max(last ? last.start + last.duration : 0, context.currentTime + 0.05);
    player.add(audio, sampleRate);
    const line = document.createElement("li");
    line.textContent = readable(phonemes);
    el.lines.append(line);
    el.phonemesEmpty.hidden = true;
    tracks.push({ index, line, start: begins, duration: audio.length / sampleRate, levels: envelope(audio, sampleRate),
                  glyphs: glyphsOf(phonemes.split(" ")) });
    score.arrange();
    say("Falando", "speaking");
    score.wake();
  },

  done(data) {
    release(data.id);
    if (data.id !== request || !generating) return;
    const seconds = data.audio.length / data.sampleRate;
    clip = { audio: data.audio, rate: data.sampleRate, voice: clipVoice };
    generating = false;
    el.statAudio.textContent = `${number(seconds, 2)} s`;
    el.statModel.textContent = data.modelTime < 1000 ? `${number(data.modelTime)} ms` : `${number(data.modelTime / 1000, 2)} s`;
    el.statFactor.textContent = `${number(seconds * 1000 / Math.max(data.modelTime, 0.1), 1)}×`;
    el.statProvider.textContent = PROVIDERS[data.provider] || data.provider;
    if (!player.end()) playWhole(clip);
    render();
  },

  error({ id, message, plain }) {
    if (id === undefined) { console.error("load:", message); failed(); return; }
    release(id);
    if (id !== request || !generating) return;
    if (!plain) console.error("speak:", message);
    generating = false;
    player.stop();
    render();
    say(plain ? message : "Não foi possível gerar a voz. Tente de novo.", "error");
  },
};

// The ONNX session breaks if a second run starts during the first ("Session already started"), so the worker gets
// one request at a time. Only the newest waiting request is kept.
function submit(message) {
  if (working) { waiting = message; return; }
  working = message.id;
  worker.postMessage(message);
}
function release(id) {
  if (id !== working) return;
  working = 0;
  if (waiting) { const next = waiting; waiting = null; submit(next); }
}

/* ---------------------------------------------------------------- speaking */

let clipVoice = "F";

function speak() {
  if (!ready) return;
  const text = el.text.value;
  if (!text.trim()) {
    stop();
    say("Escreva alguma coisa para a voz ler", "error");
    el.text.focus();
    return;
  }
  // Created here, inside a click or a key press: browsers refuse sound elsewhere.
  context ||= new (window.AudioContext || window.webkitAudioContext)();
  player ||= livePlayer(context, settle);
  silenceWhole();
  request += 1;
  generating = true;
  tracks = []; clip = null; current = -1;
  ranges = sentenceRanges(text);
  el.lines.replaceChildren();
  player.begin();
  const voice = Number(new FormData(el.instrument).get("voice"));
  clipVoice = voice ? "M" : "F";
  submit({ type: "speak", id: request, text, voice, speed: Number(el.speed.value) });
  score.sketch(text);
  say("Gerando a voz", "speaking");
  render();
}

function stop() {
  if (!busy()) return;
  waiting = null;
  generating = false;
  silenceWhole();
  player.stop();
  settle();
}

function silenceWhole() {
  if (!whole) return;
  whole.onended = null;
  try { whole.stop(); } catch { /* it had already ended */ }
  whole.disconnect();
  whole = null;
}

// Used when the live player had nothing it was allowed to play: the whole clip, from the start.
async function playWhole({ audio, rate }) {
  const id = request;
  const buffer = context.createBuffer(1, audio.length, rate);
  buffer.copyToChannel(audio, 0);
  const source = whole = context.createBufferSource();
  source.buffer = buffer;
  source.connect(context.destination);
  source.onended = () => { source.disconnect(); if (whole === source) { whole = null; settle(); } };
  try {
    // A refusing browser may leave resume() pending for good instead of rejecting it.
    await Promise.race([context.resume(), new Promise((_, no) => setTimeout(no, 2000, new Error("resume() timed out")))]);
    if (whole !== source || id !== request) return;
    let when = context.currentTime + 0.05;
    source.start(when);
    for (const track of tracks) { track.start = when; when += track.duration; }
    say("Falando", "speaking");
    score.wake();
  } catch (error) {
    console.error("audio:", error);
    if (whole !== source) return;
    whole = null;
    render();
    say("O navegador bloqueou o som. Clique em Ouvir de novo ou baixe o WAV.", "error");
  }
}

// Called by the player whenever `playing` may have changed.
function settle() {
  if (busy()) return;
  if (el.state.dataset.kind === "speaking") say("Pronto para falar");
  focusSentence(-1);
  render();
  score.wake();
}

function render() {
  const on = busy();
  el.speak.disabled = !ready;
  el.speak.classList.toggle("busy", on);
  el.speakLabel.textContent = on ? "Parar" : "Ouvir";
  el.download.disabled = !clip;
  el.clear.disabled = !el.text.value;
  if (!on && ready) el.rail.style.setProperty("--done", 0);
}

/* ---------------------------------------------------------------- following the text */

// Where each sentence sits in the textarea. Same rule as sentences() in worker.js; if the counts ever differ,
// the highlight is simply left out.
const ABBREVIATION = /(?:(?<![\p{L}\p{N}_])(?:dr|dra|prof|profa|sr|sra|srta|av|tel|obs|etc|ex|nº|vs)|(?<![\p{L}\p{N}_])\p{L})\.$/iu;
function sentenceRanges(text) {
  const found = [];
  const push = (from, to) => { if (/[\p{L}\p{N}]/u.test(text.slice(from, to))) found.push([from, to]); };
  let from = text.length - text.trimStart().length;
  for (const gap of text.matchAll(/(?<=[.!?…]["')\]]?)\s+(?=["'(\[]?[A-Z0-9À-ÖØ-Ý])/g)) {
    if (gap.index < from || ABBREVIATION.test(text.slice(from, gap.index))) continue;
    push(from, gap.index);
    from = gap.index + gap[0].length;
  }
  push(from, text.trimEnd().length);
  return found;
}

function reflect(range) {
  const text = el.text.value;
  // A trailing newline has no height in a div; the zero-width space gives it one.
  if (!range) { el.mirror.textContent = text + "\u200b"; return; }
  const mark = document.createElement("mark");
  mark.textContent = text.slice(...range);
  el.mirror.replaceChildren(text.slice(0, range[0]), mark, text.slice(range[1]) + "\u200b");
  const paper = el.mirror.closest(".paper");
  const top = mark.offsetTop - paper.offsetTop, bottom = top + mark.offsetHeight;
  if (paper.scrollHeight > paper.clientHeight && (top < paper.scrollTop || bottom > paper.scrollTop + paper.clientHeight))
    paper.scrollTo({ top: top - 12, behavior: calm.matches ? "auto" : "smooth" });
}

function focusSentence(position) {
  if (position === current) return;
  tracks[current]?.line.classList.remove("now");
  current = position;
  const track = tracks[position];
  track?.line.classList.add("now");
  reflect(track && ranges ? ranges[track.index] : null);
  if (track && busy()) el.detail.textContent = ranges && ranges.length > 1 ? `frase ${track.index + 1} de ${ranges.length}` : "";
}

const readable = (phonemes) => phonemes.split(" ").filter((s) => !/^<(bos|eos|pad)>$/.test(s))
  .map((s) => (s === "<sp>" ? " " : s === "<unk>" ? "?" : /^[,.?!;:…]$/.test(s) ? s + " " : s === "—" ? " — " : s)).join("").trim();

/* ---------------------------------------------------------------- score */

// One shape per phoneme. `w` is the width it takes and `t` its share of the sentence's time, both rough: the model
// does not report durations. Sizes are fractions of the drawing's height.
const VOWELS = { a: [0.27, 1], ɐ: [0.21, 0.86], ɛ: [0.19, 0.66], ɔ: [0.19, 0.66], e: [0.165, 0.46], o: [0.165, 0.46], i: [0.12, 0.2], u: [0.12, 0.2] };
const STOPS = { p: 0, b: 1, t: 0, d: 1, k: 0, ɡ: 1 };
const HISSES = { f: 0, v: 1, s: 0, z: 1, ʃ: 0, ʒ: 1, x: 0 };
const REACH = { p: "low", b: "low", f: "low", v: "low", k: "high", ɡ: "high", x: "high" };   // lips below, throat above
const NASALS = { m: 1, n: 0.62, ɲ: 0.3 };

function glyphsOf(symbols) {
  const glyphs = [];
  for (const symbol of symbols) {
    const stressed = symbol.startsWith("ˈ");
    const phone = stressed ? symbol.slice(1) : symbol;
    const plain = phone.normalize("NFD").replace(/\u0303/g, "");
    const hollow = plain !== phone.normalize("NFD");
    if (VOWELS[plain]) {
      const [r, low] = VOWELS[plain];
      const radius = r * (stressed ? 1.12 : 0.9);
      glyphs.push({ kind: hollow ? "ring" : "disc", r: radius, low, w: radius * 2, t: stressed ? 1.6 : 1.05 });
    } else if (plain in STOPS) glyphs.push({ kind: "bar", bar: STOPS[plain] ? 0.13 : 0.055, reach: REACH[plain], w: STOPS[plain] ? 0.13 : 0.055, t: 0.8 });
    else if (plain in HISSES) {
      const stripe = HISSES[plain] ? 0.042 : 0.024;
      glyphs.push({ kind: "stripes", bar: stripe, n: 3, reach: REACH[plain], w: stripe * 3 + 0.036 * 2, t: 1.1 });
    } else if (plain === "tʃ" || plain === "dʒ") glyphs.push({ kind: "burst", bar: plain === "dʒ" ? 0.13 : 0.055, w: (plain === "dʒ" ? 0.13 : 0.055) + 0.12, t: 1.1 });
    else if (plain in NASALS) glyphs.push({ kind: "dome", r: 0.19, low: NASALS[plain], w: 0.38, t: 0.8 });
    else if (plain === "l" || plain === "ʎ") glyphs.push({ kind: "wedge", w: 0.3, flip: plain === "ʎ", t: 0.7 });
    else if (plain === "ɾ") glyphs.push({ kind: "tick", w: 0.17, t: 0.45 });
    else if (plain === "j" || plain === "w") glyphs.push({ kind: hollow ? "ring" : "disc", r: 0.075, low: 0.1, w: 0.15, t: 0.6 });
    else if (phone === "<sp>") glyphs.push({ kind: "gap", w: 0.13, t: 0.1 });
    else if (/^[,.?!;:…—]$/.test(phone)) glyphs.push({ kind: "stop", w: 0.24, t: /[,;:]/.test(phone) ? 1.6 : 2.4 });
  }
  return glyphs;
}

// A rough reading of the letters, good enough to draw a text nobody has spoken yet.
const LETTERS = [[/^(?:ão|am$)/, ["ɐ̃", "w̃"]], [/^õe/, ["õ", "j̃"]], [/^ã/, ["ɐ̃"]], [/^ch/, ["ʃ"]], [/^lh/, ["ʎ"]], [/^nh/, ["ɲ"]],
  [/^rr/, ["x"]], [/^ss/, ["s"]], [/^(?:qu|gu)(?=[eiéê])/, null], [/^[ae]?m(?=[pb])|^an(?=[^aeiouáéíóú\s])/, ["ɐ̃"]]];
const LETTER = { á: "ˈa", à: "a", â: "ˈɐ", é: "ˈɛ", ê: "ˈe", í: "ˈi", ó: "ˈɔ", ô: "ˈo", ú: "ˈu", y: "i", c: "k", ç: "s", q: "k", g: "ɡ", j: "ʒ", r: "ɾ", h: "" };
function sketchSymbols(text) {
  const symbols = [];
  let rest = text.toLowerCase().slice(0, 600).trimStart();
  while (rest) {
    const rule = LETTERS.find(([pattern]) => pattern.test(rest));
    if (rule) {
      const size = rest.match(rule[0])[0].length;
      symbols.push(...(rule[1] || [rest[0] === "q" ? "k" : "ɡ"]));
      rest = rest.slice(size);
      continue;
    }
    const letter = rest[0];
    if (/\s/.test(letter)) { if (symbols.at(-1) !== "<sp>") symbols.push("<sp>"); }
    else if (/\d/.test(letter)) symbols.push("b");
    else symbols.push(LETTER[letter] ?? letter);
    rest = rest.slice(1);
  }
  return symbols.filter(Boolean);
}

// Loudness 100 times a second, 0 to 1.
function envelope(samples, rate) {
  const step = Math.round(rate / 100);
  const levels = new Float32Array(Math.ceil(samples.length / step));
  let top = 0.05;
  for (let i = 0; i < levels.length; i++) {
    let sum = 0;
    const end = Math.min(samples.length, (i + 1) * step);
    for (let j = i * step; j < end; j++) sum += samples[j] * samples[j];
    levels[i] = Math.sqrt(sum / step);
    top = Math.max(top, levels[i]);
  }
  for (let i = 0; i < levels.length; i++) levels[i] /= top;
  return levels;
}

const score = (() => {
  const canvas = $("score");
  const pen = canvas.getContext("2d");
  let width = 0, height = 0, area = 0;    // `area` is the height of the shapes; the waveform runs below them
  let draft = [], total = 0;
  let scroll = 0, loaded = 0, painted = 0, frame = 0;
  let colors = {};

  function palette() {
    const style = getComputedStyle(canvas);      // the colours of the surface it sits on
    for (const name of ["ink", "vowel", "hiss"]) colors[name] = style.getPropertyValue(`--${name}`).trim();
  }

  function measure() {
    const box = canvas.getBoundingClientRect();
    const scale = Math.min(window.devicePixelRatio || 1, 2);
    width = box.width; height = box.height;
    canvas.width = Math.round(width * scale); canvas.height = Math.round(height * scale);
    pen.setTransform(scale, 0, 0, scale, 0, 0);
    area = Math.round(height * 0.66);
    arrange();
  }

  // Positions of the shapes: spoken sentences when there are any, else the draft.
  function arrange() {
    const spacing = area * 0.05;
    let x = 0;
    for (const row of tracks.length ? tracks : [{ glyphs: draft }]) {
      const time = row.glyphs.reduce((sum, glyph) => sum + glyph.t, 0) || 1;
      let elapsed = 0;
      row.x = x;
      for (const glyph of row.glyphs) {
        glyph.x = x; glyph.px = glyph.w * area;
        glyph.from = elapsed / time;
        elapsed += glyph.t;
        glyph.to = elapsed / time;
        x += glyph.px + spacing;
      }
      row.width = x - row.x;
      if (tracks.length) x += area * 0.12;
    }
    total = x;
    wake();
  }

  function shape(glyph, x, swell) {
    const top = height * 0.09, floor = top + area;
    const { kind } = glyph;
    if (kind === "gap") return;
    pen.fillStyle = pen.strokeStyle = colors[kind === "disc" || kind === "ring" ? "vowel" : kind === "stripes" ? "hiss" : "ink"];
    const reach = (w, at, color) => {
      const tall = area * (glyph.reach ? 0.72 : 1) * (1 - 0.1 + swell * 0.1);
      if (color) pen.fillStyle = color;
      pen.fillRect(at, glyph.reach === "high" ? top : floor - tall, w, tall);
    };
    if (kind === "disc" || kind === "ring") {
      const r = glyph.r * area;
      const y = top + r + (area - 2 * r) * glyph.low;
      const line = Math.min(r * 0.42, area * 0.085);
      pen.beginPath();
      pen.arc(x + r, y, (kind === "ring" ? r - line / 2 : r) * (1 + swell * 0.16), 0, Math.PI * 2);
      if (kind === "ring") { pen.lineWidth = line; pen.stroke(); } else pen.fill();
    } else if (kind === "bar") reach(glyph.bar * area, x);
    else if (kind === "stripes") for (let i = 0; i < glyph.n; i++) reach(glyph.bar * area, x + i * (glyph.bar + 0.036) * area);
    else if (kind === "burst") {
      reach(glyph.bar * area, x);
      for (let i = 0; i < 2; i++) reach(0.028 * area, x + (glyph.bar + 0.032 + i * 0.06) * area, colors.hiss);
    } else if (kind === "dome") {
      const r = glyph.r * area, y = top + r + (area - r) * glyph.low;
      pen.beginPath(); pen.arc(x + r, y, r * (1 + swell * 0.12), Math.PI, 0); pen.fill();
    } else if (kind === "wedge") {
      const w = glyph.px, tall = area * 0.62;
      pen.beginPath();
      if (glyph.flip) { pen.moveTo(x, top); pen.lineTo(x + w, top); pen.lineTo(x, top + tall); }
      else { pen.moveTo(x, floor); pen.lineTo(x + w, floor); pen.lineTo(x + w, floor - tall); }
      pen.fill();
    } else if (kind === "tick") {
      const w = glyph.px, bar = w * 0.42;
      pen.beginPath(); pen.moveTo(x, floor); pen.lineTo(x + w - bar, floor - area * 0.5); pen.lineTo(x + w, floor - area * 0.5); pen.lineTo(x + bar, floor); pen.fill();
    } else if (kind === "stop") {
      const side = area * 0.085;
      pen.fillRect(x, floor - side, side, side);
    }
  }

  // Where the sound is now: the x of the playhead, the loudness, and the sentence.
  function playhead() {
    const now = context.currentTime - (context.outputLatency || 0);
    let at = -1;
    for (let i = 0; i < tracks.length && tracks[i].start <= now; i++) at = i;
    if (at < 0) return { x: 0, level: 0, at: -1, now };
    const track = tracks[at];
    const part = Math.min(1, (now - track.start) / track.duration);
    const glyph = track.glyphs.find((g) => part <= g.to) || track.glyphs.at(-1);
    const inside = (part - glyph.from) / (glyph.to - glyph.from || 1);
    const level = part < 1 ? track.levels[Math.floor(part * track.levels.length)] || 0 : 0;
    return { x: glyph.x + Math.min(1, inside) * (glyph.px + area * 0.05), level, at, now };
  }

  function draw() {
    frame = 0;
    if (!width) return;
    const playing = tracks.length > 0 && busy();
    const head = playing ? playhead() : null;
    let moving = playing;
    if (head) {
      focusSentence(head.at);
      const first = tracks[0].start, last = tracks.at(-1);
      el.rail.style.setProperty("--done", Math.max(0, Math.min(1, (head.now - first) / (last.start + last.duration - first))));
    }

    // Follow the sound; at rest go back to the beginning. With reduced motion, turn pages instead of sliding.
    const limit = Math.max(0, total - width);
    let target = 0;
    if (head) target = calm.matches ? Math.floor(head.x / (width * 0.85)) * width * 0.85 : Math.min(limit, Math.max(0, head.x - width * 0.4));
    scroll = calm.matches || Math.abs(target - scroll) < 0.5 ? target : scroll + (target - scroll) * 0.14;
    if (scroll !== target) moving = true;

    // While the files load the shapes are coloured in from the left.
    if (painted !== loaded) {
      painted = calm.matches || loaded < painted || loaded - painted < 0.002 ? loaded : painted + (loaded - painted) * 0.09;
      moving = true;
    }
    const edge = head ? head.x : painted >= 1 ? Infinity : painted * width;

    pen.clearRect(0, 0, width, height);
    for (const row of tracks.length ? tracks : [{ glyphs: draft }]) {
      for (const glyph of row.glyphs) {
        const x = glyph.x - scroll;
        if (x > width) break;
        if (x + glyph.px < -area * 0.3) continue;
        const distance = head ? Math.abs(glyph.x + glyph.px / 2 - head.x) / area : 9;
        pen.globalAlpha = glyph.x <= edge ? 1 : 0.24;
        shape(glyph, x, head && !calm.matches ? head.level * Math.exp(-distance * distance * 6) : 0);
      }
    }
    waveform(edge);
    if (head) {
      pen.globalAlpha = 1; pen.fillStyle = colors.ink;
      pen.fillRect(Math.round(head.x - scroll), height * 0.04, 2, height * 0.96);
    }
    pen.globalAlpha = 1;
    if (moving) wake();
  }

  function waveform(edge) {
    const middle = height * 0.885, tall = height * 0.085;
    pen.fillStyle = colors.ink;
    if (!tracks.length) { pen.globalAlpha = 0.24; pen.fillRect(0, middle - 1, Math.min(width, total), 2); return; }
    for (const track of tracks) {
      for (const glyph of track.glyphs) {
        const x = glyph.x - scroll, span = glyph.px + area * 0.05;
        if (x > width || x + span < 0) continue;
        for (let step = 0; step < span; step += 4) {
          const part = glyph.from + (glyph.to - glyph.from) * (step / span);
          const level = track.levels[Math.floor(part * track.levels.length)] || 0;
          pen.globalAlpha = glyph.x + step <= edge ? 1 : 0.24;
          pen.fillRect(x + step, middle - 1 - level * tall, 2, 2 + level * tall * 2);
        }
      }
    }
  }

  function wake() { if (!frame) frame = requestAnimationFrame(draw); }

  palette();
  new ResizeObserver(measure).observe(canvas);

  return {
    wake, arrange,
    load(part) { loaded = part; wake(); },
    sketch(text) { draft = glyphsOf(sketchSymbols(text)); arrange(); },
  };
})();

/* ---------------------------------------------------------------- WAV */

// Mono, 16-bit PCM.
function wav(samples, rate) {
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const ascii = (at, text) => { for (let i = 0; i < text.length; i++) view.setUint8(at + i, text.charCodeAt(i)); };
  ascii(0, "RIFF"); view.setUint32(4, 36 + samples.length * 2, true); ascii(8, "WAVE");
  ascii(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  ascii(36, "data"); view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const value = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, value * 32767, true);
  }
  return new Blob([view], { type: "audio/wav" });
}

function save() {
  if (!clip) return;
  const link = document.createElement("a");
  link.href = URL.createObjectURL(wav(clip.audio, clip.rate));
  link.download = `laranja-voz-${clip.voice}.wav`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}

/* ---------------------------------------------------------------- controls */

// The text changed: the drawing and the highlight no longer belong to it. A clip that is playing goes on.
function edited() {
  const text = el.text.value;
  const size = [...text].length;
  el.count.textContent = size === 1 ? "1 caractere" : `${number(size)} caracteres`;
  el.clear.disabled = !text;
  ranges = null;
  reflect(null);
  if (!busy()) {
    tracks = [];
    score.sketch(text);
    if (ready && el.state.dataset.kind === "error") say("Pronto para falar");
  }
}

function setText(text) {
  stop();
  el.text.value = text;
  edited();
}

function showSpeed() {
  const { value, min, max } = el.speed;
  const label = `${number(Number(value), 2)}×`;
  el.speedValue.textContent = label;
  el.speed.setAttribute("aria-valuetext", label);
  el.speed.style.setProperty("--fill", `${(value - min) / (max - min) * 100}%`);
}

el.text.addEventListener("input", edited);
el.clear.addEventListener("click", () => { setText(""); el.text.focus(); });
el.speed.addEventListener("input", showSpeed);
el.download.addEventListener("click", save);
el.retry.addEventListener("click", () => start("wasm"));     // the processor path is the one most likely to work
for (const chip of document.querySelectorAll(".chip")) {
  chip.title = chip.dataset.text;
  chip.addEventListener("click", () => setText(chip.dataset.text));
}
el.instrument.addEventListener("submit", (event) => {
  event.preventDefault();
  if (busy()) stop(); else speak();
});
document.addEventListener("keydown", (event) => {
  if (event.isComposing) return;
  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); if (!event.repeat) speak(); }
  else if (event.key === "Escape" && busy()) { event.preventDefault(); stop(); }
});

if (/Mac|iPhone|iPad/.test(navigator.platform)) el.modKey.textContent = "⌘";
showSpeed();
edited();
// WASM por padrão: com o modelo int8 é o caminho correto (o WebGPU do ORT Web devolve áudio errado nos
// ops quantizados e, neste Mac, ainda foi mais lento). ?provider=webgpu fica como experimental.
start(new URLSearchParams(location.search).get("provider") || "wasm");

// Service worker: depois da primeira visita a página abre e sintetiza sem internet.
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  });
}
