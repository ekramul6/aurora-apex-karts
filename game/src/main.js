'use strict';

/*
 * Aurora Apex Karts
 * An original neon-night kart racer: eight drivers, three laps, prism-crate items,
 * ion snares, aegis bubbles, comet boosts, off-track slowdown and a photo-finish
 * results board. Everything is drawn and synthesised locally; there are no assets
 * and no network requests.
 *
 * Screenshot hooks (deterministic for a given seed):
 *   ?shot=start&seed=1  starting grid under the gantry, countdown showing
 *   ?shot=play&seed=1   lap-two action approaching a row of prism crates
 *   ?shot=end&seed=1    first-place finish and results board
 * In shot mode the scene is staged once, painted twice, then window.__shotReady
 * is set for the screenshot tool.
 */

const canvas = document.getElementById('game');
let ctx = canvas.getContext('2d');
const statusEl = document.getElementById('status');
const params = new URLSearchParams(window.location.search);
const shotName = params.get('shot');
const shotMode = shotName === 'start' || shotName === 'play' || shotName === 'end';
const baseSeed = Number.parseInt(params.get('seed') || '', 10);
let raceSeed = Number.isFinite(baseSeed) ? baseSeed >>> 0 : (Date.now() % 2147483647) >>> 0;
if (shotMode) window.__shotReady = false;

const TAU = Math.PI * 2;
const TRACK_WIDTH = 168;
const TOTAL_LAPS = 3;
const RACER_COUNT = 8;

function mulberry32(seed) {
  let a = seed >>> 0;
  return function random() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const lerp = (a, b, t) => a + (b - a) * t;
const wrapIndex = (index, length) => ((index % length) + length) % length;
function angleDelta(a, b) {
  let d = (a - b) % TAU;
  if (d > Math.PI) d -= TAU;
  if (d < -Math.PI) d += TAU;
  return d;
}
function formatTime(seconds) {
  if (!Number.isFinite(seconds)) return '--:--.--';
  const safe = Math.max(0, seconds);
  const minutes = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  const hundredths = Math.floor((safe * 100) % 100);
  return `${minutes}:${String(secs).padStart(2, '0')}.${String(hundredths).padStart(2, '0')}`;
}
function ordinal(place) {
  if (place === 1) return '1ST';
  if (place === 2) return '2ND';
  if (place === 3) return '3RD';
  return `${place}TH`;
}

/* ------------------------------------------------------------------ track */

const CONTROL_POINTS = [
  [-980, 610], [-430, 705], [260, 705], [880, 625],
  [1235, 330], [1045, -55], [1245, -420], [905, -745],
  [390, -625], [35, -875], [-405, -665], [-835, -815],
  [-1215, -455], [-975, -95], [-1240, 270],
];

function catmullRom(p0, p1, p2, p3, t) {
  const t2 = t * t;
  const t3 = t2 * t;
  return {
    x: 0.5 * ((2 * p1[0]) + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
    y: 0.5 * ((2 * p1[1]) + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3),
  };
}

function buildTrack() {
  const samplesPerSegment = 64;
  let samples = [];
  for (let i = 0; i < CONTROL_POINTS.length; i += 1) {
    const p0 = CONTROL_POINTS[wrapIndex(i - 1, CONTROL_POINTS.length)];
    const p1 = CONTROL_POINTS[i];
    const p2 = CONTROL_POINTS[wrapIndex(i + 1, CONTROL_POINTS.length)];
    const p3 = CONTROL_POINTS[wrapIndex(i + 2, CONTROL_POINTS.length)];
    for (let j = 0; j < samplesPerSegment; j += 1) {
      samples.push(catmullRom(p0, p1, p2, p3, j / samplesPerSegment));
    }
  }

  // Rotate the loop so sample zero is the start/finish line on the home straight.
  let startIndex = 0;
  let bestDistance = Infinity;
  samples.forEach((sample, index) => {
    const distance = Math.hypot(sample.x - 0, sample.y - 705);
    if (distance < bestDistance) {
      bestDistance = distance;
      startIndex = index;
    }
  });
  samples = samples.slice(startIndex).concat(samples.slice(0, startIndex));

  let length = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const sample = samples[i];
    const prev = samples[wrapIndex(i - 1, samples.length)];
    const next = samples[wrapIndex(i + 1, samples.length)];
    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    const magnitude = Math.hypot(dx, dy) || 1;
    sample.tx = dx / magnitude;
    sample.ty = dy / magnitude;
    sample.nx = -sample.ty;
    sample.ny = sample.tx;
    sample.heading = Math.atan2(sample.ty, sample.tx);
    length += Math.hypot(next.x - sample.x, next.y - sample.y);
  }
  for (let i = 0; i < samples.length; i += 1) {
    const before = samples[wrapIndex(i - 8, samples.length)].heading;
    const after = samples[wrapIndex(i + 8, samples.length)].heading;
    samples[i].curvature = Math.abs(angleDelta(after, before));
  }

  const path = new Path2D();
  samples.forEach((sample, index) => {
    if (index === 0) path.moveTo(sample.x, sample.y);
    else path.lineTo(sample.x, sample.y);
  });
  path.closePath();

  const bounds = samples.reduce((acc, sample) => ({
    minX: Math.min(acc.minX, sample.x),
    maxX: Math.max(acc.maxX, sample.x),
    minY: Math.min(acc.minY, sample.y),
    maxY: Math.max(acc.maxY, sample.y),
  }), { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity });

  return {
    samples,
    count: samples.length,
    length,
    spacing: length / samples.length,
    path,
    bounds,
  };
}

const track = buildTrack();
const N = track.count;

function pointAt(s, lateral = 0) {
  const wrapped = wrapIndex(s, N);
  const index = Math.floor(wrapped);
  const nextIndex = wrapIndex(index + 1, N);
  const t = wrapped - index;
  const a = track.samples[index];
  const b = track.samples[nextIndex];
  let tx = lerp(a.tx, b.tx, t);
  let ty = lerp(a.ty, b.ty, t);
  const magnitude = Math.hypot(tx, ty) || 1;
  tx /= magnitude;
  ty /= magnitude;
  const nx = -ty;
  const ny = tx;
  return {
    x: lerp(a.x, b.x, t) + nx * lateral,
    y: lerp(a.y, b.y, t) + ny * lateral,
    tx,
    ty,
    nx,
    ny,
    heading: Math.atan2(ty, tx),
    curvature: lerp(a.curvature, b.curvature, t),
  };
}

function nearestTrackPoint(x, y, lastIndex) {
  const origin = wrapIndex(Math.round(lastIndex || 0), N);
  let foundIndex = origin;
  let bestDistanceSq = Infinity;
  for (let offset = -96; offset <= 96; offset += 1) {
    const index = wrapIndex(origin + offset, N);
    const sample = track.samples[index];
    const dx = x - sample.x;
    const dy = y - sample.y;
    const distanceSq = dx * dx + dy * dy;
    if (distanceSq < bestDistanceSq) {
      bestDistanceSq = distanceSq;
      foundIndex = index;
    }
  }
  const sample = track.samples[foundIndex];
  return {
    index: foundIndex,
    distance: Math.sqrt(bestDistanceSq),
    lateral: (x - sample.x) * sample.nx + (y - sample.y) * sample.ny,
    sample,
  };
}

function sampleDelta(from, to) {
  let delta = to - from;
  if (delta > N / 2) delta -= N;
  if (delta < -N / 2) delta += N;
  return delta;
}

/* ------------------------------------------------------------- decoration */

const decorRng = mulberry32((raceSeed ^ 0x9e3779b9) >>> 0);
const crystals = [];
for (let s = 24; s < N; s += 31) {
  const side = decorRng() > 0.5 ? 1 : -1;
  const lateral = side * (155 + decorRng() * 190);
  const point = pointAt(s + decorRng() * 18, lateral);
  crystals.push({
    x: point.x,
    y: point.y,
    size: 18 + decorRng() * 42,
    hue: [168, 188, 292, 322, 44][Math.floor(decorRng() * 5)],
    lean: (decorRng() - 0.5) * 0.55,
    phase: decorRng() * TAU,
  });
}
const pylons = [];
for (let s = 58; s < N; s += 119) {
  const side = (s / 119) % 2 < 1 ? 1 : -1;
  const point = pointAt(s, side * 132);
  pylons.push({ x: point.x, y: point.y, phase: decorRng() * TAU });
}
const asphaltSpeckles = [];
for (let i = 0; i < 620; i += 1) {
  const point = pointAt(decorRng() * N, (decorRng() - 0.5) * (TRACK_WIDTH - 22));
  asphaltSpeckles.push({ x: point.x, y: point.y, r: 0.8 + decorRng() * 2.1, a: 0.05 + decorRng() * 0.13 });
}
const screenStars = Array.from({ length: 170 }, () => ({
  x: decorRng(),
  y: decorRng() * 0.82,
  r: 0.6 + decorRng() * 1.8,
  phase: decorRng() * TAU,
}));

/* ------------------------------------------------------------------ audio */

const audio = {
  context: null,
  master: null,
  engineOsc: null,
  engineGain: null,
  muted: false,
  ensure() {
    if (this.context || shotMode) return;
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    this.context = new AudioContextClass();
    this.master = this.context.createGain();
    this.master.gain.value = this.muted ? 0 : 0.42;
    this.master.connect(this.context.destination);

    const filter = this.context.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 720;
    filter.Q.value = 2.2;
    this.engineOsc = this.context.createOscillator();
    this.engineOsc.type = 'sawtooth';
    this.engineOsc.frequency.value = 62;
    this.engineGain = this.context.createGain();
    this.engineGain.gain.value = 0;
    this.engineOsc.connect(filter).connect(this.engineGain).connect(this.master);
    this.engineOsc.start();
  },
  resume() {
    this.ensure();
    if (this.context && this.context.state === 'suspended') this.context.resume();
  },
  tone(frequency, duration = 0.14, type = 'sine', volume = 0.16, delay = 0, glideTo = null) {
    if (!this.context || this.muted) return;
    const start = this.context.currentTime + delay;
    const osc = this.context.createOscillator();
    const gain = this.context.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(frequency, start);
    if (glideTo) osc.frequency.exponentialRampToValueAtTime(glideTo, start + duration);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(volume, start + 0.018);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    osc.connect(gain).connect(this.master);
    osc.start(start);
    osc.stop(start + duration + 0.03);
  },
  whoosh(duration = 0.55, volume = 0.2) {
    if (!this.context || this.muted) return;
    const sampleCount = Math.floor(this.context.sampleRate * duration);
    const buffer = this.context.createBuffer(1, sampleCount, this.context.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < sampleCount; i += 1) data[i] = (Math.random() * 2 - 1) * (1 - i / sampleCount);
    const source = this.context.createBufferSource();
    const filter = this.context.createBiquadFilter();
    const gain = this.context.createGain();
    source.buffer = buffer;
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(420, this.context.currentTime);
    filter.frequency.exponentialRampToValueAtTime(2600, this.context.currentTime + duration);
    filter.Q.value = 0.8;
    gain.gain.value = volume;
    source.connect(filter).connect(gain).connect(this.master);
    source.start();
  },
  updateEngine(speedRatio, active) {
    if (!this.context || !this.engineOsc) return;
    const now = this.context.currentTime;
    this.engineOsc.frequency.setTargetAtTime(58 + speedRatio * 178, now, 0.055);
    this.engineGain.gain.setTargetAtTime(active && !this.muted ? 0.035 + speedRatio * 0.045 : 0, now, 0.09);
  },
  toggleMute() {
    this.muted = !this.muted;
    if (this.master) this.master.gain.value = this.muted ? 0 : 0.42;
    return this.muted;
  },
};

/* -------------------------------------------------------------- race state */

const DRIVERS = [
  { name: 'NOVA', short: 'YOU', body: '#ffcf3f', accent: '#ff4d6d', helmet: '#fff3c4', number: 7 },
  { name: 'VEX', short: 'VEX', body: '#20d8ff', accent: '#075985', helmet: '#cffafe', number: 12 },
  { name: 'MIRA', short: 'MIRA', body: '#b56cff', accent: '#5b21b6', helmet: '#f3e8ff', number: 3 },
  { name: 'ORBIT', short: 'ORBIT', body: '#37e6a0', accent: '#047857', helmet: '#d1fae5', number: 21 },
  { name: 'PICO', short: 'PICO', body: '#ff8a3d', accent: '#9a3412', helmet: '#ffedd5', number: 9 },
  { name: 'SABLE', short: 'SABLE', body: '#4f7cff', accent: '#172554', helmet: '#dbeafe', number: 18 },
  { name: 'JUNO', short: 'JUNO', body: '#ff5fc8', accent: '#9d174d', helmet: '#fce7f3', number: 5 },
  { name: 'ROOK', short: 'ROOK', body: '#b7e33d', accent: '#3f6212', helmet: '#ecfccb', number: 27 },
];

const ITEMS = {
  boost: { name: 'COMET BOOST', verb: 'Boost!', color: '#ffb020' },
  shield: { name: 'AEGIS BUBBLE', verb: 'Shield up!', color: '#39d5ff' },
  snare: { name: 'ION SNARE', verb: 'Snare dropped!', color: '#c084fc' },
};

const itemRowFractions = [0.04, 0.22, 0.39, 0.56, 0.73, 0.89];
const boostPads = [
  { s: N * 0.145, lateral: -34 },
  { s: N * 0.315, lateral: 36 },
  { s: N * 0.485, lateral: -36 },
  { s: N * 0.665, lateral: 34 },
  { s: N * 0.835, lateral: 0 },
];

let rng = mulberry32(raceSeed);
let state = 'menu'; // menu | countdown | racing | finished
let paused = false;
let racers = [];
let player = null;
let itemBoxes = [];
let snares = [];
let particles = [];
let floatingTexts = [];
let results = null;
let raceTime = 0;
let countdownT = 3.6;
let lastCountdownNumber = 4;
let message = '';
let messageT = 0;
let elapsed = shotMode ? 12.345 + (raceSeed % 97) / 100 : 0;
let camera = { x: -205, y: 650, shake: 0 };
let buttons = [];
let lastAnnouncedPosition = 0;

function setStatus(text) {
  if (statusEl) statusEl.textContent = text;
}

function showMessage(text, duration = 1.8) {
  message = text;
  messageT = duration;
}

function makeRacer(index, gridSlot) {
  const driver = DRIVERS[index];
  return {
    index,
    gridSlot,
    isPlayer: index === 0,
    name: driver.name,
    short: driver.short,
    body: driver.body,
    accent: driver.accent,
    helmet: driver.helmet,
    number: driver.number,
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    heading: 0,
    steerVisual: 0,
    s: 0,
    total: 0,
    lateral: 0,
    trackDistance: 0,
    speed: 0,
    position: gridSlot + 1,
    skill: index === 0 ? 1 : 0.905 + rng() * 0.078,
    lane: (rng() - 0.5) * 72,
    lanePhase: rng() * TAU,
    laneSpeed: 0.25 + rng() * 0.35,
    item: null,
    itemUseTimer: 0,
    boostTimer: 0,
    shieldTimer: 0,
    spinTimer: 0,
    invulnerableTimer: 0,
    padCooldown: 0,
    finished: false,
    finishTime: Infinity,
    wrongWayTimer: 0,
    bobPhase: rng() * TAU,
  };
}

function placeRacerAtTotal(racer, total, lateral, speed = 0, headingOffset = 0) {
  const point = pointAt(total, lateral);
  racer.x = point.x;
  racer.y = point.y;
  racer.heading = point.heading + headingOffset;
  racer.s = wrapIndex(Math.round(total), N);
  racer.total = total;
  racer.lateral = lateral;
  racer.trackDistance = Math.abs(lateral);
  racer.speed = speed;
  racer.vx = Math.cos(racer.heading) * speed;
  racer.vy = Math.sin(racer.heading) * speed;
}

function resetRace(seed = raceSeed) {
  rng = mulberry32(seed >>> 0);
  const gridSlots = [3, 0, 1, 2, 4, 5, 6, 7];
  racers = DRIVERS.map((_, index) => makeRacer(index, gridSlots[index]));
  player = racers[0];

  racers.forEach((racer) => {
    const row = Math.floor(racer.gridSlot / 2);
    const column = racer.gridSlot % 2;
    const total = -(11 + row * 10);
    const lateral = column === 0 ? -42 : 42;
    placeRacerAtTotal(racer, total, lateral, 0);
  });

  itemBoxes = [];
  itemRowFractions.forEach((fraction, rowIndex) => {
    [-64, -32, 0, 32, 64].forEach((lateral, columnIndex) => {
      const s = fraction * N;
      const point = pointAt(s, lateral);
      itemBoxes.push({
        s,
        lateral,
        x: point.x,
        y: point.y,
        active: true,
        respawnTimer: 0,
        phase: rowIndex * 0.9 + columnIndex * 0.55,
      });
    });
  });

  snares = [];
  particles = [];
  floatingTexts = [];
  results = null;
  raceTime = 0;
  countdownT = 3.6;
  lastCountdownNumber = 4;
  message = '';
  messageT = 0;
  paused = false;
  camera = { x: -205, y: 650, shake: 0 };
  updateRankings();
  lastAnnouncedPosition = player.position;
}

function startCountdown() {
  resetRace(raceSeed);
  state = 'countdown';
  countdownT = 3.6;
  setStatus('Aurora Apex Karts. On the grid. Countdown started.');
}

function updateRankings() {
  const ordered = [...racers].sort((a, b) => {
    if (a.finished && b.finished) return a.finishTime - b.finishTime;
    if (a.finished) return -1;
    if (b.finished) return 1;
    if (Math.abs(b.total - a.total) > 0.001) return b.total - a.total;
    return a.gridSlot - b.gridSlot;
  });
  ordered.forEach((racer, index) => { racer.position = index + 1; });
  return ordered;
}

function currentLap(racer) {
  if (racer.total < 0) return 1;
  return clamp(Math.floor(racer.total / N) + 1, 1, TOTAL_LAPS);
}

function spawnParticle(particle) {
  if (particles.length > 900) particles.splice(0, particles.length - 900);
  particles.push({
    life: 0.6,
    maxLife: 0.6,
    size: 4,
    vx: 0,
    vy: 0,
    gravity: 0,
    drag: 0,
    color: '#ffffff',
    shape: 'circle',
    rotation: rng() * TAU,
    spin: (rng() - 0.5) * 9,
    ...particle,
  });
}

function burst(x, y, color, count = 18, speed = 190, size = 4) {
  for (let i = 0; i < count; i += 1) {
    const angle = rng() * TAU;
    const velocity = speed * (0.25 + rng() * 0.85);
    spawnParticle({
      x,
      y,
      vx: Math.cos(angle) * velocity,
      vy: Math.sin(angle) * velocity,
      life: 0.45 + rng() * 0.55,
      maxLife: 0.95,
      size: size * (0.55 + rng()),
      color,
      drag: 2.4,
    });
  }
}

function confettiBurst(x, y, count = 150) {
  const colors = ['#ffcf3f', '#39d5ff', '#ff5fc8', '#37e6a0', '#b56cff', '#ffffff'];
  for (let i = 0; i < count; i += 1) {
    spawnParticle({
      x: x + (rng() - 0.5) * 520,
      y: y - 170 - rng() * 180,
      vx: (rng() - 0.5) * 150,
      vy: 55 + rng() * 155,
      life: 2.2 + rng() * 1.8,
      maxLife: 4,
      size: 4 + rng() * 6,
      color: colors[Math.floor(rng() * colors.length)],
      gravity: 58,
      drag: 0.35,
      shape: 'rect',
    });
  }
}

function addFloatingText(x, y, text, color = '#ffffff') {
  floatingTexts.push({ x, y, text, color, life: 1.25, maxLife: 1.25 });
}

/* ------------------------------------------------------------------- input */

const keys = new Set();
const pointer = { x: 0, y: 0, down: false, id: null };

function isDown(...codes) {
  return codes.some((code) => keys.has(code));
}

window.addEventListener('keydown', (event) => {
  const code = event.code;
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(code)) event.preventDefault();
  if (event.repeat) return;
  keys.add(code);
  audio.resume();

  if (code === 'KeyM') {
    const muted = audio.toggleMute();
    showMessage(muted ? 'SOUND OFF' : 'SOUND ON', 1.1);
  }
  if (shotMode) return;
  if (state === 'menu' && (code === 'Enter' || code === 'Space')) startCountdown();
  else if (state === 'finished' && (code === 'Enter' || code === 'KeyR')) {
    raceSeed = (raceSeed + 1013904223) >>> 0;
    startCountdown();
  } else if ((state === 'racing' || state === 'countdown') && code === 'KeyR') startCountdown();
  else if ((state === 'racing' || state === 'countdown') && (code === 'KeyP' || code === 'Escape')) paused = !paused;
  else if (state === 'racing' && !paused && (code === 'Space' || code === 'KeyE')) useItem(player);
});

