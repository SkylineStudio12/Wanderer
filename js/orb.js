// Loading indicator: a "thinking orb" from thinking-orbs (https://libraries.dev/orbs, MIT), drawn on a
// canvas by its framework-free engine (js/vendor/thinking-orbs/engine.js). This is the React
// component's logic without React: sizes 64 (pages) or 20 (inline), the nine states, light/dark from
// the app's theme, a still frame with reduced motion, and no drawing while off screen, in a hidden
// tab or once removed from the page.
import { r as resolvePreset, M as MODE_FRAMES, p as paintFrame } from './vendor/thinking-orbs/engine.js';

const LABELS = {
  working: 'Working…', searching: 'Searching…', solving: 'Solving…', listening: 'Listening…', connecting: 'Connecting…',
  weaving: 'Weaving…', composing: 'Composing…', breathing: 'Thinking…', shaping: 'Shaping…',
};

const isDark = () => {
  const t = document.documentElement.dataset.theme;
  if (t === 'dark') return true;
  if (t === 'light') return false;
  return matchMedia('(prefers-color-scheme: dark)').matches;
};

// orb('searching', 20) → <canvas>. state: one of LABELS; size: 64 or 20 (other sizes scale the 64 design).
export function orb(state = 'working', size = 20, { label, speed = 1 } = {}) {
  const canvas = document.createElement('canvas');
  canvas.className = `orb orb-${size}`;
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', label || LABELS[state] || 'Loading…');
  canvas.style.width = `${size}px`;
  canvas.style.height = `${size}px`;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(size * dpr);
  canvas.height = Math.round(size * dpr);
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;
  const { mode, speed: base, opts } = resolvePreset(state, size);
  const frameFn = MODE_FRAMES[mode];
  const draw = (t) => {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size, size);
    paintFrame(ctx, frameFn(size, t, opts), isDark());
  };
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) { draw(0.6); return canvas; }
  let raf = 0, visible = true, started = false;
  const loop = () => {
    raf = 0;
    if (started && !canvas.isConnected) { io.disconnect(); return; } // removed: stop for good
    if (canvas.isConnected) started = true;
    draw((performance.now() / 1000) * base * speed);
    if (visible && document.visibilityState !== 'hidden') raf = requestAnimationFrame(loop);
  };
  const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; if (visible && !raf) raf = requestAnimationFrame(loop); });
  io.observe(canvas);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState !== 'hidden' && visible && !raf && canvas.isConnected) raf = requestAnimationFrame(loop); });
  draw((performance.now() / 1000) * base * speed);
  raf = requestAnimationFrame(loop);
  return canvas;
}

// A centred page loader: the large orb and a line of text.
export function orbLoading(text = 'Loading…', state = 'working') {
  const el = document.createElement('div');
  el.className = 'loading orb-loading';
  const p = document.createElement('p');
  p.textContent = text;
  el.append(orb(state, 64, { label: text }), p);
  return el;
}
