/*
 * BOUNCE! — Poolside Physics Pinball
 * A self-contained 2D physics pinball toy. No libraries, no build step.
 *
 * The world is 720 x 960 logical pixels. The simulation runs at a fixed 240 Hz
 * while rendering follows requestAnimationFrame. Collisions are resolved
 * against the same geometry that is drawn on the table.
 */
(() => {
  'use strict';

  // ---------------------------------------------------------------------------
  // Constants & small helpers
  // ---------------------------------------------------------------------------
  const VIEW_W = 720;
  const VIEW_H = 960;
  const TAU = Math.PI * 2;
  const FIXED = 1 / 240;

  const GRAVITY = 1280;
  const BALL_R = 31;
  const MAX_SPEED = 1520;
  const WALL_REST = 0.78;
  const FLIP_REST = 0.35;
  const COMBO_TIME = 2.8;
  const COMBO_MAX_HITS = 7; // +1 displayed multiplier => x8 max
  const SAVE_TIME = 7.0;
  const DRAIN_DELAY = 1.35;
  const SAVE_DELAY = 0.85;
  const SPRITE_H = 104;

  const C = {
    cream: '#fff4dc',
    gold: '#ffc75a',
    goldSoft: '#ffe2a2',
    cyan: '#4bdcf2',
    coral: '#ff6b7a',
    violet: '#9b8cff',
    white: '#ffffff',
    navy: '#070d2a',
    ink: '#050a24',
  };
  const FONT_DISPLAY = "'Bungee', Impact, sans-serif";
  const FONT_BODY = "'Outfit', 'Trebuchet MS', sans-serif";

  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const rand = (lo, hi) => lo + Math.random() * (hi - lo);
  const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);
  const fmt = (n) => Math.floor(n).toLocaleString('en-US');
  const reduceMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  function rgba(hex, a) {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
  }

  function loadNumber(key, fallback) {
    try {
      const v = Number(localStorage.getItem(key));
      return Number.isFinite(v) && v >= 0 ? v : fallback;
    } catch (_) {
      return fallback;
    }
  }
  function saveNumber(key, value) {
    try { localStorage.setItem(key, String(value)); } catch (_) { /* storage unavailable */ }
  }
  function loadFlag(key) {
    try { return localStorage.getItem(key) === '1'; } catch (_) { return false; }
  }
  function saveFlag(key, value) {
    try { localStorage.setItem(key, value ? '1' : '0'); } catch (_) { /* storage unavailable */ }
  }

  function roundRectPath(c, x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    c.beginPath();
    c.moveTo(x + rr, y);
    c.arcTo(x + w, y, x + w, y + h, rr);
    c.arcTo(x + w, y + h, x, y + h, rr);
    c.arcTo(x, y + h, x, y, rr);
    c.arcTo(x, y, x + w, y, rr);
    c.closePath();
  }

  function starPath(c, cx, cy, outer, inner, points = 5, rot = -Math.PI / 2) {
    c.beginPath();
    for (let i = 0; i < points * 2; i++) {
      const r = i % 2 === 0 ? outer : inner;
      const a = rot + (i * Math.PI) / points;
      const x = cx + Math.cos(a) * r;
      const y = cy + Math.sin(a) * r;
      if (i === 0) c.moveTo(x, y);
      else c.lineTo(x, y);
    }
    c.closePath();
  }

  // ---------------------------------------------------------------------------
  // DOM handles
  // ---------------------------------------------------------------------------
  const byId = (id) => document.getElementById(id);
  const canvas = byId('game');
  const ctx = canvas.getContext('2d');

  const ui = {
    score: byId('score'),
    best: byId('best'),
    comboTag: byId('comboTag'),
    comboFill: byId('comboFill'),
    comboCell: document.querySelector('.hud-combo'),
    levelStat: byId('levelStat'),
    ballDots: byId('ballDots'),
    pearlPips: byId('pearlPips'),
    saveRow: byId('saveRow'),
    saveText: byId('saveText'),
    overlay: byId('overlay'),
    menuPanel: byId('menuPanel'),
    resultPanel: byId('resultPanel'),
    pausePanel: byId('pausePanel'),
    playBtn: byId('playBtn'),
    againBtn: byId('againBtn'),
    resumeBtn: byId('resumeBtn'),
    resultKicker: byId('resultKicker'),
    resultTitle: byId('resultTitle'),
    finalScore: byId('finalScore'),
    finalBest: byId('finalBest'),
    finalLevel: byId('finalLevel'),
    finalPearls: byId('finalPearls'),
    soundBtn: byId('soundBtn'),
    pauseBtn: byId('pauseBtn'),
    flipLeft: byId('flipLeft'),
    flipRight: byId('flipRight'),
    live: byId('liveRegion'),
  };

  function announce(message) {
    if (!ui.live) return;
    ui.live.textContent = '';
    window.setTimeout(() => { ui.live.textContent = message; }, 30);
  }

  // ---------------------------------------------------------------------------
  // Sound — tiny WebAudio synth, created lazily on the first user gesture
  // ---------------------------------------------------------------------------
  const Sfx = (() => {
    let ac = null;
    let master = null;
    const VOLUME = 0.26;
    let enabled = !loadFlag('bounce-muted-v1');

    function ensure() {
      if (!enabled) return null;
      if (!ac) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        try {
          ac = new AC();
          master = ac.createGain();
          master.gain.value = VOLUME;
          master.connect(ac.destination);
        } catch (_) {
          ac = null;
          master = null;
          return null;
        }
      }
      if (ac.state === 'suspended') ac.resume().catch(() => {});
      return ac;
    }

    function tone(freq, dur, opts = {}) {
      const c = ensure();
      if (!c) return;
      const { type = 'sine', vol = 0.3, slideTo = null, delay = 0, attack = 0.006 } = opts;
      try {
        const t0 = c.currentTime + delay;
        const osc = c.createOscillator();
        const gain = c.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(Math.max(30, freq), t0);
        if (slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(30, slideTo), t0 + dur);
        gain.gain.setValueAtTime(0.0001, t0);
        gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), t0 + attack);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
        osc.connect(gain);
        gain.connect(master);
        osc.start(t0);
        osc.stop(t0 + dur + 0.04);
      } catch (_) { /* audio is decorative */ }
    }

    function noiseBurst(dur, opts = {}) {
      const c = ensure();
      if (!c) return;
      const { vol = 0.15, from = 600, to = 1600, q = 0.8, delay = 0 } = opts;
      try {
        const t0 = c.currentTime + delay;
        const len = Math.max(1, Math.floor(c.sampleRate * dur));
        const buf = c.createBuffer(1, len, c.sampleRate);
        const data = buf.getChannelData(0);
        for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
        const src = c.createBufferSource();
        src.buffer = buf;
        const filter = c.createBiquadFilter();
        filter.type = 'bandpass';
        filter.Q.value = q;
        filter.frequency.setValueAtTime(Math.max(40, from), t0);
        filter.frequency.exponentialRampToValueAtTime(Math.max(40, to), t0 + dur);
        const gain = c.createGain();
        gain.gain.setValueAtTime(0.0001, t0);
        gain.gain.exponentialRampToValueAtTime(vol, t0 + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
        src.connect(filter);
        filter.connect(gain);
        gain.connect(master);
        src.start(t0);
        src.stop(t0 + dur + 0.03);
      } catch (_) { /* audio is decorative */ }
    }

    return {
      ensure,
      get enabled() { return enabled; },
      toggle() {
        enabled = !enabled;
        saveFlag('bounce-muted-v1', !enabled);
        if (enabled) {
          ensure();
          if (ac && master) master.gain.setTargetAtTime(VOLUME, ac.currentTime, 0.015);
        } else if (ac && master) {
          master.gain.setTargetAtTime(0, ac.currentTime, 0.015);
        }
        return enabled;
      },
      bumper(i) {
        const base = [329.63, 392.0, 523.25][i % 3];
        tone(base, 0.15, { type: 'triangle', vol: 0.44, slideTo: base * 1.9 });
        tone(base * 2, 0.09, { type: 'sine', vol: 0.13, delay: 0.01 });
      },
      sling() {
        tone(300, 0.09, { type: 'triangle', vol: 0.24, slideTo: 520 });
        noiseBurst(0.05, { vol: 0.08, from: 700, to: 1800 });
      },
      flip() {
        noiseBurst(0.045, { vol: 0.085, from: 500, to: 1400, q: 1 });
        tone(160, 0.055, { type: 'triangle', vol: 0.15, slideTo: 105 });
      },
      pearl(i) {
        const scale = [523.25, 587.33, 659.25, 783.99, 880.0];
        const f = scale[i % 5] * 2;
        tone(f, 0.18, { type: 'sine', vol: 0.25 });
        tone(f * 1.5, 0.13, { type: 'sine', vol: 0.1, delay: 0.025 });
      },
      level() {
        [523.25, 659.25, 783.99, 1046.5, 1318.5].forEach((f, i) => {
          tone(f, 0.28, { type: 'triangle', vol: 0.27, delay: i * 0.075 });
        });
      },
      launch() {
        noiseBurst(0.24, { vol: 0.15, from: 260, to: 2100, q: 0.6 });
        tone(170, 0.24, { type: 'sine', vol: 0.23, slideTo: 560 });
      },
      drain() {
        tone(300, 0.34, { type: 'sawtooth', vol: 0.11, slideTo: 75 });
        tone(180, 0.38, { type: 'sine', vol: 0.2, slideTo: 58, delay: 0.04 });
      },
      save() {
        [660, 880, 1174.7].forEach((f, i) => tone(f, 0.16, { type: 'triangle', vol: 0.24, delay: i * 0.07 }));
      },
      gameover() {
        [392, 329.63, 261.63, 196].forEach((f, i) => tone(f, 0.36, { type: 'triangle', vol: 0.26, delay: i * 0.14 }));
      },
      pause() { tone(520, 0.08, { type: 'sine', vol: 0.14, slideTo: 390 }); },
      click() { tone(760, 0.055, { type: 'sine', vol: 0.13, slideTo: 940 }); },
    };
  })();

  // ---------------------------------------------------------------------------
  // Art assets
  // ---------------------------------------------------------------------------
  const sprite = new Image();
  let spriteReady = false;
  sprite.onload = () => { spriteReady = true; };
  sprite.src = 'assets/figure.png';

  const face = new Image();
  let faceReady = false;
  face.onload = () => { faceReady = true; };
  face.src = 'assets/face.png';

  // ---------------------------------------------------------------------------
  // Table geometry (logical 720 x 960)
  // ---------------------------------------------------------------------------
  function buildBoundary() {
    const raw = [[224, 924], [128, 898], [52, 838], [28, 770], [28, 128]];
    for (let i = 1; i <= 14; i++) {
      const a = Math.PI + (Math.PI / 2) * (i / 14);
      raw.push([128 + 100 * Math.cos(a), 128 + 100 * Math.sin(a)]);
    }
    raw.push([592, 28]);
    for (let i = 1; i <= 14; i++) {
      const a = -Math.PI / 2 + (Math.PI / 2) * (i / 14);
      raw.push([592 + 100 * Math.cos(a), 128 + 100 * Math.sin(a)]);
    }
    raw.push([692, 770], [668, 838], [592, 898], [496, 924]);

    const pts = raw.map(([x, y]) => ({ x, y }));
    const segs = [];
    for (let i = 0; i < pts.length - 1; i++) {
      segs.push({ ax: pts[i].x, ay: pts[i].y, bx: pts[i + 1].x, by: pts[i + 1].y });
    }
    const path = new Path2D();
    pts.forEach((p, i) => (i === 0 ? path.moveTo(p.x, p.y) : path.lineTo(p.x, p.y)));

    const clip = new Path2D();
    pts.forEach((p, i) => (i === 0 ? clip.moveTo(p.x, p.y) : clip.lineTo(p.x, p.y)));
    clip.lineTo(496, VIEW_H);
    clip.lineTo(224, VIEW_H);
    clip.closePath();

    return { pts, segs, path, clip };
  }
  const boundary = buildBoundary();

  const bumpers = [
    { x: 360, y: 178, r: 46, color: '#ffc75a', light: '#fff1bf', dark: '#d96a24', points: 100, flash: 0, cool: 0 },
    { x: 192, y: 270, r: 43, color: '#ff6b7a', light: '#ffd0d6', dark: '#a5244d', points: 100, flash: 0, cool: 0 },
    { x: 528, y: 270, r: 43, color: '#4bdcf2', light: '#d3f8ff', dark: '#18669c', points: 100, flash: 0, cool: 0 },
  ];

  const pearlDefs = [
    { x: 360, y: 372 },
    { x: 118, y: 436 },
    { x: 602, y: 436 },
    { x: 220, y: 558 },
    { x: 500, y: 558 },
  ];

  const slings = [
    {
      side: 'left',
      pts: [[48, 668], [168, 723], [52, 770]],
      flash: 0,
      cool: 0,
    },
    {
      side: 'right',
      pts: [[672, 668], [552, 723], [668, 770]],
      flash: 0,
      cool: 0,
    },
  ];

  const REST_ANGLE = 0.4014; // 23 degrees
  const ACTIVE_ANGLE = -0.6458; // -37 degrees
  const flipperLeft = {
    side: 'left', px: 184, py: 796, len: 136, rad: 12,
    restAngle: REST_ANGLE, activeAngle: ACTIVE_ANGLE, angle: REST_ANGLE, omega: 0,
    holdUntil: 0, speedUp: 17.5, speedDown: 12, accent: '#4bdcf2', flash: 0,
  };
  const flipperRight = {
    side: 'right', px: 536, py: 796, len: 136, rad: 12,
    restAngle: Math.PI - REST_ANGLE, activeAngle: Math.PI - ACTIVE_ANGLE, angle: Math.PI - REST_ANGLE, omega: 0,
    holdUntil: 0, speedUp: 17.5, speedDown: 12, accent: '#ff6b7a', flash: 0,
  };
  const flippers = [flipperLeft, flipperRight];

  // ---------------------------------------------------------------------------
  // Game state
  // ---------------------------------------------------------------------------
  let state = 'menu'; // menu | playing | drained | gameover | paused
  let prevState = 'playing';
  let stateTime = 0;
  let simTime = 0;
  let elapsed = 0;

  let score = 0;
  let best = Math.floor(loadNumber('bounce-best-v1', 0));
  let runBestAtStart = best;
  let newRecord = false;
  let lives = 3;
  let level = 1;
  let comboCount = 0;
  let comboWindow = 0;
  let saveTimer = 0;
  let pearlResetTimer = 0;
  let totalPearls = 0;
  let pendingSaved = false;
  let drainDelay = DRAIN_DELAY;
  let resultShown = false;

  let pearls = pearlDefs.map(() => ({ collected: false }));

  const ball = { x: 360, y: 710, vx: 0, vy: 0, angle: 0, spin: 0, r: BALL_R, active: false };

  const input = { left: new Set(), right: new Set() };
  const canvasPointers = new Map();

  let particles = [];
  let rings = [];
  let floats = [];
  let trail = [];
  let toast = null;
  let shake = 0;
  let trailTimer = 0;
  let wallFxAt = 0;
  let lastSaveUI = '';

  let pixelRatio = 1;
  let bgCanvas = null;
  let grainPattern = null;

  const bubbles = Array.from({ length: 20 }, () => ({
    x: rand(70, 650),
    y: rand(120, 930),
    r: rand(2, 6.5),
    speed: rand(9, 24),
    phase: rand(0, TAU),
    wobble: rand(4, 12),
    alpha: rand(0.06, 0.18),
  }));

  // ---------------------------------------------------------------------------
  // Visual effects
  // ---------------------------------------------------------------------------
  function addParticles(x, y, count, colors, opts = {}) {
    const {
      speedMin = 60, speedMax = 300, lifeMin = 0.35, lifeMax = 0.8,
      sizeMin = 2, sizeMax = 5, gravity = 420, drag = 0.985,
      angle = 0, spread = TAU, types = ['dot'],
    } = opts;
    for (let i = 0; i < count; i++) {
      const a = angle + (Math.random() - 0.5) * spread;
      const speed = rand(speedMin, speedMax);
      const life = rand(lifeMin, lifeMax);
      particles.push({
        x, y,
        vx: Math.cos(a) * speed,
        vy: Math.sin(a) * speed,
        life, maxLife: life,
        size: rand(sizeMin, sizeMax),
        color: colors[Math.floor(Math.random() * colors.length)],
        type: types[Math.floor(Math.random() * types.length)],
        gravity, drag,
        rot: rand(0, TAU),
        spin: rand(-9, 9),
      });
    }
    if (particles.length > 360) particles.splice(0, particles.length - 360);
  }

  function addRing(x, y, startR, maxR, color, life = 0.42, lineWidth = 5) {
    rings.push({ x, y, startR, maxR, color, life, maxLife: life, lineWidth });
    if (rings.length > 26) rings.shift();
  }

  function addFloat(x, y, text, color = C.cream, size = 16) {
    floats.push({ x, y, text, color, size, life: 0.85, maxLife: 0.85, vy: -54 });
    if (floats.length > 24) floats.shift();
  }

  function addTrail(x, y) {
    trail.push({ x, y, r: rand(4, 9), life: 0.34, maxLife: 0.34 });
    if (trail.length > 28) trail.shift();
  }

  function showToast(title, sub, color, duration = 1.4, y = 612) {
    toast = { title, sub, color, life: duration, maxLife: duration, y };
  }

  function shakeScreen(amount) {
    if (reduceMotion) return;
    shake = Math.max(shake, amount);
  }

  function updateEffects(dt) {
    let w = 0;
    for (let i = 0; i < particles.length; i++) {
      const p = particles[i];
      p.life -= dt;
      if (p.life <= 0) continue;
      const damp = Math.pow(p.drag, dt * 60);
      p.vx *= damp;
      p.vy = p.vy * damp + p.gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.spin * dt;
      particles[w++] = p;
    }
    particles.length = w;

    w = 0;
    for (let i = 0; i < rings.length; i++) {
      const r = rings[i];
      r.life -= dt;
      if (r.life > 0) rings[w++] = r;
    }
    rings.length = w;

    w = 0;
    for (let i = 0; i < floats.length; i++) {
      const f = floats[i];
      f.life -= dt;
      if (f.life <= 0) continue;
      f.y += f.vy * dt;
      f.vy *= Math.pow(0.96, dt * 60);
      floats[w++] = f;
    }
    floats.length = w;

    w = 0;
    for (let i = 0; i < trail.length; i++) {
      const t = trail[i];
      t.life -= dt;
      if (t.life > 0) trail[w++] = t;
    }
    trail.length = w;

    if (toast) {
      toast.life -= dt;
      if (toast.life <= 0) toast = null;
    }
    if (shake > 0) {
      shake = Math.max(0, shake - dt * 26);
    }
    for (const b of bumpers) {
      b.flash = Math.max(0, b.flash - dt * 5.2);
      b.cool = Math.max(0, b.cool - dt);
    }
    for (const s of slings) {
      s.flash = Math.max(0, s.flash - dt * 5.6);
      s.cool = Math.max(0, s.cool - dt);
    }
    for (const f of flippers) f.flash = Math.max(0, f.flash - dt * 5);
    for (const b of bubbles) {
      b.y -= b.speed * dt;
      if (b.y < 18) {
        b.y = VIEW_H + 12;
        b.x = rand(60, VIEW_W - 60);
        b.r = rand(2, 6.5);
        b.alpha = rand(0.06, 0.18);
        b.speed = rand(9, 24);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // HUD sync
  // ---------------------------------------------------------------------------
  function bumpElement(node) {
    if (node && typeof node.animate === 'function') {
      node.animate(
        [{ transform: 'scale(1)' }, { transform: 'scale(1.14)' }, { transform: 'scale(1)' }],
        { duration: 230, easing: 'cubic-bezier(.2,.8,.3,1)' }
      );
    }
  }

  function updateScoreUI(animate = false) {
    ui.score.textContent = fmt(score);
    if (score > best) {
      best = score;
      saveNumber('bounce-best-v1', best);
      ui.best.textContent = fmt(best);
      bumpElement(ui.best);
    }
    if (animate) bumpElement(ui.score);
  }

  function updateBestUI(animate = false) {
    ui.best.textContent = fmt(best);
    if (animate) bumpElement(ui.best);
  }

  function updateComboUI() {
    const mult = comboCount + 1;
    ui.comboTag.textContent = '×' + mult;
    ui.comboCell.classList.toggle('is-hot', comboCount > 0);
  }

  function syncComboBar() {
    const pct = comboCount > 0 ? clamp(comboWindow / COMBO_TIME, 0, 1) * 100 : 0;
    ui.comboFill.style.width = pct.toFixed(1) + '%';
  }

  function updateRunUI() {
    ui.levelStat.textContent = String(level);
    const drops = ui.ballDots.children;
    for (let i = 0; i < drops.length; i++) drops[i].classList.toggle('is-full', i < lives);
    ui.ballDots.setAttribute('aria-label', `${lives} drop${lives === 1 ? '' : 's'} remaining`);

    const pips = ui.pearlPips.children;
    let count = 0;
    pearls.forEach((p, i) => {
      if (pips[i]) pips[i].classList.toggle('is-on', p.collected);
      if (p.collected) count++;
    });
    ui.pearlPips.setAttribute('aria-label', `${count} of 5 pearls collected`);
  }

  function syncSaveUI(force = false) {
    const active = (state === 'playing' || state === 'paused') && saveTimer > 0;
    let key;
    if (active) key = 'save:' + saveTimer.toFixed(1);
    else if (state === 'menu') key = 'menu';
    else key = state + ':spent';
    if (!force && key === lastSaveUI) return;
    lastSaveUI = key;
    ui.saveRow.classList.toggle('is-active', active);
    if (active) ui.saveText.textContent = `Ball save ${saveTimer.toFixed(1)}s`;
    else if (state === 'menu') ui.saveText.textContent = 'Ball save ready';
    else ui.saveText.textContent = 'Ball save spent';
  }

  function updateSoundUI() {
    ui.soundBtn.classList.toggle('is-off', !Sfx.enabled);
    ui.soundBtn.setAttribute('aria-label', Sfx.enabled ? 'Mute sound' : 'Unmute sound');
    ui.soundBtn.title = Sfx.enabled ? 'Sound (M)' : 'Unmute sound (M)';
  }

  function updatePauseButton() {
    const canPause = state === 'playing' || state === 'drained' || state === 'paused';
    ui.pauseBtn.disabled = !canPause;
    const paused = state === 'paused';
    ui.pauseBtn.classList.toggle('is-paused', paused);
    ui.pauseBtn.setAttribute('aria-label', paused ? 'Resume game' : 'Pause game');
    ui.pauseBtn.title = paused ? 'Resume (P)' : 'Pause (P)';
  }

  // ---------------------------------------------------------------------------
  // Overlay panel management
  // ---------------------------------------------------------------------------
  const panels = { menu: ui.menuPanel, result: ui.resultPanel, pause: ui.pausePanel };

  function showPanel(name, focus = true) {
    for (const key of Object.keys(panels)) {
      panels[key].hidden = key !== name;
    }
    if (name) {
      ui.overlay.classList.add('is-visible');
      ui.overlay.setAttribute('aria-hidden', 'false');
      if (focus) {
        const target = name === 'menu' ? ui.playBtn : name === 'result' ? ui.againBtn : ui.resumeBtn;
        window.setTimeout(() => {
          if (ui.overlay.classList.contains('is-visible') && document.activeElement !== target) {
            target.focus({ preventScroll: true });
          }
        }, 70);
      }
    } else {
      ui.overlay.classList.remove('is-visible');
      ui.overlay.setAttribute('aria-hidden', 'true');
      if (ui.overlay.contains(document.activeElement)) document.activeElement.blur();
      else if (document.activeElement && document.activeElement !== document.body) {
        // Keep keyboard shortcuts responsive after clicking a control.
        if (document.activeElement.tagName === 'BUTTON') document.activeElement.blur();
      }
    }
  }

  function showResult() {
    resultShown = true;
    const record = newRecord && score > 0;
    ui.resultKicker.textContent = record ? 'New high score!' : 'Run complete';
    ui.resultTitle.textContent = record ? 'New best!' : 'Nice bounce!';
    ui.finalScore.textContent = fmt(score);
    ui.finalBest.textContent = `Best ${fmt(best)}`;
    ui.finalBest.classList.toggle('is-record', record);
    ui.finalLevel.textContent = String(level);
    ui.finalPearls.textContent = String(totalPearls);
    updatePauseButton();
    showPanel('result', true);
  }

  // ---------------------------------------------------------------------------
  // Input plumbing
  // ---------------------------------------------------------------------------
  function flipperFor(side) {
    return side === 'left' ? flipperLeft : flipperRight;
  }

  function pressFlipper(side, source) {
    if (state === 'paused' || state === 'menu' || state === 'gameover') return;
    const set = side === 'left' ? input.left : input.right;
    const fl = flipperFor(side);
    const wasActive = set.size > 0 || simTime < fl.holdUntil;
    set.add(source);
    fl.holdUntil = Math.max(fl.holdUntil, simTime + 0.075);
    if (!wasActive && state === 'playing') Sfx.flip();
  }

  function releaseFlipper(side, source) {
    const set = side === 'left' ? input.left : input.right;
    set.delete(source);
  }

  function releaseAllInputs() {
    input.left.clear();
    input.right.clear();
    canvasPointers.clear();
    for (const fl of flippers) {
      fl.holdUntil = 0;
      fl.omega = 0;
    }
  }

  function bindFlipperButton(button, side) {
    const held = new Set();
    const down = (e) => {
      if (state === 'paused' || state === 'menu' || state === 'gameover') return;
      e.preventDefault();
      const source = 'btn-' + side + '-' + e.pointerId;
      held.add(e.pointerId);
      try { button.setPointerCapture(e.pointerId); } catch (_) { /* not critical */ }
      pressFlipper(side, source);
    };
    const up = (e) => {
      if (!held.has(e.pointerId)) return;
      held.delete(e.pointerId);
      releaseFlipper(side, 'btn-' + side + '-' + e.pointerId);
    };
    button.addEventListener('pointerdown', down);
    button.addEventListener('pointerup', up);
    button.addEventListener('pointercancel', up);
    button.addEventListener('lostpointercapture', up);
    button.addEventListener('contextmenu', (e) => e.preventDefault());
    button.addEventListener('click', (e) => {
      if (e.detail === 0) {
        // Keyboard activation of the on-screen button: give a short flick.
        pressFlipper(side, 'kb-btn-' + side);
        window.setTimeout(() => releaseFlipper(side, 'kb-btn-' + side), 100);
      }
    });
  }

  function bindEvents() {
    ui.playBtn.addEventListener('click', (e) => {
      e.currentTarget.blur();
      Sfx.click();
      startGame();
    });
    ui.againBtn.addEventListener('click', (e) => {
      e.currentTarget.blur();
      Sfx.click();
      startGame();
    });
    ui.resumeBtn.addEventListener('click', (e) => {
      e.currentTarget.blur();
      togglePause();
    });
    ui.soundBtn.addEventListener('click', (e) => {
      e.currentTarget.blur();
      if (Sfx.enabled) Sfx.click();
      Sfx.toggle();
      updateSoundUI();
    });
    ui.pauseBtn.addEventListener('click', (e) => {
      e.currentTarget.blur();
      togglePause();
    });

    bindFlipperButton(ui.flipLeft, 'left');
    bindFlipperButton(ui.flipRight, 'right');

    canvas.addEventListener('pointerdown', (e) => {
      if (state !== 'playing' && state !== 'drained') return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const side = e.clientX - rect.left < rect.width / 2 ? 'left' : 'right';
      canvasPointers.set(e.pointerId, side);
      try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* not critical */ }
      pressFlipper(side, 'canvas-' + e.pointerId);
    });
    const endCanvasPointer = (e) => {
      const side = canvasPointers.get(e.pointerId);
      if (!side) return;
      canvasPointers.delete(e.pointerId);
      releaseFlipper(side, 'canvas-' + e.pointerId);
    };
    canvas.addEventListener('pointerup', endCanvasPointer);
    canvas.addEventListener('pointercancel', endCanvasPointer);
    canvas.addEventListener('lostpointercapture', endCanvasPointer);
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    const leftKeys = new Set(['KeyA', 'ArrowLeft']);
    const rightKeys = new Set(['KeyD', 'ArrowRight']);
    const isControl = (target) => {
      if (!(target instanceof Element)) return false;
      return !!target.closest('button, a, input, select, textarea, [contenteditable="true"]');
    };

    window.addEventListener('keydown', (e) => {
      const code = e.code;
      // Let focused buttons and links handle their own Space/Enter activation.
      if ((code === 'Space' || code === 'Enter') && isControl(e.target)) return;

      if (leftKeys.has(code)) {
        if (state === 'playing' || state === 'drained') {
          e.preventDefault();
          pressFlipper('left', 'key-' + code);
        }
        return;
      }
      if (rightKeys.has(code)) {
        if (state === 'playing' || state === 'drained') {
          e.preventDefault();
          pressFlipper('right', 'key-' + code);
        }
        return;
      }
      if (code === 'Space' || code === 'Enter') {
        if (state === 'menu') {
          e.preventDefault();
          if (!e.repeat) { Sfx.ensure(); Sfx.click(); startGame(); }
        } else if (state === 'gameover') {
          e.preventDefault();
          if (!e.repeat) { Sfx.ensure(); Sfx.click(); startGame(); }
        } else if (state === 'paused') {
          e.preventDefault();
          if (!e.repeat) togglePause();
        } else if (code === 'Space') {
          e.preventDefault();
        }
        return;
      }
      if (code === 'KeyP' || code === 'Escape') {
        if (!e.repeat && (state === 'playing' || state === 'drained' || state === 'paused')) {
          e.preventDefault();
          togglePause();
        }
        return;
      }
      if (code === 'KeyR') {
        if (!e.repeat && state !== 'menu') {
          e.preventDefault();
          Sfx.ensure();
          startGame();
        }
        return;
      }
      if (code === 'KeyM') {
        if (!e.repeat) {
          e.preventDefault();
          if (Sfx.enabled) Sfx.click();
          Sfx.toggle();
          updateSoundUI();
        }
      }
    });

    window.addEventListener('keyup', (e) => {
      if (leftKeys.has(e.code)) releaseFlipper('left', 'key-' + e.code);
      if (rightKeys.has(e.code)) releaseFlipper('right', 'key-' + e.code);
    });

    window.addEventListener('blur', () => {
      if (state === 'playing' || state === 'drained') togglePause(true);
      else releaseAllInputs();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && (state === 'playing' || state === 'drained')) togglePause(true);
    });
  }

  // ---------------------------------------------------------------------------
  // Scoring, pickups & run flow
  // ---------------------------------------------------------------------------
  function addScore(amount) {
    score += amount;
    updateScoreUI(true);
  }

  function registerHit(base, x, y, color) {
    if (state !== 'playing') return 0;
    comboCount = Math.min(comboCount + 1, COMBO_MAX_HITS);
    comboWindow = COMBO_TIME;
    const mult = comboCount + 1;
    const gain = Math.round(base * mult);
    addScore(gain);
    updateComboUI();
    addFloat(clamp(x, 48, VIEW_W - 48), clamp(y, 120, VIEW_H - 70), '+' + fmt(gain), color, mult >= 3 ? 18 : 16);
    if (mult >= 2) {
      addFloat(clamp(x, 48, VIEW_W - 48), clamp(y - 22, 100, VIEW_H - 80), 'COMBO ×' + mult, '#b9f2ff', 11);
    }
    return gain;
  }

  function resetPearls() {
    for (const p of pearls) p.collected = false;
    pearlResetTimer = 0;
    updateRunUI();
  }

  function completeLevel() {
    const clearedLevel = level;
    const bonus = 2000 * clearedLevel;
    addScore(bonus);
    level += 1;
    pearlResetTimer = 1.15;
    comboCount = Math.min(COMBO_MAX_HITS, comboCount + 1);
    comboWindow = Math.max(comboWindow, 3.4);
    updateComboUI();
    updateRunUI();
    showToast('TIDE BONUS!', `+${fmt(bonus)}  ·  LEVEL ${level}`, C.gold, 1.65, 608);
    Sfx.level();
    shakeScreen(5.2);
    pearlDefs.forEach((d, i) => {
      addRing(d.x, d.y, 18, 100 + i * 4, C.gold, 0.75, 5);
      addParticles(d.x, d.y, 12, [C.gold, C.goldSoft, C.cream, C.cyan], {
        speedMin: 80, speedMax: 330, lifeMin: 0.5, lifeMax: 1.0,
        sizeMin: 2.5, sizeMax: 5.5, gravity: 300, types: ['star', 'dot'],
      });
    });
    announce(`Tide bonus! Level ${level}.`);
  }

  function collectPearl(index) {
    const p = pearls[index];
    const d = pearlDefs[index];
    if (!p || p.collected) return;
    p.collected = true;
    totalPearls += 1;
    registerHit(50, d.x, d.y - 24, C.goldSoft);
    Sfx.pearl(index);
    addRing(d.x, d.y, 16, 72, C.goldSoft, 0.48, 4);
    addParticles(d.x, d.y, 12, [C.gold, C.goldSoft, C.cream, C.white], {
      speedMin: 70, speedMax: 270, lifeMin: 0.35, lifeMax: 0.75,
      sizeMin: 2, sizeMax: 4.5, gravity: 340, types: ['star', 'dot'],
    });
    updateRunUI();
    if (pearls.every((item) => item.collected)) completeLevel();
  }

  function checkPearlPickups() {
    if (pearlResetTimer > 0) return;
    for (let i = 0; i < pearls.length; i++) {
      if (pearls[i].collected) continue;
      const d = pearlDefs[i];
      const dx = ball.x - d.x;
      const dy = ball.y - d.y;
      if (dx * dx + dy * dy < (BALL_R + 22) * (BALL_R + 22)) collectPearl(i);
    }
  }

  function resetGameState() {
    score = 0;
    lives = 3;
    level = 1;
    comboCount = 0;
    comboWindow = 0;
    saveTimer = 0;
    pearlResetTimer = 0;
    totalPearls = 0;
    pendingSaved = false;
    drainDelay = DRAIN_DELAY;
    resultShown = false;
    newRecord = false;
    runBestAtStart = best;
    pearls = pearlDefs.map(() => ({ collected: false }));

    ball.active = false;
    ball.x = 360;
    ball.y = 710;
    ball.vx = 0;
    ball.vy = 0;
    ball.angle = 0;
    ball.spin = 0;

    particles = [];
    rings = [];
    floats = [];
    trail = [];
    toast = null;
    shake = 0;
    trailTimer = 0;
    wallFxAt = 0;

    for (const b of bumpers) { b.flash = 0; b.cool = 0; }
    for (const s of slings) { s.flash = 0; s.cool = 0; }
    for (const f of flippers) {
      f.angle = f.restAngle;
      f.omega = 0;
      f.holdUntil = 0;
      f.flash = 0;
    }
    releaseAllInputs();

    updateBestUI(false);
    updateScoreUI(false);
    updateComboUI();
    updateRunUI();
    lastSaveUI = '';
    syncSaveUI(true);
  }

  function serveBall(resetSave = true) {
    ball.x = 360;
    ball.y = 710;
    ball.vx = rand(-46, 46);
    ball.vy = -1320;
    ball.angle = rand(-0.3, 0.3);
    ball.spin = 0;
    ball.active = true;
    trail = [];
    trailTimer = 0;
    if (resetSave) saveTimer = SAVE_TIME;
    state = 'playing';
    prevState = 'playing';
    stateTime = 0;
    pendingSaved = false;
    Sfx.launch();
    addRing(ball.x, ball.y, 10, 62, C.cyan, 0.4, 4);
    addParticles(ball.x, ball.y, 12, [C.cyan, C.cream, C.gold], {
      speedMin: 60, speedMax: 280, lifeMin: 0.3, lifeMax: 0.6,
      sizeMin: 2, sizeMax: 4, gravity: 160, types: ['dot', 'star'],
      angle: Math.PI / 2, spread: 2.2,
    });
    updatePauseButton();
    syncSaveUI(true);
  }

  function launchAfterDrain() {
    const wasSaved = pendingSaved;
    pendingSaved = false;
    serveBall(!wasSaved);
  }

  function startGame() {
    Sfx.ensure();
    resetGameState();
    showPanel(null);
    serveBall(true);
  }

  function startGameOver() {
    state = 'gameover';
    stateTime = 0;
    resultShown = false;
    pendingSaved = false;
    releaseAllInputs();
    newRecord = score > runBestAtStart && score > 0;
    if (score > best) {
      best = score;
      saveNumber('bounce-best-v1', best);
      updateBestUI(false);
    }
    updateRunUI();
    updatePauseButton();
    syncSaveUI(true);
    needsRender = true;
    Sfx.gameover();
    shakeScreen(4);
    announce(`Run over. Final score ${fmt(score)}.`);
  }

  function togglePause(forcePause = false) {
    if (state === 'paused') {
      if (forcePause) return;
      state = prevState || 'playing';
      needsRender = true;
      showPanel(null);
      updatePauseButton();
      Sfx.pause();
      announce('Game resumed.');
    } else if (state === 'playing' || state === 'drained') {
      prevState = state;
      state = 'paused';
      releaseAllInputs();
      updatePauseButton();
      needsRender = true;
      showPanel('pause', true);
      Sfx.pause();
      announce('Game paused.');
    }
  }

  function onSaveExpired() {
    lastSaveUI = '';
    syncSaveUI(true);
    addFloat(360, 150, 'SAVE SPENT', '#a9b9e2', 11);
  }

  function onDrain() {
    if (!ball.active || state !== 'playing') return;
    const drainX = clamp(ball.x, 260, 460);
    ball.active = false;
    ball.vx = 0;
    ball.vy = 0;
    trail = [];
    addRing(drainX, 924, 8, 74, C.coral, 0.5, 5);
    addParticles(drainX, 934, 10, [C.coral, '#ffb2bb', C.cream], {
      speedMin: 60, speedMax: 240, lifeMin: 0.35, lifeMax: 0.7,
      sizeMin: 2, sizeMax: 4, gravity: 480, types: ['dot'],
      angle: -Math.PI / 2, spread: 2.0,
    });
    comboCount = 0;
    comboWindow = 0;
    updateComboUI();

    if (saveTimer > 0) {
      // First drain with the save shield active costs nothing.
      saveTimer = 0;
      pendingSaved = true;
      drainDelay = SAVE_DELAY;
      state = 'drained';
      stateTime = 0;
      Sfx.save();
      showToast('BALL SAVED!', 'One free drop — go again', C.cyan, 1.15, 612);
      addParticles(drainX, 900, 16, [C.cyan, C.cream, C.gold], {
        speedMin: 100, speedMax: 360, lifeMin: 0.4, lifeMax: 0.8,
        sizeMin: 2, sizeMax: 5, gravity: -140, types: ['dot', 'star'],
        angle: -Math.PI / 2, spread: 2.5,
      });
      syncSaveUI(true);
      announce('Ball saved. One free drop.');
      return;
    }

    lives = Math.max(0, lives - 1);
    updateRunUI();
    syncSaveUI(true);
    if (lives > 0) {
      pendingSaved = false;
      drainDelay = DRAIN_DELAY;
      state = 'drained';
      stateTime = 0;
      Sfx.drain();
      addFloat(360, 690, 'DROP LOST', '#ffb3ba', 14);
      announce(`${lives} drop${lives === 1 ? '' : 's'} remaining.`);
    } else {
      Sfx.drain();
      addFloat(360, 690, 'LAST DROP', '#ffb3ba', 14);
      startGameOver();
    }
  }

  // ---------------------------------------------------------------------------
  // Collision helpers
  // ---------------------------------------------------------------------------
  function closestOnSegment(px, py, ax, ay, bx, by) {
    const abx = bx - ax;
    const aby = by - ay;
    const l2 = abx * abx + aby * aby || 1;
    const t = clamp(((px - ax) * abx + (py - ay) * aby) / l2, 0, 1);
    return { x: ax + abx * t, y: ay + aby * t };
  }

  function flipperTip(fl) {
    return {
      x: fl.px + Math.cos(fl.angle) * fl.len,
      y: fl.py + Math.sin(fl.angle) * fl.len,
    };
  }

  function reflectBall(nx, ny, restitution, tangentKeep = 1) {
    const vn = ball.vx * nx + ball.vy * ny;
    if (vn >= 0) return 0;
    ball.vx -= (1 + restitution) * vn * nx;
    ball.vy -= (1 + restitution) * vn * ny;
    if (tangentKeep < 1) {
      const tx = -ny;
      const ty = nx;
      const vt = ball.vx * tx + ball.vy * ty;
      const loss = vt * (1 - tangentKeep);
      ball.vx -= loss * tx;
      ball.vy -= loss * ty;
    }
    return -vn;
  }

  function collideBoundary() {
    const r = ball.r;
    for (let i = 0; i < boundary.segs.length; i++) {
      const s = boundary.segs[i];
      const abx = s.bx - s.ax;
      const aby = s.by - s.ay;
      const l2 = abx * abx + aby * aby;
      const t = clamp(((ball.x - s.ax) * abx + (ball.y - s.ay) * aby) / l2, 0, 1);
      const cx = s.ax + abx * t;
      const cy = s.ay + aby * t;
      const dx = ball.x - cx;
      const dy = ball.y - cy;
      const d2 = dx * dx + dy * dy;
      if (d2 >= r * r) continue;
      const dist = Math.sqrt(d2);
      let nx;
      let ny;
      if (dist < 0.0001) {
        nx = 0;
        ny = 1;
      } else {
        nx = dx / dist;
        ny = dy / dist;
      }
      ball.x = cx + nx * r;
      ball.y = cy + ny * r;
      const impact = reflectBall(nx, ny, WALL_REST, 0.985);
      if (impact > 280 && simTime > wallFxAt) {
        wallFxAt = simTime + 0.045;
        addParticles(cx, cy, 3, ['#b8f3ff', '#ffffff', '#ffe4a3'], {
          speedMin: 30, speedMax: 140, lifeMin: 0.18, lifeMax: 0.38,
          sizeMin: 1.2, sizeMax: 2.6, gravity: 120,
          angle: Math.atan2(ny, nx), spread: 1.6, types: ['dot'],
        });
      }
    }
  }

  function collideBumper(b, index) {
    const dx = ball.x - b.x;
    const dy = ball.y - b.y;
    const minD = b.r + ball.r;
    const d2 = dx * dx + dy * dy;
    if (d2 >= minD * minD) return;
    const dist = Math.sqrt(d2);
    let nx;
    let ny;
    if (dist < 0.0001) {
      nx = 0;
      ny = -1;
    } else {
      nx = dx / dist;
      ny = dy / dist;
    }
    ball.x = b.x + nx * (minD + 0.4);
    ball.y = b.y + ny * (minD + 0.4);

    reflectBall(nx, ny, 0.84, 0.99);
    const KICK = 615;
    ball.vx += nx * KICK;
    ball.vy += ny * KICK;
    const out = ball.vx * nx + ball.vy * ny;
    if (out < 530) {
      ball.vx += nx * (530 - out);
      ball.vy += ny * (530 - out);
    }

    if (b.cool <= 0) {
      b.cool = 0.1;
      b.flash = 1;
      const hx = b.x + nx * b.r;
      const hy = b.y + ny * b.r;
      Sfx.bumper(index);
      registerHit(b.points, b.x + nx * (b.r + 14), b.y + ny * (b.r + 8), b.light);
      addRing(b.x, b.y, b.r - 4, b.r + 54, b.light, 0.44, 5);
      addRing(b.x, b.y, b.r * 0.4, b.r + 24, C.white, 0.26, 2.5);
      addParticles(hx, hy, 8, [b.light, b.color, C.cream], {
        speedMin: 70, speedMax: 290, lifeMin: 0.25, lifeMax: 0.55,
        sizeMin: 1.8, sizeMax: 4, gravity: 260, types: ['dot', 'star'],
        angle: Math.atan2(ny, nx), spread: 2.2,
      });
      shakeScreen(3.2);
    }
  }

  function collideSlingshot(s) {
    const pts = s.pts;
    const ax = pts[0][0];
    const ay = pts[0][1];
    const bx = pts[1][0];
    const by = pts[1][1];

    // The glowing rubber band is the powered part of the slingshot.
    const cp = closestOnSegment(ball.x, ball.y, ax, ay, bx, by);
    const bandR = ball.r + 5;
    let dx = ball.x - cp.x;
    let dy = ball.y - cp.y;
    const d2 = dx * dx + dy * dy;
    if (d2 < bandR * bandR) {
      const dist = Math.sqrt(d2);
      const nx = dist < 0.0001 ? 0 : dx / dist;
      const ny = dist < 0.0001 ? -1 : dy / dist;
      ball.x = cp.x + nx * (bandR + 0.3);
      ball.y = cp.y + ny * (bandR + 0.3);
      reflectBall(nx, ny, 0.82, 0.985);
      ball.vx += nx * 400;
      ball.vy += ny * 400;
      const out = ball.vx * nx + ball.vy * ny;
      if (out < 440) {
        ball.vx += nx * (440 - out);
        ball.vy += ny * (440 - out);
      }
      if (s.cool <= 0) {
        s.cool = 0.12;
        s.flash = 1;
        registerHit(25, cp.x + nx * 18, cp.y + ny * 18 - 8, C.goldSoft);
        Sfx.sling();
        addRing(cp.x, cp.y, 6, 44, '#ffb86b', 0.32, 4);
        addParticles(cp.x, cp.y, 6, [C.goldSoft, C.coral, C.white], {
          speedMin: 60, speedMax: 230, lifeMin: 0.22, lifeMax: 0.48,
          sizeMin: 1.6, sizeMax: 3.6, gravity: 220, types: ['dot', 'star'],
          angle: Math.atan2(ny, nx), spread: 2.0,
        });
        shakeScreen(2.3);
      }
    }

    // The solid sides of each slingshot wedge just bounce the ball.
    for (let k = 1; k <= 2; k++) {
      const a = pts[k];
      const b = pts[(k + 1) % 3];
      const c = closestOnSegment(ball.x, ball.y, a[0], a[1], b[0], b[1]);
      const rad = ball.r + 3;
      let ex = ball.x - c.x;
      let ey = ball.y - c.y;
      const e2 = ex * ex + ey * ey;
      if (e2 >= rad * rad) continue;
      const dist = Math.sqrt(e2);
      const nx = dist < 0.0001 ? 0 : ex / dist;
      const ny = dist < 0.0001 ? -1 : ey / dist;
      ball.x = c.x + nx * (rad + 0.2);
      ball.y = c.y + ny * (rad + 0.2);
      reflectBall(nx, ny, 0.58, 0.98);
    }
  }

  function collideFlipper(fl) {
    const tip = flipperTip(fl);
    const cp = closestOnSegment(ball.x, ball.y, fl.px, fl.py, tip.x, tip.y);
    const minD = ball.r + fl.rad;
    const dx = ball.x - cp.x;
    const dy = ball.y - cp.y;
    const d2 = dx * dx + dy * dy;
    if (d2 >= minD * minD) return;
    const dist = Math.sqrt(d2);
    let nx;
    let ny;
    if (dist < 0.0001) {
      nx = 0;
      ny = -1;
    } else {
      nx = dx / dist;
      ny = dy / dist;
    }
    ball.x = cp.x + nx * (minD + 0.2);
    ball.y = cp.y + ny * (minD + 0.2);

    // Velocity of the flipper surface at the contact point (omega x r).
    const rx = cp.x - fl.px;
    const ry = cp.y - fl.py;
    const vfx = -fl.omega * ry;
    const vfy = fl.omega * rx;
    const rvx = ball.vx - vfx;
    const rvy = ball.vy - vfy;
    const vn = rvx * nx + rvy * ny;
    if (vn < 0) {
      const moving = Math.abs(fl.omega) > 2;
      const e = moving ? 0.5 : FLIP_REST;
      const j = -(1 + e) * vn;
      ball.vx += j * nx;
      ball.vy += j * ny;
      // A touch of grip so the ball follows the flipper's sweep direction.
      const tx = -ny;
      const ty = nx;
      const vt = (ball.vx - vfx) * tx + (ball.vy - vfy) * ty;
      const grip = 0.07;
      ball.vx -= vt * grip * tx;
      ball.vy -= vt * grip * ty;

      if (-vn > 260) {
        fl.flash = 1;
        addParticles(cp.x, cp.y, 5, [C.cream, C.cyan, C.white, C.gold], {
          speedMin: 40, speedMax: 220, lifeMin: 0.2, lifeMax: 0.45,
          sizeMin: 1.4, sizeMax: 3.2, gravity: 180, types: ['dot'],
          angle: Math.atan2(ny, nx), spread: 2.0,
        });
      }
    }
  }

  function updateFlipper(fl, dt) {
    const set = fl.side === 'left' ? input.left : input.right;
    const wantActive = set.size > 0 || simTime < fl.holdUntil;
    const target = wantActive ? fl.activeAngle : fl.restAngle;
    const diff = target - fl.angle;
    const maxStep = (wantActive ? fl.speedUp : fl.speedDown) * dt;
    const step = clamp(diff, -maxStep, maxStep);
    fl.angle += step;
    fl.omega = step / dt;
  }

  function physicsStep(dt) {
    // Gravity + semi-implicit Euler integration.
    ball.vy += GRAVITY * dt;
    const air = 1 - 0.035 * dt;
    ball.vx *= air;
    ball.vy *= air;
    ball.x += ball.vx * dt;
    ball.y += ball.vy * dt;

    collideBoundary();
    for (let i = 0; i < bumpers.length; i++) collideBumper(bumpers[i], i);
    for (const s of slings) collideSlingshot(s);
    collideFlipper(flipperLeft);
    collideFlipper(flipperRight);
    checkPearlPickups();

    const speed = Math.hypot(ball.vx, ball.vy);
    if (speed > MAX_SPEED) {
      const k = MAX_SPEED / speed;
      ball.vx *= k;
      ball.vy *= k;
    }

    // Rolling-inspired visual spin (capped so the figure stays readable).
    const targetSpin = clamp((ball.vx / ball.r) * 0.42, -6.5, 6.5);
    ball.spin += (targetSpin - ball.spin) * Math.min(1, dt * 3.2);
    ball.angle += ball.spin * dt;

    trailTimer -= dt;
    if (speed > 220 && trailTimer <= 0) {
      trailTimer = 0.026;
      addTrail(ball.x, ball.y);
    } else if (speed <= 220 && trailTimer < 0) {
      trailTimer = 0;
    }

    if (ball.y > VIEW_H + 50 || ball.x < -70 || ball.x > VIEW_W + 70) onDrain();
  }

  function step(dt) {
    simTime += dt;
    updateEffects(dt);
    updateFlipper(flipperLeft, dt);
    updateFlipper(flipperRight, dt);

    if (state !== 'menu' && state !== 'paused' && pearlResetTimer > 0) {
      pearlResetTimer -= dt;
      if (pearlResetTimer <= 0) resetPearls();
    }

    if (state === 'playing') {
      stateTime += dt;
      if (comboCount > 0) {
        comboWindow -= dt;
        if (comboWindow <= 0) {
          comboCount = 0;
          comboWindow = 0;
          updateComboUI();
        }
      }
      if (saveTimer > 0) {
        saveTimer = Math.max(0, saveTimer - dt);
        if (saveTimer === 0) onSaveExpired();
      }
      if (ball.active) physicsStep(dt);
    } else if (state === 'drained') {
      stateTime += dt;
      if (stateTime >= drainDelay) launchAfterDrain();
    } else if (state === 'gameover') {
      stateTime += dt;
      if (!resultShown && stateTime >= 0.7) showResult();
    } else if (state === 'menu') {
      stateTime += dt;
    }
  }

  // ---------------------------------------------------------------------------
  // Static playfield background (cached once, rebuilt when display fonts arrive)
  // ---------------------------------------------------------------------------
  function buildBackground() {
    const c = document.createElement('canvas');
    c.width = VIEW_W;
    c.height = VIEW_H;
    const g = c.getContext('2d');

    let grd = g.createLinearGradient(0, 0, 0, VIEW_H);
    grd.addColorStop(0, '#1b307e');
    grd.addColorStop(0.34, '#101f5c');
    grd.addColorStop(0.7, '#091339');
    grd.addColorStop(1, '#070e2e');
    g.fillStyle = grd;
    g.fillRect(0, 0, VIEW_W, VIEW_H);

    // Twin light beams sweeping down the cabinet.
    g.save();
    g.clip(boundary.clip);
    g.fillStyle = 'rgba(130, 215, 255, 0.055)';
    g.beginPath();
    g.moveTo(208, 28); g.lineTo(286, 28); g.lineTo(106, 960); g.lineTo(-34, 960); g.closePath(); g.fill();
    g.beginPath();
    g.moveTo(512, 28); g.lineTo(434, 28); g.lineTo(614, 960); g.lineTo(754, 960); g.closePath(); g.fill();

    // Warm/cool pockets of light.
    grd = g.createRadialGradient(360, 190, 18, 360, 190, 430);
    grd.addColorStop(0, 'rgba(78, 205, 255, 0.34)');
    grd.addColorStop(0.42, 'rgba(89, 91, 227, 0.14)');
    grd.addColorStop(1, 'rgba(89, 91, 227, 0)');
    g.fillStyle = grd;
    g.fillRect(0, 0, VIEW_W, 760);

    grd = g.createRadialGradient(360, 1010, 30, 360, 1010, 400);
    grd.addColorStop(0, 'rgba(255, 107, 122, 0.3)');
    grd.addColorStop(0.55, 'rgba(255, 160, 90, 0.08)');
    grd.addColorStop(1, 'rgba(255, 160, 90, 0)');
    g.fillStyle = grd;
    g.fillRect(0, 520, VIEW_W, 440);

    // Concentric pool ripples around the bumper nest.
    g.strokeStyle = 'rgba(127, 204, 255, 0.075)';
    g.lineWidth = 2;
    for (const r of [150, 200, 250, 300, 350, 400, 450]) {
      g.beginPath();
      g.arc(360, 236, r, 0, TAU);
      g.stroke();
    }

    // Perspective pool-tile floor in the lower half.
    g.strokeStyle = 'rgba(132, 182, 255, 0.085)';
    g.lineWidth = 1.2;
    const rows = [470, 520, 580, 650, 730, 820, 920];
    for (const y of rows) {
      g.beginPath();
      g.moveTo(20, y);
      g.lineTo(VIEW_W - 20, y);
      g.stroke();
    }
    for (let xb = -260; xb <= 980; xb += 68) {
      g.beginPath();
      g.moveTo(360 + (xb - 360) * 0.5, 470);
      g.lineTo(xb, 960);
      g.stroke();
    }

    // A few tiny glints in the water.
    let seed = 2026;
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let i = 0; i < 70; i++) {
      const x = rnd() * VIEW_W;
      const y = rnd() * VIEW_H;
      const r = rnd() * 2 + 0.6;
      g.fillStyle = `rgba(190, 226, 255, ${0.06 + rnd() * 0.22})`;
      g.beginPath();
      g.arc(x, y, r, 0, TAU);
      g.fill();
    }

    // Faint marquee lettering high in the dome, behind the live HUD.
    g.font = `400 30px ${FONT_DISPLAY}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = 'rgba(143, 207, 255, 0.07)';
    g.fillText('PEARL BAY', 360, 122);

    // Decorative lane chevrons near the flippers.
    g.strokeStyle = 'rgba(255, 199, 90, 0.11)';
    g.lineWidth = 6;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    for (let i = 0; i < 3; i++) {
      const y = 660 + i * 22;
      g.beginPath();
      g.moveTo(300, y + 12); g.lineTo(360, y); g.lineTo(420, y + 12);
      g.stroke();
    }
    g.restore();
    return c;
  }

  // ---------------------------------------------------------------------------
  // World rendering
  // ---------------------------------------------------------------------------
  function drawAmbientBubbles() {
    ctx.save();
    ctx.clip(boundary.clip);
    for (const b of bubbles) {
      const x = b.x + Math.sin(elapsed * 0.75 + b.phase) * b.wobble;
      ctx.beginPath();
      ctx.arc(x, b.y, b.r, 0, TAU);
      ctx.fillStyle = `rgba(120, 210, 255, ${b.alpha * 0.3})`;
      ctx.fill();
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = `rgba(173, 231, 255, ${b.alpha})`;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x - b.r * 0.3, b.y - b.r * 0.32, Math.max(0.7, b.r * 0.24), 0, TAU);
      ctx.fillStyle = `rgba(255, 255, 255, ${b.alpha * 1.15})`;
      ctx.fill();
    }
    ctx.restore();
  }

  function drawBoundary() {
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(3, 7, 27, 0.55)';
    ctx.lineWidth = 18;
    ctx.stroke(boundary.path);

    const grad = ctx.createLinearGradient(0, 28, 0, 924);
    grad.addColorStop(0, '#8cecff');
    grad.addColorStop(0.46, '#4bdcf2');
    grad.addColorStop(0.78, '#ffd36f');
    grad.addColorStop(1, '#ff6b7a');
    ctx.shadowColor = 'rgba(70, 200, 245, 0.8)';
    ctx.shadowBlur = 22;
    ctx.strokeStyle = grad;
    ctx.lineWidth = 8;
    ctx.stroke(boundary.path);

    ctx.shadowBlur = 0;
    ctx.strokeStyle = 'rgba(255, 244, 220, 0.94)';
    ctx.lineWidth = 3.2;
    ctx.stroke(boundary.path);

    for (const p of boundary.pts.slice(-1).concat(boundary.pts.slice(0, 1))) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, 7, 0, TAU);
      ctx.fillStyle = '#0a143d';
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = C.gold;
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawDrainCue() {
    const activeSave = (state === 'playing' || state === 'paused') && saveTimer > 0;
    const grad = ctx.createLinearGradient(232, 934, 488, 934);
    const color = activeSave ? C.cyan : C.coral;
    grad.addColorStop(0, rgba(color, 0));
    grad.addColorStop(0.5, rgba(color, activeSave ? 0.95 : 0.45));
    grad.addColorStop(1, rgba(color, 0));
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineWidth = activeSave ? 5 : 3;
    ctx.strokeStyle = grad;
    ctx.shadowColor = color;
    ctx.shadowBlur = activeSave ? 20 : 8;
    ctx.beginPath();
    ctx.moveTo(232, 934);
    ctx.lineTo(488, 934);
    ctx.stroke();
    ctx.restore();
  }

  function drawPearls() {
    for (let i = 0; i < pearlDefs.length; i++) {
      const d = pearlDefs[i];
      const collected = pearls[i].collected;
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * 3.2 + i * 1.07);
      if (collected) {
        ctx.save();
        ctx.translate(d.x, d.y);
        ctx.rotate(Math.sin(elapsed * 0.8 + i) * 0.12);
        starPath(ctx, 0, 0, 12.5, 5.6);
        ctx.fillStyle = 'rgba(154, 190, 255, 0.06)';
        ctx.fill();
        ctx.setLineDash([3, 5]);
        ctx.lineWidth = 2;
        ctx.strokeStyle = 'rgba(165, 199, 255, 0.32)';
        ctx.stroke();
        ctx.restore();
        continue;
      }

      const haloR = 47 + pulse * 7;
      let grad = ctx.createRadialGradient(d.x, d.y, 4, d.x, d.y, haloR);
      grad.addColorStop(0, 'rgba(255, 224, 140, 0.36)');
      grad.addColorStop(0.45, 'rgba(255, 199, 90, 0.14)');
      grad.addColorStop(1, 'rgba(255, 199, 90, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(d.x, d.y, haloR, 0, TAU);
      ctx.fill();

      ctx.save();
      ctx.translate(d.x, d.y);
      ctx.rotate(elapsed * 0.35 + i * 0.8);
      ctx.setLineDash([4, 6]);
      ctx.lineWidth = 1.8;
      ctx.strokeStyle = `rgba(255, 216, 140, ${0.28 + pulse * 0.28})`;
      ctx.beginPath();
      ctx.arc(0, 0, 30 + pulse * 3.5, 0, TAU);
      ctx.stroke();
      ctx.restore();

      ctx.save();
      ctx.translate(d.x, d.y);
      ctx.rotate(Math.sin(elapsed * 1.5 + i * 1.3) * 0.16);
      starPath(ctx, 0, 0, 21, 9.6);
      grad = ctx.createLinearGradient(-12, -18, 12, 18);
      grad.addColorStop(0, '#fff3c7');
      grad.addColorStop(0.48, '#ffc75a');
      grad.addColorStop(1, '#ff8a4c');
      ctx.fillStyle = grad;
      ctx.shadowColor = 'rgba(255, 180, 63, 0.9)';
      ctx.shadowBlur = 18;
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.lineJoin = 'round';
      ctx.lineWidth = 2.4;
      ctx.strokeStyle = '#fff1c4';
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(-5.5, -6.5, 2.8, 0, TAU);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
      ctx.fill();
      ctx.restore();

      // Tiny sparkle accents around each uncollected pearl.
      const tw = 0.5 + 0.5 * Math.sin(elapsed * 4 + i * 2.4);
      ctx.save();
      ctx.globalAlpha = 0.35 + tw * 0.55;
      ctx.fillStyle = '#fff4dc';
      for (const [ox, oy, s] of [[-27, -22, 2.2], [26, -16, 1.6], [20, 25, 2]]) {
        ctx.beginPath();
        ctx.arc(d.x + ox, d.y + oy, s, 0, TAU);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  function drawBumpers() {
    for (const b of bumpers) {
      const f = b.flash;
      const r = b.r * (1 + f * 0.075);
      ctx.save();
      ctx.translate(b.x, b.y);

      if (f > 0.01) {
        const g0 = ctx.createRadialGradient(0, 0, r * 0.5, 0, 0, r * 1.95);
        g0.addColorStop(0, rgba(b.light, 0.45 * f));
        g0.addColorStop(0.55, rgba(b.color, 0.2 * f));
        g0.addColorStop(1, rgba(b.color, 0));
        ctx.fillStyle = g0;
        ctx.beginPath();
        ctx.arc(0, 0, r * 1.95, 0, TAU);
        ctx.fill();
      }

      // Drop shadow.
      ctx.fillStyle = 'rgba(2, 6, 24, 0.48)';
      ctx.beginPath();
      ctx.arc(0, 9, r + 1, 0, TAU);
      ctx.fill();

      // Glossy body.
      let grad = ctx.createRadialGradient(-r * 0.36, -r * 0.42, r * 0.05, 0, 0, r);
      grad.addColorStop(0, b.light);
      grad.addColorStop(0.46, b.color);
      grad.addColorStop(1, b.dark);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, TAU);
      ctx.fill();

      ctx.lineWidth = 5;
      ctx.strokeStyle = 'rgba(5, 10, 38, 0.65)';
      ctx.beginPath();
      ctx.arc(0, 0, r - 1.5, 0, TAU);
      ctx.stroke();

      ctx.lineWidth = 3.5;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.86, Math.PI * 1.06, Math.PI * 1.7);
      ctx.stroke();

      // Skirt "bulbs".
      for (let k = 0; k < 10; k++) {
        const a = (k / 10) * TAU - Math.PI / 2;
        const px = Math.cos(a) * r * 0.715;
        const py = Math.sin(a) * r * 0.715;
        ctx.beginPath();
        ctx.arc(px, py, 2.5, 0, TAU);
        ctx.fillStyle = f > 0.05 ? 'rgba(255,255,255,0.9)' : rgba(b.light, 0.58);
        ctx.fill();
      }

      // Center cap with the point value.
      const capR = r * 0.49;
      grad = ctx.createRadialGradient(-capR * 0.3, -capR * 0.35, 1, 0, 0, capR);
      grad.addColorStop(0, 'rgba(26, 44, 108, 0.94)');
      grad.addColorStop(1, 'rgba(5, 10, 36, 0.97)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(0, 0, capR, 0, TAU);
      ctx.fill();
      ctx.lineWidth = 2.4;
      ctx.strokeStyle = rgba(b.light, 0.9);
      ctx.stroke();

      ctx.font = `400 ${Math.round(r * 0.335)}px ${FONT_DISPLAY}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = b.light;
      ctx.fillText('100', 0, 1);

      if (f > 0.01) {
        ctx.fillStyle = `rgba(255, 255, 255, ${f * 0.3})`;
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, TAU);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  function drawSlingshots() {
    for (const s of slings) {
      const [A, B, P] = s.pts;
      const f = s.flash;
      ctx.save();

      // Wedge body.
      ctx.beginPath();
      ctx.moveTo(A[0], A[1]);
      ctx.lineTo(B[0], B[1]);
      ctx.lineTo(P[0], P[1]);
      ctx.closePath();
      const grad = ctx.createLinearGradient(A[0], A[1], P[0], P[1]);
      grad.addColorStop(0, 'rgba(255, 107, 122, 0.62)');
      grad.addColorStop(1, 'rgba(255, 160, 90, 0.34)');
      ctx.fillStyle = grad;
      ctx.fill();
      ctx.lineJoin = 'round';
      ctx.lineWidth = 3.5;
      ctx.strokeStyle = 'rgba(255, 232, 192, 0.7)';
      ctx.stroke();

      // Decorative inner chevron.
      const mx = lerp(A[0], B[0], 0.55) * 0.55 + P[0] * 0.45;
      const my = lerp(A[1], B[1], 0.55) * 0.55 + P[1] * 0.45;
      ctx.strokeStyle = 'rgba(255, 240, 205, 0.28)';
      ctx.lineWidth = 3;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(mx - 8, my - 7);
      ctx.lineTo(mx + 5, my + 1);
      ctx.lineTo(mx - 8, my + 10);
      ctx.stroke();

      if (f > 0.01) {
        ctx.fillStyle = `rgba(255, 255, 255, ${f * 0.3})`;
        ctx.beginPath();
        ctx.moveTo(A[0], A[1]);
        ctx.lineTo(B[0], B[1]);
        ctx.lineTo(P[0], P[1]);
        ctx.closePath();
        ctx.fill();
      }

      // Powered rubber band (A -> B).
      ctx.lineCap = 'round';
      ctx.strokeStyle = 'rgba(36, 14, 54, 0.75)';
      ctx.lineWidth = 15;
      ctx.beginPath();
      ctx.moveTo(A[0], A[1]);
      ctx.lineTo(B[0], B[1]);
      ctx.stroke();

      const bg = ctx.createLinearGradient(A[0], A[1], B[0], B[1]);
      bg.addColorStop(0, '#ffe3a2');
      bg.addColorStop(0.5, '#ffb35c');
      bg.addColorStop(1, '#ff6b7a');
      ctx.strokeStyle = bg;
      ctx.lineWidth = 9;
      ctx.beginPath();
      ctx.moveTo(A[0], A[1]);
      ctx.lineTo(B[0], B[1]);
      ctx.stroke();

      if (f > 0.01) {
        ctx.strokeStyle = `rgba(255, 255, 255, ${f * 0.7})`;
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(A[0], A[1]);
        ctx.lineTo(B[0], B[1]);
        ctx.stroke();
      }

      // Corner posts.
      for (const Q of [A, B, P]) {
        ctx.beginPath();
        ctx.arc(Q[0], Q[1], 7.5, 0, TAU);
        ctx.fillStyle = '#0a1646';
        ctx.fill();
        ctx.lineWidth = 2.4;
        ctx.strokeStyle = C.gold;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(Q[0], Q[1], 2.6, 0, TAU);
        ctx.fillStyle = C.goldSoft;
        ctx.fill();
      }
      ctx.restore();
    }
  }

  function drawFlipper(fl) {
    const tip = flipperTip(fl);
    const set = fl.side === 'left' ? input.left : input.right;
    const held = state !== 'paused' && (set.size > 0 || simTime < fl.holdUntil);
    ctx.save();
    ctx.lineCap = 'round';

    // Shadow under the arm.
    ctx.strokeStyle = 'rgba(2, 6, 24, 0.5)';
    ctx.lineWidth = fl.rad * 2 + 7;
    ctx.beginPath();
    ctx.moveTo(fl.px + 3, fl.py + 8);
    ctx.lineTo(tip.x + 3, tip.y + 8);
    ctx.stroke();

    // Dark outline.
    ctx.strokeStyle = '#08123d';
    ctx.lineWidth = fl.rad * 2 + 8;
    ctx.beginPath();
    ctx.moveTo(fl.px, fl.py);
    ctx.lineTo(tip.x, tip.y);
    ctx.stroke();

    // Cream-gold arm.
    const grad = ctx.createLinearGradient(fl.px, fl.py, tip.x, tip.y);
    grad.addColorStop(0, '#fff6e2');
    grad.addColorStop(0.5, '#ffd16f');
    grad.addColorStop(1, '#ff9453');
    ctx.strokeStyle = grad;
    ctx.lineWidth = fl.rad * 2;
    ctx.beginPath();
    ctx.moveTo(fl.px, fl.py);
    ctx.lineTo(tip.x, tip.y);
    ctx.stroke();

    // Top highlight.
    const nx = -(tip.y - fl.py) / fl.len;
    const ny = (tip.x - fl.px) / fl.len;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(lerp(fl.px, tip.x, 0.2) + nx * 4, lerp(fl.py, tip.y, 0.2) + ny * 4);
    ctx.lineTo(lerp(fl.px, tip.x, 0.78) + nx * 4, lerp(fl.py, tip.y, 0.78) + ny * 4);
    ctx.stroke();

    // Tip light.
    ctx.beginPath();
    ctx.arc(tip.x, tip.y, 5.2, 0, TAU);
    ctx.fillStyle = 'rgba(255, 250, 232, 0.92)';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = rgba(fl.accent, 0.85);
    ctx.stroke();

    // Pivot cap.
    if (held) {
      ctx.shadowColor = fl.accent;
      ctx.shadowBlur = 16;
    }
    ctx.beginPath();
    ctx.arc(fl.px, fl.py, 17, 0, TAU);
    ctx.fillStyle = '#091545';
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.lineWidth = 3;
    ctx.strokeStyle = held ? '#ffffff' : C.gold;
    ctx.stroke();

    const pg = ctx.createRadialGradient(fl.px - 3.5, fl.py - 3.5, 1, fl.px, fl.py, 10);
    pg.addColorStop(0, '#fff9ea');
    pg.addColorStop(1, fl.accent);
    ctx.beginPath();
    ctx.arc(fl.px, fl.py, 9.5, 0, TAU);
    ctx.fillStyle = pg;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(fl.px, fl.py, 3.2, 0, TAU);
    ctx.fillStyle = '#091545';
    ctx.fill();
    ctx.restore();
  }

  function drawFlippers() {
    drawFlipper(flipperLeft);
    drawFlipper(flipperRight);
    ui.flipLeft.classList.toggle('is-down', state !== 'paused' && (input.left.size > 0 || simTime < flipperLeft.holdUntil));
    ui.flipRight.classList.toggle('is-down', state !== 'paused' && (input.right.size > 0 || simTime < flipperRight.holdUntil));
  }

  function drawTrail() {
    for (const t of trail) {
      const k = clamp(t.life / t.maxLife, 0, 1);
      ctx.beginPath();
      ctx.arc(t.x, t.y, t.r * (0.45 + 0.55 * k), 0, TAU);
      ctx.fillStyle = `rgba(75, 220, 242, ${k * 0.09})`;
      ctx.fill();
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = `rgba(145, 236, 255, ${k * 0.5})`;
      ctx.stroke();
    }
  }

  function drawBall() {
    if (!ball.active) return;

    // Soft contact shadow, offset down-right to give the table depth.
    ctx.save();
    ctx.translate(ball.x + 9, ball.y + 15);
    ctx.scale(1, 0.55);
    let grad = ctx.createRadialGradient(0, 0, 2, 0, 0, 46);
    grad.addColorStop(0, 'rgba(0, 0, 0, 0.58)');
    grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(0, 0, 46, 0, TAU);
    ctx.fill();
    ctx.restore();

    // Aura.
    grad = ctx.createRadialGradient(ball.x, ball.y, 18, ball.x, ball.y, 76);
    grad.addColorStop(0, 'rgba(86, 224, 248, 0.34)');
    grad.addColorStop(0.55, 'rgba(86, 160, 248, 0.13)');
    grad.addColorStop(1, 'rgba(86, 160, 248, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(ball.x, ball.y, 76, 0, TAU);
    ctx.fill();

    ctx.save();
    ctx.translate(ball.x, ball.y);

    // Glass bubble behind the figure.
    const bubbleR = 35;
    grad = ctx.createRadialGradient(-10, -12, 4, 0, 0, bubbleR);
    grad.addColorStop(0, 'rgba(255, 255, 255, 0.24)');
    grad.addColorStop(0.55, 'rgba(83, 205, 245, 0.12)');
    grad.addColorStop(1, 'rgba(34, 92, 177, 0.24)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(0, 0, bubbleR, 0, TAU);
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = 'rgba(134, 235, 255, 0.88)';
    ctx.stroke();

    if (state === 'playing' && saveTimer > 0) {
      ctx.save();
      ctx.rotate(elapsed * 0.9);
      ctx.setLineDash([7, 8]);
      ctx.lineWidth = 2.2;
      ctx.strokeStyle = 'rgba(255, 214, 130, 0.8)';
      ctx.beginPath();
      ctx.arc(0, 0, 41, 0, TAU);
      ctx.stroke();
      ctx.restore();
    }

    // The figure spins like a ball rolling on felt.
    ctx.save();
    ctx.rotate(ball.angle);
    if (spriteReady) {
      const h = SPRITE_H;
      const w = h * (sprite.naturalWidth / sprite.naturalHeight);
      ctx.shadowColor = 'rgba(1, 4, 18, 0.6)';
      ctx.shadowBlur = 10;
      ctx.shadowOffsetX = 2;
      ctx.shadowOffsetY = 4;
      ctx.drawImage(sprite, -w / 2, -h / 2, w, h);
    } else {
      ctx.fillStyle = C.cyan;
      ctx.beginPath();
      ctx.arc(0, 0, 24, 0, TAU);
      ctx.fill();
    }
    ctx.restore();

    // Front bubble glint.
    ctx.lineCap = 'round';
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.58)';
    ctx.beginPath();
    ctx.arc(0, 0, 30, -2.35, -1.16);
    ctx.stroke();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.8)';
    ctx.beginPath();
    ctx.arc(-19, -21, 2.5, 0, TAU);
    ctx.fill();

    ctx.restore();
  }

  function drawRings() {
    for (const r of rings) {
      const t = 1 - r.life / r.maxLife;
      const rad = r.startR + (r.maxR - r.startR) * easeOutCubic(t);
      ctx.save();
      ctx.globalAlpha = Math.max(0, 1 - t) * 0.85;
      ctx.strokeStyle = r.color;
      ctx.lineWidth = Math.max(1, r.lineWidth * (1 - 0.55 * t));
      ctx.shadowColor = r.color;
      ctx.shadowBlur = 14;
      ctx.beginPath();
      ctx.arc(r.x, r.y, rad, 0, TAU);
      ctx.stroke();
      ctx.restore();
    }
  }

  function drawParticles() {
    for (const p of particles) {
      const a = clamp(p.life / p.maxLife, 0, 1);
      ctx.save();
      ctx.globalAlpha = Math.min(1, a * 1.8);
      ctx.translate(p.x, p.y);
      if (p.type === 'star') {
        ctx.rotate(p.rot);
        ctx.fillStyle = p.color;
        starPath(ctx, 0, 0, p.size * 1.7, p.size * 0.72);
        ctx.fill();
      } else if (p.type === 'confetti') {
        ctx.rotate(p.rot);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.size, -p.size * 0.45, p.size * 2, p.size);
      } else {
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(0, 0, p.size * (0.45 + 0.55 * a), 0, TAU);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  function drawFloats() {
    for (const f of floats) {
      const a = clamp((f.life / f.maxLife) * 2.5, 0, 1);
      const isSmall = f.size <= 12;
      ctx.save();
      ctx.globalAlpha = a;
      ctx.font = isSmall
        ? `800 ${f.size}px ${FONT_BODY}`
        : `400 ${f.size}px ${FONT_DISPLAY}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      ctx.lineWidth = isSmall ? 3.5 : 5;
      ctx.strokeStyle = 'rgba(5, 10, 34, 0.9)';
      ctx.strokeText(f.text, f.x, f.y);
      ctx.fillStyle = f.color;
      ctx.fillText(f.text, f.x, f.y);
      ctx.restore();
    }
  }

  function drawToast() {
    if (!toast) return;
    const age = toast.maxLife - toast.life;
    const alpha = Math.min(clamp(age / 0.16, 0, 1), clamp(toast.life / 0.3, 0, 1));
    const pop = 1 + 0.12 * Math.max(0, 1 - age * 9);
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(360, toast.y);
    ctx.scale(pop, pop);

    ctx.font = `400 30px ${FONT_DISPLAY}`;
    const tw = ctx.measureText(toast.title).width;
    ctx.font = `700 14px ${FONT_BODY}`;
    const sw = toast.sub ? ctx.measureText(toast.sub).width : 0;
    const w = Math.max(tw, sw, 178) + 66;
    const h = toast.sub ? 90 : 58;

    ctx.shadowColor = toast.color;
    ctx.shadowBlur = 30;
    roundRectPath(ctx, -w / 2, -h / 2, w, h, 23);
    ctx.fillStyle = 'rgba(6, 12, 40, 0.91)';
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.lineWidth = 2;
    ctx.strokeStyle = rgba(toast.color, 0.62);
    roundRectPath(ctx, -w / 2, -h / 2, w, h, 23);
    ctx.stroke();

    // Side stars flanking the title.
    ctx.fillStyle = toast.color;
    const starY = toast.sub ? -14 : 0;
    starPath(ctx, -tw / 2 - 24, starY, 7, 3.1);
    ctx.fill();
    starPath(ctx, tw / 2 + 24, starY, 7, 3.1);
    ctx.fill();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `400 30px ${FONT_DISPLAY}`;
    ctx.fillStyle = toast.color;
    ctx.fillText(toast.title, 0, toast.sub ? -14 : 1);
    if (toast.sub) {
      ctx.font = `700 14px ${FONT_BODY}`;
      ctx.fillStyle = '#f2f5ff';
      ctx.fillText(toast.sub, 0, 22);
    }
    ctx.restore();
  }

  function drawTopHud() {
    ctx.save();

    // Level pill (left).
    roundRectPath(ctx, 58, 50, 94, 28, 14);
    ctx.fillStyle = 'rgba(5, 11, 36, 0.62)';
    ctx.fill();
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = 'rgba(160, 195, 255, 0.28)';
    ctx.stroke();
    ctx.font = `400 12px ${FONT_DISPLAY}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = C.cream;
    ctx.fillText('LV ' + level, 105, 65);

    // Lives pill (right) with tiny portraits.
    roundRectPath(ctx, 568, 50, 94, 28, 14);
    ctx.fillStyle = 'rgba(5, 11, 36, 0.62)';
    ctx.fill();
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = 'rgba(160, 195, 255, 0.28)';
    ctx.stroke();
    for (let i = 0; i < 3; i++) {
      const cx = 588 + i * 22;
      const cy = 65;
      const alive = i < lives;
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, 10.4, 0, TAU);
      ctx.closePath();
      ctx.clip();
      if (faceReady) {
        ctx.globalAlpha = alive ? 1 : 0.22;
        ctx.drawImage(face, cx - 11, cy - 11, 22, 22);
      } else {
        ctx.fillStyle = alive ? C.cyan : 'rgba(140, 170, 230, 0.25)';
        ctx.fillRect(cx - 11, cy - 11, 22, 22);
      }
      ctx.restore();
      if (alive) {
        ctx.beginPath();
        ctx.arc(cx, cy, 11.9, 0, TAU);
        ctx.lineWidth = 1.4;
        ctx.strokeStyle = C.gold;
        ctx.stroke();
      }
    }

    // Pearl counter stars (center).
    for (let i = 0; i < 5; i++) {
      const cx = 360 + (i - 2) * 27;
      const cy = 65;
      if (pearls[i].collected) {
        ctx.save();
        ctx.shadowColor = C.gold;
        ctx.shadowBlur = 10;
        starPath(ctx, cx, cy, 10, 4.5);
        ctx.fillStyle = C.gold;
        ctx.fill();
        ctx.restore();
        ctx.lineWidth = 1.2;
        ctx.strokeStyle = '#fff3ca';
        ctx.stroke();
      } else {
        starPath(ctx, cx, cy, 8.5, 3.9);
        ctx.fillStyle = 'rgba(140, 175, 255, 0.1)';
        ctx.fill();
        ctx.lineWidth = 1.3;
        ctx.strokeStyle = 'rgba(166, 200, 255, 0.48)';
        ctx.stroke();
      }
    }

    // Ball-save countdown just under the top row.
    if ((state === 'playing' || state === 'paused') && saveTimer > 0) {
      const label = 'SAVE ' + saveTimer.toFixed(1) + 's';
      ctx.font = `700 11px ${FONT_BODY}`;
      const w = Math.max(112, ctx.measureText(label).width + 30);
      roundRectPath(ctx, 360 - w / 2, 87, w, 22, 11);
      ctx.fillStyle = 'rgba(5, 11, 36, 0.74)';
      ctx.fill();
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = 'rgba(75, 220, 242, 0.55)';
      ctx.stroke();
      ctx.fillStyle = '#aef4ff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, 360, 98.5);
    }
    ctx.restore();
  }

  function drawNextDrop() {
    const remaining = Math.max(0, drainDelay - stateTime);
    const label = pendingSaved ? 'FREE DROP INCOMING' : `NEXT DROP IN ${remaining.toFixed(1)}s`;
    ctx.save();
    ctx.font = `700 13px ${FONT_BODY}`;
    const w = ctx.measureText(label).width + 46;
    roundRectPath(ctx, 360 - w / 2, 700, w, 34, 17);
    ctx.fillStyle = 'rgba(5, 11, 36, 0.74)';
    ctx.fill();
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = pendingSaved ? 'rgba(75, 220, 242, 0.55)' : 'rgba(160, 195, 255, 0.32)';
    ctx.stroke();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = pendingSaved ? C.cyan : C.cream;
    ctx.fillText(label, 360, 717.5);
    ctx.restore();
  }

  // ---------------------------------------------------------------------------
  // Render + main loop
  // ---------------------------------------------------------------------------
  function render() {
    ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    ctx.clearRect(0, 0, VIEW_W, VIEW_H);
    ctx.save();
    if (shake > 0.05) {
      ctx.translate((Math.random() * 2 - 1) * shake, (Math.random() * 2 - 1) * shake);
    }
    if (bgCanvas) ctx.drawImage(bgCanvas, 0, 0);
    drawAmbientBubbles();
    drawBoundary();
    drawDrainCue();
    drawPearls();
    drawBumpers();
    drawSlingshots();
    drawFlippers();
    drawTrail();
    drawBall();
    drawRings();
    drawParticles();
    drawFloats();
    drawToast();
    ctx.restore();

    drawTopHud();
    if (state === 'drained') drawNextDrop();
  }

  function resizeCanvas() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(VIEW_W * dpr);
    const h = Math.round(VIEW_H * dpr);
    if (pixelRatio === dpr && canvas.width === w && canvas.height === h) return;
    pixelRatio = dpr;
    canvas.width = w;
    canvas.height = h;
  }

  let lastTime = 0;
  let accumulator = 0;
  let needsRender = true;

  function frame(now) {
    if (!lastTime) lastTime = now;
    const raw = (now - lastTime) / 1000;
    lastTime = now;

    // While an overlay covers the table and nothing is moving, skip the canvas
    // entirely. This keeps the menu / pause / result screens buttery on software
    // renderers and keeps the Play button perfectly still for automation.
    const idle = state === 'menu' || state === 'paused' || (state === 'gameover' && resultShown && stateTime >= 1.0);
    if (idle) {
      if (needsRender) {
        needsRender = false;
        render();
      }
      accumulator = 0;
      requestAnimationFrame(frame);
      return;
    }

    const dt = clamp(raw, 0, 0.3);
    elapsed += dt;
    accumulator += dt;
    let steps = 0;
    while (accumulator >= FIXED && steps < 72) {
      step(FIXED);
      accumulator -= FIXED;
      steps++;
    }
    if (steps >= 72) accumulator = 0;

    render();
    syncComboBar();
    syncSaveUI(false);
    requestAnimationFrame(frame);
  }

  // ---------------------------------------------------------------------------
  // Boot
  // ---------------------------------------------------------------------------
  function init() {
    resizeCanvas();
    bgCanvas = buildBackground();

    updateBestUI(false);
    updateScoreUI(false);
    updateComboUI();
    updateRunUI();
    updateSoundUI();
    updatePauseButton();
    syncSaveUI(true);
    showPanel('menu', false);
    bindEvents();

    const markDirty = () => { needsRender = true; };
    window.addEventListener('resize', () => { resizeCanvas(); markDirty(); });
    window.addEventListener('orientationchange', () => { resizeCanvas(); markDirty(); });

    // Redraw the cached backdrop once the local display fonts are ready.
    if (document.fonts && typeof document.fonts.load === 'function') {
      Promise.all([
        document.fonts.load(`400 20px ${FONT_DISPLAY}`),
        document.fonts.load(`700 14px ${FONT_BODY}`),
        document.fonts.load(`800 14px ${FONT_BODY}`),
      ]).then(() => { bgCanvas = buildBackground(); markDirty(); }).catch(() => {});
    }

    // Small debug surface for automated smoke checks.
    window.__bounce = {
      getState() {
        return {
          state, score, best, lives, level,
          combo: comboCount + 1, comboWindow, saveTimer, totalPearls,
          pearls: pearls.map((p) => p.collected),
          ball: { x: ball.x, y: ball.y, vx: ball.vx, vy: ball.vy, active: ball.active, angle: ball.angle },
          particles: particles.length,
        };
      },
      start: startGame,
    };

    requestAnimationFrame(frame);
  }

  init();
})();