window.addEventListener('keyup', (event) => keys.delete(event.code));
window.addEventListener('blur', () => {
  keys.clear();
  pointer.down = false;
  if (state === 'racing' && !shotMode) paused = true;
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden && state === 'racing' && !shotMode) paused = true;
});
canvas.addEventListener('contextmenu', (event) => event.preventDefault());

function canvasPoint(event) {
  const rect = canvas.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}

canvas.addEventListener('pointermove', (event) => {
  const point = canvasPoint(event);
  pointer.x = point.x;
  pointer.y = point.y;
});

canvas.addEventListener('pointerdown', (event) => {
  const point = canvasPoint(event);
  pointer.x = point.x;
  pointer.y = point.y;
  audio.resume();
  canvas.setPointerCapture?.(event.pointerId);

  if (shotMode) return;
  const button = buttons.find((candidate) => (
    point.x >= candidate.x && point.x <= candidate.x + candidate.w &&
    point.y >= candidate.y && point.y <= candidate.y + candidate.h
  ));
  if (button) {
    if (button.id === 'start') startCountdown();
    if (button.id === 'restart') {
      raceSeed = (raceSeed + 1013904223) >>> 0;
      startCountdown();
    }
    if (button.id === 'resume') paused = false;
    if (button.id === 'item' && state === 'racing' && !paused) useItem(player);
    return;
  }

  if (event.button === 2) {
    if (state === 'racing' && !paused) useItem(player);
    return;
  }
  pointer.down = true;
  pointer.id = event.pointerId;
});

function releasePointer(event) {
  if (pointer.id === event.pointerId || event.type === 'pointercancel') {
    pointer.down = false;
    pointer.id = null;
  }
}
canvas.addEventListener('pointerup', releasePointer);
canvas.addEventListener('pointercancel', releasePointer);

/* ------------------------------------------------------------------- items */

function grantItem(racer) {
  const roll = rng();
  let item = 'shield';
  if (racer.position >= 5) item = roll < 0.58 ? 'boost' : roll < 0.82 ? 'shield' : 'snare';
  else if (racer.position <= 2) item = roll < 0.24 ? 'boost' : roll < 0.58 ? 'shield' : 'snare';
  else item = roll < 0.42 ? 'boost' : roll < 0.72 ? 'shield' : 'snare';
  racer.item = item;
  racer.itemUseTimer = racer.isPlayer ? 0 : 0.9 + rng() * 2.8;
  burst(racer.x, racer.y, ITEMS[item].color, 22, 210, 4);
  addFloatingText(racer.x, racer.y - 48, ITEMS[item].name, ITEMS[item].color);
  if (racer.isPlayer) {
    showMessage(`${ITEMS[item].name} READY`, 1.25);
    audio.tone(740, 0.11, 'triangle', 0.14);
    audio.tone(1108, 0.16, 'triangle', 0.13, 0.08);
    setStatus(`Picked up ${ITEMS[item].name}. Press Space to use it.`);
  }
}

function useItem(racer) {
  if (!racer || !racer.item || state !== 'racing' || racer.spinTimer > 0) return false;
  const item = racer.item;
  racer.item = null;
  racer.itemUseTimer = 0;

  if (item === 'boost') {
    racer.boostTimer = Math.max(racer.boostTimer, 2.25);
    burst(racer.x - Math.cos(racer.heading) * 34, racer.y - Math.sin(racer.heading) * 34, '#ffb020', 28, 260, 5);
    if (racer.isPlayer) {
      audio.whoosh(0.65, 0.22);
      audio.tone(220, 0.45, 'sawtooth', 0.07, 0, 880);
    }
  } else if (item === 'shield') {
    racer.shieldTimer = Math.max(racer.shieldTimer, 7);
    burst(racer.x, racer.y, '#39d5ff', 24, 170, 4);
    if (racer.isPlayer) audio.tone(523, 0.28, 'sine', 0.13, 0, 1046);
  } else if (item === 'snare') {
    const x = racer.x - Math.cos(racer.heading) * 52;
    const y = racer.y - Math.sin(racer.heading) * 52;
    snares.push({ x, y, owner: racer.index, age: 0, phase: rng() * TAU });
    burst(x, y, '#c084fc', 16, 150, 4);
    if (racer.isPlayer) audio.tone(392, 0.18, 'square', 0.07, 0, 196);
  }
  addFloatingText(racer.x, racer.y - 52, ITEMS[item].verb, ITEMS[item].color);
  if (racer.isPlayer) showMessage(ITEMS[item].verb.toUpperCase(), 1.05);
  return true;
}

function hitSnare(racer, snare) {
  if (racer.shieldTimer > 0) {
    racer.shieldTimer = 0;
    racer.invulnerableTimer = Math.max(racer.invulnerableTimer, 1.2);
    burst(snare.x, snare.y, '#39d5ff', 34, 280, 5);
    addFloatingText(racer.x, racer.y - 54, 'AEGIS BLOCKED IT!', '#7dd3fc');
    if (racer.isPlayer) {
      showMessage('AEGIS BLOCKED THE SNARE!', 1.5);
      audio.tone(880, 0.22, 'triangle', 0.15, 0, 1320);
    }
    return;
  }
  racer.spinTimer = 1.18;
  racer.invulnerableTimer = 2.1;
  racer.vx *= 0.22;
  racer.vy *= 0.22;
  burst(snare.x, snare.y, '#c084fc', 38, 320, 5);
  addFloatingText(racer.x, racer.y - 54, 'ION SPIN!', '#d8b4fe');
  if (racer.isPlayer) {
    camera.shake = Math.max(camera.shake, 9);
    showMessage('ION SNARE! SPINNING!', 1.55);
    audio.tone(740, 0.5, 'sawtooth', 0.11, 0, 130);
  }
}

/* ------------------------------------------------------------------ update */

function updateRacerProgress(racer) {
  const previousTotal = racer.total;
  const nearest = nearestTrackPoint(racer.x, racer.y, racer.s);
  const delta = sampleDelta(racer.s, nearest.index);
  if (Math.abs(delta) < 120) racer.total += delta;
  racer.s = nearest.index;
  racer.lateral = nearest.lateral;
  racer.trackDistance = nearest.distance;

  if (racer.isPlayer && state === 'racing') {
    const previousLapBand = Math.floor(previousTotal / N);
    const lapBand = Math.floor(racer.total / N);
    if (lapBand > previousLapBand && lapBand === 1) {
      showMessage('LAP 2', 1.7);
      audio.tone(784, 0.16, 'triangle', 0.14);
      audio.tone(1175, 0.22, 'triangle', 0.13, 0.11);
      setStatus('Lap 2 of 3.');
    } else if (lapBand > previousLapBand && lapBand === 2) {
      showMessage('FINAL LAP!', 2);
      audio.tone(880, 0.16, 'triangle', 0.15);
      audio.tone(1318, 0.28, 'triangle', 0.14, 0.11);
      setStatus('Final lap.');
    }
  }

  if (!racer.finished && racer.total >= TOTAL_LAPS * N) {
    racer.finished = true;
    racer.finishTime = raceTime;
    if (racer.isPlayer) finishRace();
    else addFloatingText(racer.x, racer.y - 58, `${racer.name} FINISHED`, '#ffffff');
  }
}

function playerInput() {
  let steer = 0;
  let throttle = 0;
  let brake = 0;
  if (isDown('KeyA', 'ArrowLeft')) steer -= 1;
  if (isDown('KeyD', 'ArrowRight')) steer += 1;
  if (isDown('KeyW', 'ArrowUp')) throttle = 1;
  if (isDown('KeyS', 'ArrowDown')) brake = 1;
  if (pointer.down) {
    throttle = 1;
    steer = clamp((pointer.x - view.width / 2) / Math.max(180, view.width * 0.27), -1, 1);
    if (pointer.y > view.height * 0.86) {
      throttle = 0;
      brake = 1;
    }
  }
  return {
    steer: clamp(steer, -1, 1),
    throttle,
    brake,
    drift: isDown('ShiftLeft', 'ShiftRight'),
  };
}

function updatePlayer(dt) {
  const input = playerInput();
  const forwardX = Math.cos(player.heading);
  const forwardY = Math.sin(player.heading);
  let forwardSpeed = player.vx * forwardX + player.vy * forwardY;
  const offTrack = player.trackDistance > TRACK_WIDTH / 2 + 7;
  const boosting = player.boostTimer > 0;
  const maxSpeed = offTrack ? (boosting ? 445 : 305) : (boosting ? 765 : 562);
  const maxReverse = -178;

  if (player.spinTimer > 0) {
    player.heading += dt * 10.5;
    player.vx *= Math.exp(-2.8 * dt);
    player.vy *= Math.exp(-2.8 * dt);
  } else {
    const speedFactor = clamp(Math.abs(forwardSpeed) / 250, 0.22, 1);
    const reverseSign = forwardSpeed < -12 ? -1 : 1;
    const turnRate = (input.drift ? 2.65 : 2.18) * speedFactor;
    player.heading += input.steer * turnRate * reverseSign * dt;
    player.steerVisual = lerp(player.steerVisual, input.steer, 1 - Math.exp(-12 * dt));

    const newForwardX = Math.cos(player.heading);
    const newForwardY = Math.sin(player.heading);
    let acceleration = 0;
    if (input.throttle) acceleration += boosting ? 610 : 405;
    if (boosting && !input.brake) acceleration += 235;
    if (input.brake) acceleration -= forwardSpeed > 28 ? 560 : 285;
    player.vx += newForwardX * acceleration * dt;
    player.vy += newForwardY * acceleration * dt;

    // Split velocity into forward/lateral parts. Lateral grip is what makes the
    // kart feel planted; holding Shift loosens it for a controlled drift.
    forwardSpeed = player.vx * newForwardX + player.vy * newForwardY;
    let lateralX = player.vx - newForwardX * forwardSpeed;
    let lateralY = player.vy - newForwardY * forwardSpeed;
    const grip = input.drift && Math.abs(forwardSpeed) > 180 ? 2.15 : 7.4;
    const lateralKeep = Math.exp(-grip * dt);
    lateralX *= lateralKeep;
    lateralY *= lateralKeep;

    const drag = offTrack ? 0.92 : 0.24;
    forwardSpeed *= Math.exp(-drag * dt);
    if (!input.throttle && !input.brake && !boosting) forwardSpeed *= Math.exp(-0.55 * dt);
    forwardSpeed = clamp(forwardSpeed, maxReverse, maxSpeed + (boosting ? 35 : 0));
    player.vx = newForwardX * forwardSpeed + lateralX;
    player.vy = newForwardY * forwardSpeed + lateralY;

    if (input.drift && Math.abs(input.steer) > 0.35 && Math.abs(forwardSpeed) > 250 && rng() < 0.72) {
      spawnParticle({
        x: player.x - newForwardX * 24 + (rng() - 0.5) * 24,
        y: player.y - newForwardY * 24 + (rng() - 0.5) * 24,
        vx: -newForwardX * 90 + (rng() - 0.5) * 80,
        vy: -newForwardY * 90 + (rng() - 0.5) * 80,
        life: 0.38,
        maxLife: 0.38,
        size: 3 + rng() * 3,
        color: rng() > 0.45 ? '#67e8f9' : '#f0abfc',
        drag: 2,
      });
    }
  }

  player.x += player.vx * dt;
  player.y += player.vy * dt;
  player.speed = player.vx * Math.cos(player.heading) + player.vy * Math.sin(player.heading);

  const tangent = track.samples[player.s];
  const facingTrack = Math.cos(player.heading) * tangent.tx + Math.sin(player.heading) * tangent.ty;
  if (state === 'racing' && player.speed > 95 && facingTrack < -0.38) player.wrongWayTimer += dt;
  else player.wrongWayTimer = Math.max(0, player.wrongWayTimer - dt * 2);
}

function updateAI(racer, dt) {
  if (racer.spinTimer > 0) {
    racer.heading += dt * 10;
    racer.speed *= Math.exp(-2.7 * dt);
    racer.vx = Math.cos(racer.heading) * racer.speed;
    racer.vy = Math.sin(racer.heading) * racer.speed;
    racer.x += racer.vx * dt;
    racer.y += racer.vy * dt;
    return;
  }

  const lookAhead = 11 + Math.abs(racer.speed) / 25;
  let targetLateral = racer.lane + Math.sin(elapsed * racer.laneSpeed + racer.lanePhase) * 19;

  // Steer around ion snares and slower karts directly ahead.
  for (const snare of snares) {
    const dx = snare.x - racer.x;
    const dy = snare.y - racer.y;
    const ahead = dx * Math.cos(racer.heading) + dy * Math.sin(racer.heading);
    const side = -dx * Math.sin(racer.heading) + dy * Math.cos(racer.heading);
    if (ahead > 0 && ahead < 150 && Math.abs(side) < 58) targetLateral += side > 0 ? -62 : 62;
  }
  for (const other of racers) {
    if (other === racer) continue;
    const dx = other.x - racer.x;
    const dy = other.y - racer.y;
    const ahead = dx * Math.cos(racer.heading) + dy * Math.sin(racer.heading);
    const side = -dx * Math.sin(racer.heading) + dy * Math.cos(racer.heading);
    if (ahead > 0 && ahead < 105 && Math.abs(side) < 44 && other.speed < racer.speed + 25) {
      targetLateral += side > 0 ? -48 : 48;
    }
  }
  targetLateral = clamp(targetLateral, -62, 62);

  const target = pointAt(racer.s + lookAhead, targetLateral);
  const desiredHeading = Math.atan2(target.y - racer.y, target.x - racer.x);
  const turn = clamp(angleDelta(desiredHeading, racer.heading), -2.25 * dt, 2.25 * dt);
  racer.heading += turn;
  racer.steerVisual = lerp(racer.steerVisual, clamp(turn / Math.max(dt, 0.001) / 2.25, -1, 1), 0.18);

  let maxCurvature = 0;
  for (let offset = 8; offset <= 42; offset += 6) {
    maxCurvature = Math.max(maxCurvature, track.samples[wrapIndex(racer.s + offset, N)].curvature);
  }
  const curveFactor = clamp(1.04 - maxCurvature * 0.72, 0.58, 1);
  const progressGap = player.total - racer.total;
  const rubberBand = clamp(1 + progressGap / 5200, 0.955, 1.045);
  const offTrack = racer.trackDistance > TRACK_WIDTH / 2 + 7;
  let targetSpeed = 558 * racer.skill * curveFactor * rubberBand;
  if (racer.boostTimer > 0) targetSpeed = 742 * racer.skill;
  if (offTrack) targetSpeed = Math.min(targetSpeed, racer.boostTimer > 0 ? 430 : 300);
  if (racer.finished) targetSpeed = Math.min(targetSpeed, 285);

  const acceleration = targetSpeed > racer.speed ? 335 : 520;
  racer.speed += clamp(targetSpeed - racer.speed, -acceleration * dt, acceleration * dt);
  racer.vx = Math.cos(racer.heading) * racer.speed;
  racer.vy = Math.sin(racer.heading) * racer.speed;
  racer.x += racer.vx * dt;
  racer.y += racer.vy * dt;

  if (racer.item && state === 'racing') {
    racer.itemUseTimer -= dt;
    if (racer.itemUseTimer <= 0) {
      const someoneBehind = racers.some((other) => other !== racer && racer.total - other.total > 3 && racer.total - other.total < 42);
      if (racer.item !== 'snare' || someoneBehind || rng() < 0.3) useItem(racer);
      else racer.itemUseTimer = 0.7;
    }
  }
}

function updateKartCollisions() {
  for (let i = 0; i < racers.length; i += 1) {
    for (let j = i + 1; j < racers.length; j += 1) {
      const a = racers[i];
      const b = racers[j];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const distance = Math.hypot(dx, dy);
      const minimum = 47;
      if (distance === 0 || distance >= minimum) continue;
      const nx = dx / distance;
      const ny = dy / distance;
      const push = (minimum - distance) / 2;
      a.x -= nx * push;
      a.y -= ny * push;
      b.x += nx * push;
      b.y += ny * push;
      const relative = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
      if (relative < 0) {
        const impulse = -relative * 0.42;
        a.vx -= nx * impulse;
        a.vy -= ny * impulse;
        b.vx += nx * impulse;
        b.vy += ny * impulse;
        if (!a.isPlayer) a.speed *= 0.94;
        if (!b.isPlayer) b.speed *= 0.94;
        if ((a.isPlayer || b.isPlayer) && Math.abs(relative) > 105) {
          camera.shake = Math.max(camera.shake, 5);
          audio.tone(118, 0.13, 'triangle', 0.12, 0, 72);
          burst((a.x + b.x) / 2, (a.y + b.y) / 2, '#fde68a', 10, 150, 3);
        }
      }
    }
  }
}

function updatePickupsAndHazards(dt) {
  itemBoxes.forEach((box) => {
    if (!box.active) {
      box.respawnTimer -= dt;
      if (box.respawnTimer <= 0) box.active = true;
      return;
    }
    for (const racer of racers) {
      if (racer.item || racer.spinTimer > 0) continue;
      if (Math.hypot(racer.x - box.x, racer.y - box.y) < 39) {
        box.active = false;
        box.respawnTimer = 6;
        grantItem(racer);
        break;
      }
    }
  });

  racers.forEach((racer) => {
    racer.padCooldown = Math.max(0, racer.padCooldown - dt);
    if (racer.padCooldown > 0 || racer.spinTimer > 0) return;
    for (const pad of boostPads) {
      const along = Math.abs(sampleDelta(racer.s, Math.round(pad.s)));
      if (along <= 6 && Math.abs(racer.lateral - pad.lateral) < 43) {
        racer.boostTimer = Math.max(racer.boostTimer, 1.05);
        racer.padCooldown = 2.4;
        burst(racer.x, racer.y, '#22d3ee', 18, 220, 4);
        if (racer.isPlayer) {
          showMessage('AURORA BOOST!', 1.05);
          audio.whoosh(0.42, 0.16);
        }
        break;
      }
    }
  });

  snares = snares.filter((snare) => {
    snare.age += dt;
    if (snare.age > 28) return false;
    for (const racer of racers) {
      if (snare.age < 0.65 && racer.index === snare.owner) continue;
      if (racer.invulnerableTimer > 0 || racer.spinTimer > 0) continue;
      if (Math.hypot(racer.x - snare.x, racer.y - snare.y) < 35) {
        hitSnare(racer, snare);
        return false;
      }
    }
    return true;
  });
}

function emitExhaust(racer) {
  const speedRatio = clamp(Math.abs(racer.speed) / 620, 0, 1);
  const boosting = racer.boostTimer > 0;
  if (state !== 'racing' && state !== 'countdown') return;
  if (rng() > (boosting ? 0.95 : 0.18 + speedRatio * 0.42)) return;
  const backX = racer.x - Math.cos(racer.heading) * 34;
  const backY = racer.y - Math.sin(racer.heading) * 34;
  spawnParticle({
    x: backX + (rng() - 0.5) * 13,
    y: backY + (rng() - 0.5) * 13,
    vx: -Math.cos(racer.heading) * (boosting ? 260 : 85) + (rng() - 0.5) * 45,
    vy: -Math.sin(racer.heading) * (boosting ? 260 : 85) + (rng() - 0.5) * 45,
    life: boosting ? 0.34 : 0.5,
    maxLife: boosting ? 0.34 : 0.5,
    size: boosting ? 6 + rng() * 7 : 3 + rng() * 4,
    color: boosting ? (rng() > 0.42 ? '#ffb020' : '#ff5fc8') : 'rgba(191,219,254,0.75)',
    drag: 2.6,
  });
}

function finishRace() {
  if (state === 'finished') return;
  state = 'finished';
  updateRankings();
  const ordered = [...racers].sort((a, b) => {
    if (a.finished && b.finished) return a.finishTime - b.finishTime;
    if (a.finished) return -1;
    if (b.finished) return 1;
    return b.total - a.total;
  });
  results = ordered.map((racer, index) => {
    let displayTime = racer.finishTime;
    if (!racer.finished) {
      const remainingUnits = Math.max(0, (TOTAL_LAPS * N - racer.total) * track.spacing);
      displayTime = raceTime + remainingUnits / Math.max(245, Math.abs(racer.speed) || 360);
      if (index > 0 && displayTime <= raceTime) displayTime = raceTime + 0.8 + index * 0.7;
    }
    return { racer, place: index + 1, time: displayTime };
  });
  player.position = results.find((entry) => entry.racer.isPlayer).place;
  confettiBurst(player.x, player.y, player.position === 1 ? 190 : 110);
  showMessage(player.position === 1 ? 'YOU WIN!' : `FINISHED ${ordinal(player.position)}`, 3.2);
  setStatus(`Race finished. You placed ${ordinal(player.position)} in ${formatTime(raceTime)}.`);
  [523, 659, 784, 1046].forEach((frequency, index) => {
    audio.tone(frequency, 0.34, 'triangle', 0.15, index * 0.13);
  });
}

function update(dt) {
  if (shotMode || paused) return;
  elapsed += dt;
  messageT = Math.max(0, messageT - dt);
  camera.shake = Math.max(0, camera.shake - dt * 24);

  particles = particles.filter((particle) => {
    particle.life -= dt;
    if (particle.life <= 0) return false;
    particle.vx *= Math.exp(-particle.drag * dt);
    particle.vy = particle.vy * Math.exp(-particle.drag * dt) + particle.gravity * dt;
    particle.x += particle.vx * dt;
    particle.y += particle.vy * dt;
    particle.rotation += particle.spin * dt;
    return true;
  });
  floatingTexts = floatingTexts.filter((text) => {
    text.life -= dt;
    text.y -= dt * 34;
    return text.life > 0;
  });

  if (state === 'menu') {
    camera.x = lerp(camera.x, -205, 1 - Math.exp(-2.5 * dt));
    camera.y = lerp(camera.y, 650, 1 - Math.exp(-2.5 * dt));
    audio.updateEngine(0, false);
    return;
  }

  if (state === 'countdown') {
    countdownT -= dt;
    const number = Math.ceil(countdownT - 0.6);
    if (number >= 1 && number <= 3 && number !== lastCountdownNumber) {
      lastCountdownNumber = number;
      audio.tone(440, 0.16, 'square', 0.09);
      setStatus(`Countdown ${number}.`);
    }
    racers.forEach((racer) => {
      racer.steerVisual = Math.sin(elapsed * 7 + racer.bobPhase) * 0.08;
      emitExhaust(racer);
    });
    if (countdownT <= 0.6) {
      state = 'racing';
      raceTime = 0;
      showMessage('GO!', 1.15);
      audio.tone(880, 0.42, 'square', 0.11);
      setStatus('Go. Lap 1 of 3.');
    }
    audio.updateEngine(isDown('KeyW', 'ArrowUp') || pointer.down ? 0.34 : 0.08, true);
    return;
  }

  if (state === 'racing') raceTime += dt;

  racers.forEach((racer) => {
    racer.boostTimer = Math.max(0, racer.boostTimer - dt);
    racer.shieldTimer = Math.max(0, racer.shieldTimer - dt);
    racer.spinTimer = Math.max(0, racer.spinTimer - dt);
    racer.invulnerableTimer = Math.max(0, racer.invulnerableTimer - dt);
  });

  if (state === 'racing') {
    updatePlayer(dt);
    racers.slice(1).forEach((racer) => updateAI(racer, dt));
    updateKartCollisions();
    racers.forEach(updateRacerProgress);
    if (state === 'racing') updatePickupsAndHazards(dt);
    updateRankings();
    if (player.position !== lastAnnouncedPosition) {
      lastAnnouncedPosition = player.position;
      setStatus(`Position ${player.position} of ${RACER_COUNT}, lap ${currentLap(player)} of ${TOTAL_LAPS}.`);
    }
  } else if (state === 'finished') {
    // Let the field roll through the finish behind the results board.
    player.vx *= Math.exp(-0.65 * dt);
    player.vy *= Math.exp(-0.65 * dt);
    player.x += player.vx * dt;
    player.y += player.vy * dt;
    player.speed = Math.hypot(player.vx, player.vy);
    racers.slice(1).forEach((racer) => {
      updateAI(racer, dt);
      updateRacerProgress(racer);
    });
    if (rng() < 0.16) confettiBurst(player.x, player.y, 8);
  }

  racers.forEach((racer) => emitExhaust(racer));

  const lookX = player.x + player.vx * 0.24;
  const lookY = player.y + player.vy * 0.24;
  const follow = 1 - Math.exp(-4.6 * dt);
  camera.x = lerp(camera.x, lookX, follow);
  camera.y = lerp(camera.y, lookY, follow);
  audio.updateEngine(clamp(Math.abs(player.speed) / 720, 0, 1), state === 'racing');
}

/* ---------------------------------------------------------- screenshot set */

function stageShot(name) {
  resetRace(raceSeed);
  paused = false;

  if (name === 'start') {
    state = 'countdown';
    countdownT = 3.25;
    raceTime = 0;
    camera = { x: -205, y: 650, shake: 0 };
    showMessage('', 0);
    setStatus('Aurora Apex Karts starting grid.');
    return;
  }

  if (name === 'play') {
    state = 'racing';
    raceTime = 38.64;
    const playerTotal = N + N * 0.175;
    const placements = [
      { total: playerTotal, lateral: -18, speed: 612 },
      { total: playerTotal + 58, lateral: 34, speed: 574 },
      { total: playerTotal + 29, lateral: -46, speed: 596 },
      { total: playerTotal - 27, lateral: 42, speed: 588 },
      { total: playerTotal - 58, lateral: -38, speed: 565 },
      { total: playerTotal - 94, lateral: 22, speed: 548 },
      { total: playerTotal - 132, lateral: -54, speed: 531 },
      { total: playerTotal - 174, lateral: 48, speed: 516 },
    ];
    racers.forEach((racer, index) => {
      const placement = placements[index];
      placeRacerAtTotal(racer, placement.total, placement.lateral, placement.speed, index === 0 ? -0.035 : 0);
      racer.steerVisual = index === 0 ? -0.42 : Math.sin(index * 1.7) * 0.3;
    });
    player.item = 'shield';
    player.boostTimer = 1.65;
    racers[2].shieldTimer = 4.8;
    racers[3].item = 'boost';
    const snarePoint = pointAt(playerTotal - 43, 8);
    snares = [{ x: snarePoint.x, y: snarePoint.y, owner: 3, age: 2.4, phase: 1.3 }];
    updateRankings();
    camera = {
      x: player.x + Math.cos(player.heading) * 92,
      y: player.y + Math.sin(player.heading) * 92,
      shake: 0,
    };
    showMessage('', 0);
    // A frozen, seeded ribbon of boost sparks makes the still frame feel fast.
    for (let i = 0; i < 54; i += 1) {
      const back = 34 + rng() * 190;
      spawnParticle({
        x: player.x - Math.cos(player.heading) * back + (rng() - 0.5) * 42,
        y: player.y - Math.sin(player.heading) * back + (rng() - 0.5) * 42,
        vx: 0,
        vy: 0,
        life: 1,
        maxLife: 1,
        size: 3 + rng() * 7,
        color: rng() > 0.4 ? '#ffb020' : '#ff5fc8',
      });
    }
    setStatus('Aurora Apex Karts, lap 2, approaching prism crates.');
    return;
  }

  // end: the player has just crossed first; rivals are still charging home.
  state = 'racing';
  raceTime = 101.87;
  const finishTotal = TOTAL_LAPS * N;
  const placements = [
    { total: finishTotal + 13, lateral: -16, speed: 438 },
    { total: finishTotal - 31, lateral: 38, speed: 552 },
    { total: finishTotal - 57, lateral: -44, speed: 541 },
    { total: finishTotal - 86, lateral: 18, speed: 526 },
    { total: finishTotal - 121, lateral: -28, speed: 512 },
    { total: finishTotal - 158, lateral: 52, speed: 498 },
    { total: finishTotal - 196, lateral: -52, speed: 484 },
    { total: finishTotal - 238, lateral: 8, speed: 469 },
  ];
  racers.forEach((racer, index) => {
    const placement = placements[index];
    placeRacerAtTotal(racer, placement.total, placement.lateral, placement.speed);
    racer.finished = index === 0;
    racer.finishTime = index === 0 ? raceTime : Infinity;
  });
  player.item = null;
  player.boostTimer = 0.7;
  updateRankings();
  finishRace();
  camera = { x: 2, y: 648, shake: 0 };
  showMessage('YOU WIN!', 99);
  setStatus('Aurora Apex Karts finish. You placed first.');
}

/* ----------------------------------------------------------------- drawing */

const view = { width: 1280, height: 720, dpr: 1 };

function resize() {
  view.dpr = clamp(window.devicePixelRatio || 1, 1, 2);
  view.width = window.innerWidth;
  view.height = window.innerHeight;
  canvas.width = Math.round(view.width * view.dpr);
  canvas.height = Math.round(view.height * view.dpr);
  canvas.style.width = `${view.width}px`;
  canvas.style.height = `${view.height}px`;
}
window.addEventListener('resize', resize);
resize();

function roundRectPath(x, y, width, height, radius) {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + width, y, x + width, y + height, r);
  ctx.arcTo(x + width, y + height, x, y + height, r);
  ctx.arcTo(x, y + height, x, y, r);
  ctx.arcTo(x, y, x + width, y, r);
  ctx.closePath();
}

function panel(x, y, width, height, radius = 18, fill = 'rgba(9, 10, 38, 0.72)') {
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.38)';
  ctx.shadowBlur = 18;
  ctx.shadowOffsetY = 6;
  roundRectPath(x, y, width, height, radius);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.strokeStyle = 'rgba(148, 233, 255, 0.34)';
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.restore();
}

function text(value, x, y, size, options = {}) {
  ctx.save();
  ctx.font = `${options.weight || 800} ${size}px Inter, ui-sans-serif, system-ui, sans-serif`;
  ctx.textAlign = options.align || 'left';
  ctx.textBaseline = options.baseline || 'alphabetic';
  if (options.shadow !== false) {
    ctx.shadowColor = options.shadowColor || 'rgba(0,0,0,0.55)';
    ctx.shadowBlur = options.shadowBlur ?? 7;
    ctx.shadowOffsetY = 2;
  }
  ctx.fillStyle = options.color || '#ffffff';
  if (options.letterSpacing && 'letterSpacing' in ctx) ctx.letterSpacing = options.letterSpacing;
  ctx.fillText(value, x, y);
  ctx.restore();
}

function drawBackground() {
  const { width, height } = view;
  const gradient = ctx.createLinearGradient(0, 0, 0, height);
  gradient.addColorStop(0, '#0a0630');
  gradient.addColorStop(0.48, '#101044');
  gradient.addColorStop(1, '#1b0738');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, width, height);

  // Aurora curtains drift very slowly behind the floating circuit.
  const ribbons = [
    { y: 54, amp: 34, color: 'rgba(45, 226, 190, 0.20)', width: 58, speed: 0.11 },
    { y: 104, amp: 46, color: 'rgba(56, 189, 248, 0.15)', width: 76, speed: -0.07 },
    { y: 76, amp: 28, color: 'rgba(255, 95, 200, 0.13)', width: 44, speed: 0.16 },
  ];
  ribbons.forEach((ribbon, ribbonIndex) => {
    ctx.beginPath();
    for (let x = -40; x <= width + 40; x += 28) {
      const y = ribbon.y + Math.sin(x * 0.006 + elapsed * ribbon.speed + ribbonIndex * 1.8) * ribbon.amp
        + Math.sin(x * 0.017 - elapsed * ribbon.speed * 1.7) * 10;
      if (x === -40) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = ribbon.color;
    ctx.lineWidth = ribbon.width;
    ctx.lineCap = 'round';
    ctx.stroke();
  });
  ctx.lineWidth = 1;
  ctx.lineCap = 'butt';
  ctx.shadowBlur = 0;

  screenStars.forEach((star) => {
    const parallaxX = ((star.x * width - camera.x * 0.018) % width + width) % width;
    const parallaxY = star.y * height - camera.y * 0.006;
    const twinkle = 0.45 + 0.55 * (0.5 + 0.5 * Math.sin(elapsed * 1.7 + star.phase));
    ctx.beginPath();
    ctx.arc(parallaxX, parallaxY, star.r, 0, TAU);
    ctx.fillStyle = `rgba(255,255,255,${0.28 + twinkle * 0.58})`;
    ctx.fill();
  });

  // Distant floating islets, kept as soft silhouettes so the circuit stays hero.
  ctx.save();
  ctx.fillStyle = 'rgba(24, 18, 72, 0.72)';
  const islets = [
    [0.08, 0.72, 150], [0.9, 0.68, 190], [0.18, 0.2, 105], [0.82, 0.18, 130],
  ];
  islets.forEach(([fx, fy, size], index) => {
    const x = fx * width - camera.x * 0.025 + Math.sin(elapsed * 0.24 + index) * 5;
    const y = fy * height - camera.y * 0.01;
    ctx.beginPath();
    ctx.moveTo(x - size, y);
    ctx.quadraticCurveTo(x, y - size * 0.34, x + size, y);
    ctx.quadraticCurveTo(x + size * 0.35, y + size * 0.42, x, y + size * 0.72);
    ctx.quadraticCurveTo(x - size * 0.4, y + size * 0.38, x - size, y);
    ctx.fill();
  });
  ctx.restore();
}

function worldScale() {
  let scale = clamp(Math.min(view.width / 1210, view.height / 748), 0.5, 1.08);
  if (state === 'menu' || state === 'countdown') scale *= 0.9;
  if (state === 'finished') scale *= 0.94;
  return scale;
}

function drawCrystal(crystal) {
  const pulse = 0.82 + 0.18 * Math.sin(elapsed * 1.8 + crystal.phase);
  ctx.save();
  ctx.translate(crystal.x, crystal.y);
  ctx.rotate(crystal.lean);
  ctx.shadowColor = `hsla(${crystal.hue}, 96%, 68%, 0.85)`;
  ctx.shadowBlur = 22 * pulse;
  const shards = [
    { x: 0, h: crystal.size, w: crystal.size * 0.34, lean: 0 },
    { x: -crystal.size * 0.34, h: crystal.size * 0.62, w: crystal.size * 0.25, lean: -0.24 },
    { x: crystal.size * 0.34, h: crystal.size * 0.74, w: crystal.size * 0.27, lean: 0.22 },
  ];
  shards.forEach((shard) => {
    ctx.save();
    ctx.translate(shard.x, 0);
    ctx.rotate(shard.lean);
    const gradient = ctx.createLinearGradient(0, -shard.h, 0, 8);
    gradient.addColorStop(0, `hsla(${crystal.hue}, 100%, 88%, 0.96)`);
    gradient.addColorStop(0.55, `hsla(${crystal.hue}, 92%, 62%, 0.9)`);
    gradient.addColorStop(1, `hsla(${crystal.hue}, 88%, 34%, 0.92)`);
    ctx.beginPath();
    ctx.moveTo(0, -shard.h);
    ctx.lineTo(shard.w, -shard.h * 0.22);
    ctx.lineTo(shard.w * 0.55, 8);
    ctx.lineTo(-shard.w * 0.55, 8);
    ctx.lineTo(-shard.w, -shard.h * 0.22);
    ctx.closePath();
    ctx.fillStyle = gradient;
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.5)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();
  });
  ctx.restore();
}

function drawTrack() {
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  // The floating island shelf beneath the circuit.
  const shelfLayers = [
    [470, 'rgba(12, 8, 48, 0.72)'],
    [408, '#171044'],
    [352, '#20165a'],
    [292, '#271b68'],
  ];
  shelfLayers.forEach(([width, color]) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke(track.path);
  });

  crystals.forEach(drawCrystal);
  pylons.forEach((pylon) => {
    const pulse = 0.72 + 0.28 * Math.sin(elapsed * 2.4 + pylon.phase);
    ctx.save();
    ctx.translate(pylon.x, pylon.y);
    ctx.shadowColor = 'rgba(56, 225, 255, 0.9)';
    ctx.shadowBlur = 18 * pulse;
    ctx.fillStyle = '#101a4d';
    roundRectPath(-7, -30, 14, 42, 6);
    ctx.fill();
    ctx.strokeStyle = 'rgba(125, 240, 255, 0.9)';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, -38, 10 + pulse * 2, 0, TAU);
    ctx.fillStyle = '#67e8f9';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(0, -38, 19 + pulse * 5, 0, TAU);
    ctx.strokeStyle = `rgba(103, 232, 249, ${0.34 * pulse})`;
    ctx.stroke();
    ctx.restore();
  });

  // Alternating kerbs, drawn in short runs so both edges read at speed.
  ctx.lineCap = 'butt';
  for (let i = 0; i < N; i += 4) {
    const a = track.samples[i];
    const b = track.samples[wrapIndex(i + 4, N)];
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.strokeStyle = Math.floor(i / 12) % 2 === 0 ? '#f8f7ff' : '#ff4d8d';
    ctx.lineWidth = TRACK_WIDTH + 24;
    ctx.stroke();
  }
  ctx.lineCap = 'round';

  ctx.shadowColor = 'rgba(34, 211, 238, 0.75)';
  ctx.shadowBlur = 22;
  ctx.strokeStyle = '#22d3ee';
  ctx.lineWidth = TRACK_WIDTH + 9;
  ctx.stroke(track.path);
  ctx.shadowBlur = 0;

  const asphalt = ctx.createLinearGradient(track.bounds.minX, track.bounds.minY, track.bounds.maxX, track.bounds.maxY);
  asphalt.addColorStop(0, '#2b2f55');
  asphalt.addColorStop(0.5, '#232743');
  asphalt.addColorStop(1, '#30335f');
  ctx.strokeStyle = asphalt;
  ctx.lineWidth = TRACK_WIDTH;
  ctx.stroke(track.path);

  // Polished racing lines and centre dashes.
  [-42, 42].forEach((lateral) => {
    ctx.beginPath();
    for (let i = 0; i <= N; i += 6) {
      const point = pointAt(i, lateral);
      if (i === 0) ctx.moveTo(point.x, point.y);
      else ctx.lineTo(point.x, point.y);
    }
    ctx.closePath();
    ctx.strokeStyle = 'rgba(255,255,255,0.055)';
    ctx.lineWidth = 15;
    ctx.stroke();
  });
  ctx.save();
  ctx.setLineDash([30, 34]);
  ctx.strokeStyle = 'rgba(255,255,255,0.34)';
  ctx.lineWidth = 4;
  ctx.stroke(track.path);
  ctx.restore();

  asphaltSpeckles.forEach((speckle) => {
    ctx.beginPath();
    ctx.arc(speckle.x, speckle.y, speckle.r, 0, TAU);
    ctx.fillStyle = `rgba(255,255,255,${speckle.a})`;
    ctx.fill();
  });

  // Edge lights.
  for (let i = 0; i < N; i += 16) {
    [-1, 1].forEach((side) => {
      const point = pointAt(i, side * (TRACK_WIDTH / 2 + 15));
      ctx.beginPath();
      ctx.arc(point.x, point.y, 3.2, 0, TAU);
      ctx.fillStyle = (i / 16 + (side > 0 ? 1 : 0)) % 2 === 0 ? '#67e8f9' : '#f0abfc';
      ctx.shadowColor = ctx.fillStyle;
      ctx.shadowBlur = 11;
      ctx.fill();
      ctx.shadowBlur = 0;
    });
  }

  drawStartFinish();
  drawBoostPads();
  ctx.restore();
}

function drawStartFinish() {
  const start = pointAt(0, 0);
  ctx.save();
  ctx.translate(start.x, start.y);
  ctx.rotate(start.heading);

  // Chequered finish band.
  const rows = 3;
  const columns = 12;
  const cellW = 13;
  const cellH = TRACK_WIDTH / columns;
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      ctx.fillStyle = (row + column) % 2 === 0 ? '#ffffff' : '#111827';
      ctx.fillRect(-cellW * rows / 2 + row * cellW, -TRACK_WIDTH / 2 + column * cellH, cellW + 0.5, cellH + 0.5);
    }
  }
  ctx.strokeStyle = 'rgba(255,255,255,0.85)';
  ctx.lineWidth = 2;
  ctx.strokeRect(-cellW * rows / 2, -TRACK_WIDTH / 2, cellW * rows, TRACK_WIDTH);

  // Painted grid boxes behind the line.
  for (let slot = 0; slot < RACER_COUNT; slot += 1) {
    const row = Math.floor(slot / 2);
    const column = slot % 2;
    const x = -(11 + row * 10) * track.spacing;
    const y = column === 0 ? -42 : 42;
    ctx.save();
    ctx.translate(x, y);
    ctx.strokeStyle = slot === 3 ? 'rgba(255,207,63,0.95)' : 'rgba(255,255,255,0.58)';
    ctx.lineWidth = slot === 3 ? 3 : 2;
    roundRectPath(-34, -27, 68, 54, 9);
    ctx.stroke();
    ctx.restore();
  }

  // Gantry towers and banner sit just behind the line so the chequers stay visible.
  const gantryX = -48;
  [-1, 1].forEach((side) => {
    const y = side * (TRACK_WIDTH / 2 + 34);
    const towerGradient = ctx.createLinearGradient(0, y - 24, 0, y + 24);
    towerGradient.addColorStop(0, '#312e81');
    towerGradient.addColorStop(1, '#11113d');
    ctx.fillStyle = towerGradient;
    roundRectPath(gantryX - 20, y - 25, 40, 50, 10);
    ctx.fill();
    ctx.strokeStyle = side < 0 ? '#22d3ee' : '#ff5fc8';
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(gantryX, y, 10, 0, TAU);
    ctx.fillStyle = side < 0 ? '#67e8f9' : '#f0abfc';
    ctx.shadowColor = ctx.fillStyle;
    ctx.shadowBlur = 18;
    ctx.fill();
    ctx.shadowBlur = 0;
  });
  const bannerGradient = ctx.createLinearGradient(0, -TRACK_WIDTH / 2, 0, TRACK_WIDTH / 2);
  bannerGradient.addColorStop(0, 'rgba(8, 145, 178, 0.94)');
  bannerGradient.addColorStop(0.52, 'rgba(79, 70, 229, 0.96)');
  bannerGradient.addColorStop(1, 'rgba(219, 39, 119, 0.94)');
  ctx.fillStyle = bannerGradient;
  roundRectPath(gantryX - 16, -TRACK_WIDTH / 2 - 12, 32, TRACK_WIDTH + 24, 10);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.82)';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.save();
  ctx.translate(gantryX, 0);
  ctx.rotate(-Math.PI / 2);
  text('AURORA APEX', 0, 7, 21, { align: 'center', weight: 950, letterSpacing: '2px' });
  ctx.restore();
  ctx.restore();
}

function drawBoostPads() {
  boostPads.forEach((pad, index) => {
    const point = pointAt(pad.s, pad.lateral);
    ctx.save();
    ctx.translate(point.x, point.y);
    ctx.rotate(point.heading);
    const pulse = 0.72 + 0.28 * Math.sin(elapsed * 5 + index);
    ctx.shadowColor = 'rgba(34, 211, 238, 0.95)';
    ctx.shadowBlur = 20 * pulse;
    roundRectPath(-42, -31, 84, 62, 14);
    ctx.fillStyle = 'rgba(8, 47, 73, 0.78)';
    ctx.fill();
    ctx.strokeStyle = '#22d3ee';
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.shadowBlur = 0;
    [-24, 0, 24].forEach((x, chevronIndex) => {
      ctx.beginPath();
      ctx.moveTo(x - 9, -19);
      ctx.lineTo(x + 11, 0);
      ctx.lineTo(x - 9, 19);
      ctx.strokeStyle = chevronIndex === 1 ? '#ffffff' : '#67e8f9';
      ctx.lineWidth = 7;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.stroke();
    });
    ctx.restore();
  });
}

/*
 * The circuit, island shelf, crystals, kerbs and gantry never move, so they are
 * painted once into an off-screen layer. Each frame then draws that one image
 * plus the moving karts/items, which keeps the race smooth on modest hardware.
 */
const STATIC_TRACK_SCALE = 0.8;
const staticTrackBounds = {
  minX: track.bounds.minX - 390,
  minY: track.bounds.minY - 390,
  width: track.bounds.maxX - track.bounds.minX + 780,
  height: track.bounds.maxY - track.bounds.minY + 780,
};
let staticTrackCanvas = null;

function buildStaticTrack() {
  staticTrackCanvas = document.createElement('canvas');
  staticTrackCanvas.width = Math.ceil(staticTrackBounds.width * STATIC_TRACK_SCALE);
  staticTrackCanvas.height = Math.ceil(staticTrackBounds.height * STATIC_TRACK_SCALE);
  const mainContext = ctx;
  ctx = staticTrackCanvas.getContext('2d');
  ctx.setTransform(
    STATIC_TRACK_SCALE,
    0,
    0,
    STATIC_TRACK_SCALE,
    -staticTrackBounds.minX * STATIC_TRACK_SCALE,
    -staticTrackBounds.minY * STATIC_TRACK_SCALE,
  );
  drawTrack();
  ctx = mainContext;
}

function drawItemBox(box) {
  if (!box.active) return;
  const bob = Math.sin(elapsed * 3.1 + box.phase) * 5;
  const spin = elapsed * 1.55 + box.phase;
  ctx.save();
  ctx.translate(box.x, box.y + bob);
  ctx.rotate(spin);
  ctx.shadowColor = 'rgba(255, 95, 200, 0.95)';
  ctx.shadowBlur = 24;
  const gradient = ctx.createLinearGradient(-20, -20, 20, 20);
  gradient.addColorStop(0, '#fff7ad');
  gradient.addColorStop(0.38, '#ff5fc8');
  gradient.addColorStop(0.72, '#7c3aed');
  gradient.addColorStop(1, '#22d3ee');
  ctx.beginPath();
  ctx.moveTo(0, -25);
  ctx.lineTo(19, -8);
  ctx.lineTo(13, 20);
  ctx.lineTo(-13, 20);
  ctx.lineTo(-19, -8);
  ctx.closePath();
  ctx.fillStyle = gradient;
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.92)';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.shadowBlur = 0;
  ctx.rotate(-spin);
  text('?', 0, 8, 25, { align: 'center', weight: 950, color: '#ffffff' });
  ctx.restore();

  ctx.save();
  ctx.translate(box.x, box.y + 25);
  ctx.scale(1, 0.32);
  ctx.beginPath();
  ctx.arc(0, 0, 20 + Math.sin(elapsed * 3.1 + box.phase) * 2, 0, TAU);
  ctx.strokeStyle = 'rgba(240, 171, 252, 0.55)';
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.restore();
}

function drawSnare(snare) {
  const pulse = 0.78 + 0.22 * Math.sin(elapsed * 6 + snare.phase);
  ctx.save();
  ctx.translate(snare.x, snare.y);
  ctx.shadowColor = 'rgba(192, 132, 252, 0.98)';
  ctx.shadowBlur = 24 * pulse;
  ctx.beginPath();
  ctx.arc(0, 0, 27 * pulse, 0, TAU);
  ctx.strokeStyle = 'rgba(216, 180, 254, 0.62)';
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.rotate(elapsed * 2.4 + snare.phase);
  for (let i = 0; i < 8; i += 1) {
    ctx.save();
    ctx.rotate((i / 8) * TAU);
    ctx.beginPath();
    ctx.moveTo(10, -5);
    ctx.lineTo(25, 0);
    ctx.lineTo(10, 5);
    ctx.closePath();
    ctx.fillStyle = i % 2 ? '#a855f7' : '#e9d5ff';
    ctx.fill();
    ctx.restore();
  }
  const gradient = ctx.createRadialGradient(-5, -6, 2, 0, 0, 18);
  gradient.addColorStop(0, '#ffffff');
  gradient.addColorStop(0.35, '#d8b4fe');
  gradient.addColorStop(1, '#6d28d9');
  ctx.beginPath();
  ctx.arc(0, 0, 16, 0, TAU);
  ctx.fillStyle = gradient;
  ctx.fill();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.restore();
}

function drawParticles() {
  particles.forEach((particle) => {
    const alpha = clamp(particle.life / particle.maxLife, 0, 1);
    ctx.save();
    ctx.translate(particle.x, particle.y);
    ctx.rotate(particle.rotation);
    ctx.globalAlpha = alpha;
    ctx.fillStyle = particle.color;
    if (particle.shape === 'rect') ctx.fillRect(-particle.size / 2, -particle.size / 4, particle.size, particle.size / 2);
    else {
      ctx.beginPath();
      ctx.arc(0, 0, particle.size * (0.55 + alpha * 0.45), 0, TAU);
      ctx.fill();
    }
    ctx.restore();
  });
}

function drawKart(racer) {
  const bob = state === 'menu' || state === 'countdown'
    ? Math.sin(elapsed * 8 + racer.bobPhase) * 0.8
    : Math.sin(elapsed * 18 + racer.bobPhase) * clamp(Math.abs(racer.speed) / 700, 0, 0.7);

  ctx.save();
  ctx.translate(racer.x, racer.y + bob);
  if (racer.isPlayer) {
    ctx.save();
    ctx.scale(1, 0.42);
    ctx.beginPath();
    ctx.arc(0, 18, 43 + Math.sin(elapsed * 5) * 3, 0, TAU);
    ctx.strokeStyle = 'rgba(255, 207, 63, 0.9)';
    ctx.lineWidth = 4;
    ctx.shadowColor = 'rgba(255, 207, 63, 0.9)';
    ctx.shadowBlur = 16;
    ctx.stroke();
    ctx.restore();
  }
  ctx.beginPath();
  ctx.ellipse(5, 15, 36, 17, racer.heading, 0, TAU);
  ctx.fillStyle = 'rgba(0,0,0,0.34)';
  ctx.fill();
  ctx.rotate(racer.heading);

  // Boost flame first, so it streams from beneath the rear wing.
  if (racer.boostTimer > 0) {
    const flame = 46 + Math.sin(elapsed * 34 + racer.bobPhase) * 13;
    const gradient = ctx.createLinearGradient(-30, 0, -30 - flame, 0);
    gradient.addColorStop(0, 'rgba(255,255,255,0.98)');
    gradient.addColorStop(0.25, 'rgba(255,176,32,0.96)');
    gradient.addColorStop(0.68, 'rgba(255,95,200,0.78)');
    gradient.addColorStop(1, 'rgba(124,58,237,0)');
    ctx.beginPath();
    ctx.moveTo(-29, -12);
    ctx.quadraticCurveTo(-42 - flame * 0.55, -4, -31 - flame, 0);
    ctx.quadraticCurveTo(-42 - flame * 0.55, 5, -29, 12);
    ctx.closePath();
    ctx.fillStyle = gradient;
    ctx.shadowColor = 'rgba(255, 176, 32, 0.95)';
    ctx.shadowBlur = 22;
    ctx.fill();
    ctx.shadowBlur = 0;
  }

  // Wheels.
  const wheelPositions = [
    { x: 20, y: -23, front: true }, { x: 20, y: 23, front: true },
    { x: -21, y: -24, front: false }, { x: -21, y: 24, front: false },
  ];
  wheelPositions.forEach((wheel) => {
    ctx.save();
    ctx.translate(wheel.x, wheel.y);
    if (wheel.front) ctx.rotate(racer.steerVisual * 0.42);
    roundRectPath(-10, -6, 20, 12, 5);
    ctx.fillStyle = '#111827';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.34)';
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, 4.2, 0, TAU);
    ctx.fillStyle = '#e5e7eb';
    ctx.fill();
    ctx.restore();
  });

  // Rear wing and supports.
  ctx.fillStyle = racer.accent;
  roundRectPath(-39, -25, 13, 50, 5);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.65)';
  ctx.lineWidth = 1.4;
  ctx.stroke();
  ctx.fillRect(-29, -16, 12, 5);
  ctx.fillRect(-29, 11, 12, 5);

  // Body shell.
  const bodyGradient = ctx.createLinearGradient(-32, -22, 36, 22);
  bodyGradient.addColorStop(0, racer.accent);
  bodyGradient.addColorStop(0.42, racer.body);
  bodyGradient.addColorStop(1, '#ffffff');
  ctx.beginPath();
  ctx.moveTo(39, 0);
  ctx.quadraticCurveTo(34, -17, 14, -20);
  ctx.lineTo(-12, -22);
  ctx.quadraticCurveTo(-31, -20, -32, -8);
  ctx.lineTo(-32, 8);
  ctx.quadraticCurveTo(-31, 20, -12, 22);
  ctx.lineTo(14, 20);
  ctx.quadraticCurveTo(34, 17, 39, 0);
  ctx.closePath();
  ctx.fillStyle = bodyGradient;
  ctx.shadowColor = 'rgba(0,0,0,0.42)';
  ctx.shadowBlur = 10;
  ctx.shadowOffsetY = 4;
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.strokeStyle = 'rgba(255,255,255,0.88)';
  ctx.lineWidth = 2;
  ctx.stroke();

  // Nose stripe, side pods and headlights.
  ctx.beginPath();
  ctx.moveTo(37, 0);
  ctx.lineTo(8, -7);
  ctx.lineTo(8, 7);
  ctx.closePath();
  ctx.fillStyle = racer.accent;
  ctx.fill();
  [-1, 1].forEach((side) => {
    roundRectPath(-17, side * 15 - 5, 30, 10, 5);
    ctx.fillStyle = racer.accent;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(31, side * 10, 4.4, 0, TAU);
    ctx.fillStyle = '#fff7ad';
    ctx.shadowColor = '#fde68a';
    ctx.shadowBlur = 12;
    ctx.fill();
    ctx.shadowBlur = 0;
  });

  // Cockpit and driver helmet.
  ctx.beginPath();
  ctx.ellipse(-5, 0, 18, 14, 0, 0, TAU);
  ctx.fillStyle = '#11113d';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.5)';
  ctx.lineWidth = 1.4;
  ctx.stroke();
  const helmetGradient = ctx.createRadialGradient(-9, -6, 2, -5, 0, 15);
  helmetGradient.addColorStop(0, '#ffffff');
  helmetGradient.addColorStop(0.45, racer.helmet);
  helmetGradient.addColorStop(1, racer.accent);
  ctx.beginPath();
  ctx.arc(-5, 0, 12.5, 0, TAU);
  ctx.fillStyle = helmetGradient;
  ctx.fill();
  ctx.strokeStyle = 'rgba(17,24,39,0.55)';
  ctx.stroke();
  ctx.beginPath();
  ctx.ellipse(2, 0, 7.5, 9, 0, -1.15, 1.15);
  ctx.strokeStyle = '#172554';
  ctx.lineWidth = 5;
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(-16, -8);
  ctx.quadraticCurveTo(-5, -14, 5, -8);
  ctx.strokeStyle = racer.body;
  ctx.lineWidth = 4;
  ctx.stroke();

  // Exhausts and racing number.
  [-8, 8].forEach((y) => {
    ctx.beginPath();
    ctx.arc(-33, y, 4, 0, TAU);
    ctx.fillStyle = '#d1d5db';
    ctx.fill();
    ctx.strokeStyle = '#374151';
    ctx.stroke();
  });
  ctx.save();
  ctx.translate(15, 0);
  ctx.rotate(Math.PI / 2);
  text(String(racer.number), 0, 5, 15, { align: 'center', weight: 950, color: '#11113d', shadow: false });
  ctx.restore();

  if (racer.shieldTimer > 0) {
    const pulse = 1 + Math.sin(elapsed * 6 + racer.bobPhase) * 0.045;
    ctx.beginPath();
    ctx.arc(0, 0, 48 * pulse, 0, TAU);
    const shieldGradient = ctx.createRadialGradient(-14, -16, 4, 0, 0, 50);
    shieldGradient.addColorStop(0, 'rgba(255,255,255,0.28)');
    shieldGradient.addColorStop(0.58, 'rgba(56,189,248,0.12)');
    shieldGradient.addColorStop(1, 'rgba(34,211,238,0.34)');
    ctx.fillStyle = shieldGradient;
    ctx.fill();
    ctx.strokeStyle = 'rgba(125,240,255,0.95)';
    ctx.lineWidth = 3;
    ctx.shadowColor = 'rgba(56,189,248,0.95)';
    ctx.shadowBlur = 18;
    ctx.stroke();
    ctx.shadowBlur = 0;
  }

  if (racer.spinTimer > 0) {
    for (let i = 0; i < 3; i += 1) {
      const angle = elapsed * 7 + i * TAU / 3;
      text('✦', Math.cos(angle) * 31, Math.sin(angle) * 31 + 6, 20, {
        align: 'center',
        color: '#fde68a',
      });
    }
  }
  ctx.restore();

  // Name plate stays upright regardless of kart heading.
  const label = racer.isPlayer ? 'YOU · NOVA' : racer.name;
  ctx.save();
  ctx.font = '800 12px Inter, ui-sans-serif, system-ui, sans-serif';
  const labelWidth = ctx.measureText(label).width + 18;
  roundRectPath(racer.x - labelWidth / 2, racer.y - 56 + bob, labelWidth, 21, 10);
  ctx.fillStyle = racer.isPlayer ? 'rgba(120, 53, 15, 0.88)' : 'rgba(9, 10, 38, 0.76)';
  ctx.fill();
  ctx.strokeStyle = racer.isPlayer ? '#ffcf3f' : 'rgba(255,255,255,0.34)';
  ctx.lineWidth = 1.2;
  ctx.stroke();
  text(label, racer.x, racer.y - 42 + bob, 12, {
    align: 'center',
    weight: 900,
    color: racer.isPlayer ? '#fff7ad' : '#ffffff',
    shadow: false,
  });
  if (racer.isPlayer) {
    const arrowY = racer.y - 70 + Math.sin(elapsed * 5) * 4;
    ctx.beginPath();
    ctx.moveTo(racer.x - 9, arrowY - 10);
    ctx.lineTo(racer.x + 9, arrowY - 10);
    ctx.lineTo(racer.x, arrowY + 2);
    ctx.closePath();
    ctx.fillStyle = '#ffcf3f';
    ctx.shadowColor = 'rgba(255,207,63,0.95)';
    ctx.shadowBlur = 13;
    ctx.fill();
  }
  ctx.restore();
}

function drawFloatingTexts() {
  floatingTexts.forEach((floating) => {
    const alpha = clamp(floating.life / floating.maxLife, 0, 1);
    ctx.save();
    ctx.globalAlpha = alpha;
    text(floating.text, floating.x, floating.y, 17, {
      align: 'center',
      weight: 950,
      color: floating.color,
      shadowBlur: 10,
    });
    ctx.restore();
  });
}

function drawWorld() {
  const scale = worldScale();
  const shakeX = camera.shake ? (rng() - 0.5) * camera.shake : 0;
  const shakeY = camera.shake ? (rng() - 0.5) * camera.shake : 0;
  ctx.save();
  ctx.translate(view.width / 2 + shakeX, view.height / 2 + shakeY);
  ctx.scale(scale, scale);
  ctx.translate(-camera.x, -camera.y);
  if (staticTrackCanvas) {
    ctx.drawImage(
      staticTrackCanvas,
      staticTrackBounds.minX,
      staticTrackBounds.minY,
      staticTrackBounds.width,
      staticTrackBounds.height,
    );
  } else {
    drawTrack();
  }
  const viewHalfWidth = view.width / (2 * scale) + 90;
  const viewHalfHeight = view.height / (2 * scale) + 90;
  itemBoxes.forEach((box) => {
    if (Math.abs(box.x - camera.x) <= viewHalfWidth && Math.abs(box.y - camera.y) <= viewHalfHeight) {
      drawItemBox(box);
    }
  });
  snares.forEach((snare) => {
    if (Math.abs(snare.x - camera.x) <= viewHalfWidth && Math.abs(snare.y - camera.y) <= viewHalfHeight) {
      drawSnare(snare);
    }
  });
  drawParticles();
  [...racers].sort((a, b) => a.y - b.y).forEach(drawKart);
  drawFloatingTexts();
  ctx.restore();

  if (player.boostTimer > 0 && state === 'racing') {
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.28)';
    ctx.lineWidth = 2;
    for (let i = 0; i < 18; i += 1) {
      const y = ((i * 83 + elapsed * 620) % view.height);
      const side = i % 2 === 0 ? 0 : view.width;
      const length = 55 + (i % 5) * 18;
      ctx.beginPath();
      ctx.moveTo(side, y);
      ctx.lineTo(side + (side === 0 ? length : -length), y - 12);
      ctx.stroke();
    }
    ctx.restore();
  }
}

function drawMinimap(x, y, width, height) {
  panel(x, y, width, height, 18, 'rgba(7, 9, 34, 0.68)');
  text('CIRCUIT', x + 14, y + 21, 11, { weight: 950, color: '#a5f3fc', letterSpacing: '1.6px' });
  const pad = 17;
  const mapX = x + pad;
  const mapY = y + 29;
  const mapW = width - pad * 2;
  const mapH = height - 43;
  const scale = Math.min(mapW / (track.bounds.maxX - track.bounds.minX), mapH / (track.bounds.maxY - track.bounds.minY));
  const offsetX = mapX + (mapW - (track.bounds.maxX - track.bounds.minX) * scale) / 2;
  const offsetY = mapY + (mapH - (track.bounds.maxY - track.bounds.minY) * scale) / 2;
  const project = (worldX, worldY) => ({
    x: offsetX + (worldX - track.bounds.minX) * scale,
    y: offsetY + (worldY - track.bounds.minY) * scale,
  });

  ctx.save();
  ctx.beginPath();
  for (let index = 0; index < track.samples.length; index += 4) {
    const sample = track.samples[index];
    const point = project(sample.x, sample.y);
    if (index === 0) ctx.moveTo(point.x, point.y);
    else ctx.lineTo(point.x, point.y);
  }
  ctx.closePath();
  ctx.strokeStyle = 'rgba(34,211,238,0.34)';
  ctx.lineWidth = 8;
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.strokeStyle = '#e0f2fe';
  ctx.lineWidth = 2.4;
  ctx.stroke();
  const start = project(track.samples[0].x, track.samples[0].y);
  ctx.beginPath();
  ctx.arc(start.x, start.y, 4, 0, TAU);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.strokeStyle = '#111827';
  ctx.stroke();
  [...racers].sort((a, b) => Number(a.isPlayer) - Number(b.isPlayer)).forEach((racer) => {
    const point = project(racer.x, racer.y);
    ctx.beginPath();
    ctx.arc(point.x, point.y, racer.isPlayer ? 6 : 4.2, 0, TAU);
    ctx.fillStyle = racer.body;
    ctx.fill();
    ctx.strokeStyle = racer.isPlayer ? '#ffffff' : 'rgba(255,255,255,0.72)';
    ctx.lineWidth = racer.isPlayer ? 2.4 : 1.2;
    ctx.stroke();
  });
  ctx.restore();
}

function drawItemIcon(item, x, y, size = 1) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size, size);
  if (!item) {
    ctx.rotate(Math.PI / 4);
    roundRectPath(-17, -17, 34, 34, 7);
    ctx.strokeStyle = 'rgba(255,255,255,0.38)';
    ctx.setLineDash([5, 5]);
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
    return;
  }
  if (item === 'boost') {
    const gradient = ctx.createLinearGradient(-22, 18, 24, -22);
    gradient.addColorStop(0, '#ff5fc8');
    gradient.addColorStop(0.55, '#ffb020');
    gradient.addColorStop(1, '#fff7ad');
    ctx.beginPath();
    ctx.moveTo(25, -25);
    ctx.quadraticCurveTo(8, -3, -8, 5);
    ctx.quadraticCurveTo(-24, 13, -27, 27);
    ctx.quadraticCurveTo(-10, 24, 4, 13);
    ctx.quadraticCurveTo(20, 0, 25, -25);
    ctx.fillStyle = gradient;
    ctx.shadowColor = 'rgba(255,176,32,0.95)';
    ctx.shadowBlur = 16;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(17, -17, 8, 0, TAU);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
  } else if (item === 'shield') {
    const gradient = ctx.createRadialGradient(-8, -10, 3, 0, 0, 27);
    gradient.addColorStop(0, 'rgba(255,255,255,0.95)');
    gradient.addColorStop(0.45, 'rgba(56,189,248,0.45)');
    gradient.addColorStop(1, 'rgba(34,211,238,0.16)');
    ctx.beginPath();
    ctx.arc(0, 0, 26, 0, TAU);
    ctx.fillStyle = gradient;
    ctx.fill();
    ctx.strokeStyle = '#67e8f9';
    ctx.lineWidth = 3;
    ctx.shadowColor = 'rgba(56,189,248,0.95)';
    ctx.shadowBlur = 16;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(-9, -11, 7, Math.PI * 0.8, Math.PI * 1.65);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 3;
    ctx.stroke();
  } else {
    ctx.shadowColor = 'rgba(192,132,252,0.95)';
    ctx.shadowBlur = 16;
    for (let i = 0; i < 8; i += 1) {
      ctx.save();
      ctx.rotate((i / 8) * TAU + elapsed * 1.4);
      ctx.beginPath();
      ctx.moveTo(9, -5);
      ctx.lineTo(27, 0);
      ctx.lineTo(9, 5);
      ctx.closePath();
      ctx.fillStyle = i % 2 ? '#a855f7' : '#e9d5ff';
      ctx.fill();
      ctx.restore();
    }
    const gradient = ctx.createRadialGradient(-5, -6, 2, 0, 0, 18);
    gradient.addColorStop(0, '#ffffff');
    gradient.addColorStop(0.4, '#d8b4fe');
    gradient.addColorStop(1, '#6d28d9');
    ctx.beginPath();
    ctx.arc(0, 0, 16, 0, TAU);
    ctx.fillStyle = gradient;
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.stroke();
  }
  ctx.restore();
}

function drawHUD() {
  buttons = buttons.filter((button) => button.id === 'start' || button.id === 'restart' || button.id === 'resume');
  if (state === 'menu') return;

  const margin = 18;
  panel(margin, margin, 238, 112, 20);
  text('AURORA APEX', margin + 18, margin + 27, 13, { weight: 950, color: '#a5f3fc', letterSpacing: '1.8px' });
  text(`LAP ${currentLap(player)}/${TOTAL_LAPS}`, margin + 18, margin + 67, 34, { weight: 950 });
  text(`${ordinal(player.position)}`, margin + 158, margin + 67, 34, { weight: 950, color: '#ffcf3f' });
  text(`POS ${player.position}/${RACER_COUNT}   ·   ${formatTime(raceTime)}`, margin + 18, margin + 94, 15, {
    weight: 850,
    color: '#dbeafe',
  });

  // Compact live order: leaders plus the player when outside the top three.
  // The results board replaces it once the race is finished.
  if (state !== 'finished') {
  const ordered = updateRankings();
  const rows = ordered.slice(0, 3);
  if (!rows.includes(player)) rows.push(player);
  panel(margin, margin + 124, 238, 28 + rows.length * 25, 16, 'rgba(7, 9, 34, 0.58)');
  text('LIVE ORDER', margin + 15, margin + 145, 10, { weight: 950, color: '#a5f3fc', letterSpacing: '1.5px' });
  rows.forEach((racer, index) => {
    const y = margin + 169 + index * 25;
    text(String(racer.position), margin + 16, y, 14, { weight: 950, color: racer.isPlayer ? '#ffcf3f' : '#ffffff' });
    ctx.beginPath();
    ctx.arc(margin + 42, y - 5, 6, 0, TAU);
    ctx.fillStyle = racer.body;
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.2;
    ctx.stroke();
    text(racer.isPlayer ? 'YOU · NOVA' : racer.name, margin + 56, y, 13, {
      weight: 900,
      color: racer.isPlayer ? '#fff7ad' : '#e0f2fe',
    });
    const gap = racer === ordered[0] ? 'LEADER' : `+${Math.max(0, (ordered[0].total - racer.total) * track.spacing / 430).toFixed(1)}s`;
    text(gap, margin + 222, y, 11, { align: 'right', weight: 850, color: '#bfdbfe' });
  });
  }

  if (state !== 'finished') {
    const minimapW = clamp(view.width * 0.19, 168, 232);
    const minimapH = minimapW * 0.72;
    drawMinimap(view.width - margin - minimapW, margin, minimapW, minimapH);
  }

  // Held item card; also a mouse/touch button.
  if (state !== 'finished') {
  const itemX = margin;
  const itemY = view.height - margin - 104;
  panel(itemX, itemY, 224, 104, 20, player.item ? 'rgba(42, 16, 72, 0.82)' : 'rgba(7, 9, 34, 0.68)');
  buttons.push({ id: 'item', x: itemX, y: itemY, w: 224, h: 104 });
  text('ITEM', itemX + 16, itemY + 24, 11, { weight: 950, color: '#f0abfc', letterSpacing: '1.8px' });
  drawItemIcon(player.item, itemX + 48, itemY + 62, 0.92);
  if (player.item) {
    text(ITEMS[player.item].name, itemX + 88, itemY + 58, 16, { weight: 950, color: ITEMS[player.item].color });
    text('SPACE / CLICK', itemX + 88, itemY + 80, 11, { weight: 900, color: '#e0f2fe', letterSpacing: '1px' });
  } else {
    text('NO ITEM', itemX + 88, itemY + 58, 16, { weight: 950, color: '#cbd5e1' });
    text('Find a prism crate', itemX + 88, itemY + 80, 12, { weight: 750, color: '#bfdbfe' });
  }
  if (player.shieldTimer > 0) {
    text(`AEGIS ${player.shieldTimer.toFixed(1)}s`, itemX + 16, itemY - 10, 12, { weight: 950, color: '#67e8f9' });
  }

  drawSpeedometer(view.width - margin - 96, view.height - margin - 96, 90);
  }

  const hint = 'WASD / ARROWS drive · SPACE item · SHIFT drift · R restart · P pause · M sound';
  ctx.save();
  ctx.font = '750 12px Inter, ui-sans-serif, system-ui, sans-serif';
  const hintWidth = ctx.measureText(hint).width + 28;
  if (view.width > 900 && state !== 'finished') {
    panel(view.width / 2 - hintWidth / 2, view.height - 42, hintWidth, 28, 14, 'rgba(7,9,34,0.52)');
    text(hint, view.width / 2, view.height - 24, 12, { align: 'center', weight: 750, color: '#dbeafe', shadow: false });
  }
  ctx.restore();

  if (player.wrongWayTimer > 0.45 && state === 'racing') {
    showMessage('WRONG WAY!', 0.25);
  }
  if (player.trackDistance > TRACK_WIDTH / 2 + 7 && state === 'racing') {
    text('OFF TRACK — SLOW!', view.width / 2, 54, 17, {
      align: 'center',
      weight: 950,
      color: '#fda4af',
      letterSpacing: '1px',
    });
  }
  if (message && messageT > 0 && state === 'racing') {
    const scale = 1 + clamp(messageT - 1.45, 0, 0.35) * 0.28;
    ctx.save();
    ctx.translate(view.width / 2, view.height * 0.19);
    ctx.scale(scale, scale);
    text(message, 0, 0, message.length > 18 ? 38 : 54, {
      align: 'center',
      weight: 950,
      color: '#ffffff',
      shadowColor: 'rgba(124,58,237,0.9)',
      shadowBlur: 24,
      letterSpacing: '1px',
    });
    ctx.restore();
  }
}

function drawSpeedometer(cx, cy, radius) {
  const speedKmh = Math.round(Math.abs(player.speed) * 0.255);
  const ratio = clamp(Math.abs(player.speed) / 780, 0, 1);
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, TAU);
  ctx.fillStyle = 'rgba(7,9,34,0.72)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(148,233,255,0.36)';
  ctx.lineWidth = 1.4;
  ctx.stroke();

  const startAngle = Math.PI * 0.78;
  const endAngle = Math.PI * 2.22;
  ctx.beginPath();
  ctx.arc(cx, cy, radius - 14, startAngle, endAngle);
  ctx.strokeStyle = 'rgba(255,255,255,0.16)';
  ctx.lineWidth = 11;
  ctx.lineCap = 'round';
  ctx.stroke();
  const gradient = ctx.createLinearGradient(cx - radius, cy + radius, cx + radius, cy - radius);
  gradient.addColorStop(0, '#22d3ee');
  gradient.addColorStop(0.58, '#b56cff');
  gradient.addColorStop(1, '#ffb020');
  ctx.beginPath();
  ctx.arc(cx, cy, radius - 14, startAngle, startAngle + (endAngle - startAngle) * ratio);
  ctx.strokeStyle = gradient;
  ctx.lineWidth = 11;
  ctx.shadowColor = player.boostTimer > 0 ? 'rgba(255,176,32,0.95)' : 'rgba(34,211,238,0.65)';
  ctx.shadowBlur = player.boostTimer > 0 ? 20 : 9;
  ctx.stroke();
  ctx.shadowBlur = 0;

  for (let i = 0; i <= 8; i += 1) {
    const angle = startAngle + (endAngle - startAngle) * (i / 8);
    const inner = radius - 27;
    const outer = radius - 20;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(angle) * inner, cy + Math.sin(angle) * inner);
    ctx.lineTo(cx + Math.cos(angle) * outer, cy + Math.sin(angle) * outer);
    ctx.strokeStyle = 'rgba(255,255,255,0.62)';
    ctx.lineWidth = 2;
    ctx.stroke();
  }
  text(String(speedKmh), cx, cy + 12, 42, { align: 'center', weight: 950 });
  text('KM/H', cx, cy + 36, 12, { align: 'center', weight: 950, color: '#a5f3fc', letterSpacing: '2px' });
  if (player.boostTimer > 0) {
    text('BOOST!', cx, cy + 58, 14, { align: 'center', weight: 950, color: '#ffb020', letterSpacing: '1.4px' });
  }
  ctx.restore();
}

function drawButton(id, x, y, width, height, label, sublabel = '') {
  const hovered = pointer.x >= x && pointer.x <= x + width && pointer.y >= y && pointer.y <= y + height;
  const gradient = ctx.createLinearGradient(x, y, x + width, y + height);
  gradient.addColorStop(0, hovered ? '#facc15' : '#ffb020');
  gradient.addColorStop(0.55, hovered ? '#fb7185' : '#ff5fc8');
  gradient.addColorStop(1, hovered ? '#a78bfa' : '#7c3aed');
  ctx.save();
  ctx.shadowColor = 'rgba(255,95,200,0.55)';
  ctx.shadowBlur = hovered ? 28 : 18;
  ctx.shadowOffsetY = 6;
  roundRectPath(x, y, width, height, 18);
  ctx.fillStyle = gradient;
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.strokeStyle = 'rgba(255,255,255,0.9)';
  ctx.lineWidth = 2;
  ctx.stroke();
  text(label, x + width / 2, y + height / 2 + (sublabel ? -3 : 8), 22, {
    align: 'center',
    weight: 950,
    color: '#ffffff',
    shadowBlur: 8,
    letterSpacing: '0.6px',
  });
  if (sublabel) {
    text(sublabel, x + width / 2, y + height / 2 + 22, 12, {
      align: 'center',
      weight: 850,
      color: 'rgba(255,255,255,0.92)',
    });
  }
  ctx.restore();
  buttons.push({ id, x, y, w: width, h: height });
}

function drawMenu() {
  buttons = [];
  const { width, height } = view;
  ctx.save();
  const shade = ctx.createLinearGradient(0, 0, 0, height);
  shade.addColorStop(0, 'rgba(5,3,28,0.58)');
  shade.addColorStop(0.42, 'rgba(5,3,28,0.08)');
  shade.addColorStop(1, 'rgba(5,3,28,0.66)');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, width, height);

  text('AURORA APEX', width / 2, 92, clamp(width * 0.072, 52, 92), {
    align: 'center',
    weight: 950,
    color: '#ffffff',
    shadowColor: 'rgba(34,211,238,0.95)',
    shadowBlur: 30,
    letterSpacing: '2px',
  });
  text('K A R T S', width / 2, 139, 34, {
    align: 'center',
    weight: 950,
    color: '#ffcf3f',
    shadowColor: 'rgba(255,95,200,0.9)',
    shadowBlur: 22,
    letterSpacing: '8px',
  });
  text('Three laps under the aurora. Eight karts. One very shiny finish line.', width / 2, 172, 17, {
    align: 'center',
    weight: 750,
    color: '#e0f2fe',
  });

  const cardW = Math.min(760, width - 36);
  const cardX = width / 2 - cardW / 2;
  const cardY = height - 188;
  panel(cardX, cardY, cardW, 158, 24, 'rgba(8,8,40,0.82)');
  const chips = ['3 LAPS', '7 RIVALS', 'PRISM ITEMS', 'ION SNARES'];
  const chipW = (cardW - 56 - 30) / 4;
  chips.forEach((chip, index) => {
    const x = cardX + 28 + index * (chipW + 10);
    roundRectPath(x, cardY + 20, chipW, 34, 17);
    ctx.fillStyle = ['rgba(34,211,238,0.18)', 'rgba(255,95,200,0.18)', 'rgba(255,176,32,0.18)', 'rgba(167,139,250,0.2)'][index];
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.32)';
    ctx.lineWidth = 1.4;
    ctx.stroke();
    text(chip, x + chipW / 2, cardY + 42, 13, { align: 'center', weight: 950, color: '#ffffff', shadow: false });
  });
  drawButton('start', width / 2 - 150, cardY + 68, 300, 58, 'START RACE', 'ENTER OR CLICK');
  text('WASD / arrows drive · Space uses item · Shift drifts · Mouse hold accelerates and steers', width / 2, cardY + 145, 13, {
    align: 'center',
    weight: 750,
    color: '#bfdbfe',
    shadow: false,
  });
  ctx.restore();
}

function drawCountdown() {
  const number = clamp(Math.ceil(countdownT - 0.6), 1, 3);
  const fraction = 1 - ((countdownT - 0.6) % 1);
  ctx.save();
  ctx.fillStyle = 'rgba(5,3,28,0.18)';
  ctx.fillRect(0, 0, view.width, view.height);
  text('GET READY', view.width / 2, 112, 24, {
    align: 'center',
    weight: 950,
    color: '#a5f3fc',
    letterSpacing: '5px',
    shadowColor: 'rgba(34,211,238,0.9)',
    shadowBlur: 18,
  });
  const lightsY = 154;
  for (let i = 0; i < 3; i += 1) {
    const active = i < 4 - number;
    ctx.beginPath();
    ctx.arc(view.width / 2 + (i - 1) * 58, lightsY, 19, 0, TAU);
    ctx.fillStyle = active ? '#ff4d6d' : 'rgba(255,255,255,0.18)';
    ctx.shadowColor = active ? 'rgba(255,77,109,0.95)' : 'transparent';
    ctx.shadowBlur = active ? 24 : 0;
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.72)';
    ctx.lineWidth = 2;
    ctx.stroke();
  }
  ctx.shadowBlur = 0;
  const scale = 1.18 - fraction * 0.18;
  ctx.translate(view.width / 2, 248);
  ctx.scale(scale, scale);
  text(String(number), 0, 42, 118, {
    align: 'center',
    weight: 950,
    color: '#ffffff',
    shadowColor: 'rgba(255,95,200,0.95)',
    shadowBlur: 38,
  });
  ctx.restore();
}

function drawResults() {
  if (!results) return;
  buttons = buttons.filter((button) => button.id === 'item');
  const panelW = Math.min(440, view.width - 36);
  const panelH = Math.min(610, view.height - 36);
  const x = view.width > 900 ? view.width - panelW - 28 : view.width / 2 - panelW / 2;
  const y = Math.max(18, view.height / 2 - panelH / 2);
  panel(x, y, panelW, panelH, 26, 'rgba(8,8,42,0.88)');

  const playerResult = results.find((entry) => entry.racer.isPlayer);
  text(playerResult.place === 1 ? '🏆' : '🏁', x + panelW / 2, y + 66, 54, { align: 'center' });
  text(playerResult.place === 1 ? 'YOU WIN!' : `FINISHED ${ordinal(playerResult.place)}`, x + panelW / 2, y + 116, 42, {
    align: 'center',
    weight: 950,
    color: playerResult.place === 1 ? '#ffcf3f' : '#ffffff',
    shadowColor: 'rgba(255,95,200,0.85)',
    shadowBlur: 22,
  });
  text(`Your time  ${formatTime(playerResult.time)}`, x + panelW / 2, y + 146, 17, {
    align: 'center',
    weight: 850,
    color: '#dbeafe',
  });

  const rowY = y + 178;
  results.forEach((entry, index) => {
    const yy = rowY + index * 39;
    if (entry.racer.isPlayer) {
      roundRectPath(x + 18, yy - 25, panelW - 36, 34, 12);
      ctx.fillStyle = 'rgba(255,207,63,0.18)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,207,63,0.72)';
      ctx.stroke();
    }
    text(ordinal(entry.place), x + 34, yy, 16, {
      weight: 950,
      color: entry.place === 1 ? '#ffcf3f' : '#ffffff',
    });
    ctx.beginPath();
    ctx.arc(x + 88, yy - 6, 8, 0, TAU);
    ctx.fillStyle = entry.racer.body;
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.4;
    ctx.stroke();
    text(entry.racer.isPlayer ? 'YOU · NOVA' : entry.racer.name, x + 106, yy, 16, {
      weight: 900,
      color: entry.racer.isPlayer ? '#fff7ad' : '#e0f2fe',
    });
    text(formatTime(entry.time), x + panelW - 34, yy, 15, {
      align: 'right',
      weight: 850,
      color: '#bfdbfe',
    });
  });

  drawButton('restart', x + panelW / 2 - 132, y + panelH - 82, 264, 56, 'RACE AGAIN', 'ENTER OR CLICK');
}

function drawPaused() {
  if (!paused) return;
  buttons = buttons.filter((button) => button.id !== 'resume');
  ctx.save();
  ctx.fillStyle = 'rgba(5,3,28,0.58)';
  ctx.fillRect(0, 0, view.width, view.height);
  const width = Math.min(430, view.width - 36);
  const x = view.width / 2 - width / 2;
  const y = view.height / 2 - 150;
  panel(x, y, width, 300, 26, 'rgba(8,8,42,0.92)');
  text('PAUSED', view.width / 2, y + 72, 48, { align: 'center', weight: 950, letterSpacing: '3px' });
  text('The aurora is holding its breath.', view.width / 2, y + 106, 16, {
    align: 'center',
    weight: 750,
    color: '#bfdbfe',
  });
  drawButton('resume', view.width / 2 - 125, y + 140, 250, 56, 'RESUME', 'P OR CLICK');
  text('R restarts · M toggles sound', view.width / 2, y + 238, 14, {
    align: 'center',
    weight: 800,
    color: '#dbeafe',
  });
  ctx.restore();
}

function drawVignette() {
  const gradient = ctx.createRadialGradient(
    view.width / 2,
    view.height / 2,
    Math.min(view.width, view.height) * 0.38,
    view.width / 2,
    view.height / 2,
    Math.max(view.width, view.height) * 0.74,
  );
  gradient.addColorStop(0, 'rgba(0,0,0,0)');
  gradient.addColorStop(1, 'rgba(2,0,18,0.42)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, view.width, view.height);
}

function draw() {
  ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
  drawBackground();
  drawWorld();
  drawVignette();
  if (state === 'menu') drawMenu();
  else {
    drawHUD();
    if (state === 'countdown') drawCountdown();
    if (state === 'finished') drawResults();
  }
  drawPaused();
}

/* -------------------------------------------------------------------- boot */

buildStaticTrack();
resetRace(raceSeed);
if (shotMode) stageShot(shotName);
else {
  state = 'menu';
  setStatus('Aurora Apex Karts. Press Enter or click Start Race.');
}

// A tiny read-only handle for local play-testing and screenshot verification.
window.AuroraApex = {
  get state() { return state; },
  get player() {
    return {
      position: player.position,
      lap: currentLap(player),
      speed: player.speed,
      item: player.item,
      total: player.total,
    };
  },
  get racers() { return racers.length; },
};

let previousTimestamp = performance.now();
let paintedFrames = 0;
let updateAccumulator = 0;
function frame(timestamp) {
  // Fixed 60 Hz simulation steps keep race time honest even if painting dips
  // below 60 fps; a long stall is capped rather than replayed all at once.
  const elapsedSeconds = clamp((timestamp - previousTimestamp) / 1000, 0, 0.12);
  previousTimestamp = timestamp;
  updateAccumulator += elapsedSeconds;
  let steps = 0;
  while (updateAccumulator >= 1 / 60 && steps < 8) {
    update(1 / 60);
    updateAccumulator -= 1 / 60;
    steps += 1;
  }
  if (steps === 8) updateAccumulator = 0;
  draw();
  paintedFrames += 1;
  if (shotMode && paintedFrames >= 2) window.__shotReady = true;
  window.requestAnimationFrame(frame);
}
window.requestAnimationFrame(frame);
