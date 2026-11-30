/* ShortCut FX: the interaction layer of the Liquid Glass design.
 *
 * Purely presentational. app.js owns all behaviour; this file only adds motion
 * on top of the DOM that app.js builds, so the app keeps working if it fails.
 *   - scLeave(el)  : play an exit animation, then remove (modals, drawer, toasts)
 *   - cursor light : feeds --mx / --my to glass surfaces
 *   - card tilt    : gentle 3D tilt on clip cards
 *   - ripple       : light ripple from the click point on buttons
 *   - glass drop   : a sliding selection indicator inside tabs / segmented pickers
 *   - stagger      : --i index on clip cards so they cascade in
 * No innerHTML anywhere: only classList, style properties and createElement.
 */
(function () {
  'use strict';

  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)');
  const LIGHT_SEL = '.composer, .progress-card, .clip, .step-card, .hist-item, .modal';
  const TRACK_SEL = '.tabs, .seg';
  const SELECTED_SEL = '[aria-selected="true"], [aria-pressed="true"]';

  // ------------------------------------------------------------ exit animations
  // app.js calls this instead of el.remove(). The element gets .is-leaving, CSS
  // plays the exit, and we remove it when that animation ends (or after a
  // safety timeout, so nothing can stay stuck on screen).
  function scLeave(el) {
    if (!el || !el.isConnected || el.classList.contains('is-leaving')) return;
    if (reduceMotion.matches) { el.remove(); return; }
    el.classList.add('is-leaving');
    let done = false;
    const finish = () => { if (done) return; done = true; el.remove(); };
    el.addEventListener('animationend', (e) => { if (e.target === el) finish(); });
    setTimeout(finish, 450);
  }
  window.scLeave = scLeave;

  // ------------------------------------------------------------ cursor light + tilt
  let pending = null;
  function onPointerMove(e) {
    pending = e;
    if (onPointerMove.raf) return;
    onPointerMove.raf = requestAnimationFrame(() => {
      onPointerMove.raf = 0;
      const ev = pending;
      const surface = ev.target.closest && ev.target.closest(LIGHT_SEL);
      if (!surface) return;
      const r = surface.getBoundingClientRect();
      const x = ev.clientX - r.left;
      const y = ev.clientY - r.top;
      surface.style.setProperty('--mx', x + 'px');
      surface.style.setProperty('--my', y + 'px');
      if (surface.classList.contains('clip')) tilt(surface, ev, x / r.width, y / r.height);
    });
  }
  function tilt(card, ev, px, py) {
    // no tilt while the pointer is on the video, so its controls stay steady
    if (reduceMotion.matches || !finePointer.matches || ev.target.closest('.player')) { resetTilt(card); return; }
    const max = 3.5;
    card.style.setProperty('--ry', ((px - 0.5) * 2 * max).toFixed(2) + 'deg');
    card.style.setProperty('--rx', ((0.5 - py) * 2 * max).toFixed(2) + 'deg');
  }
  function resetTilt(card) {
    card.style.setProperty('--rx', '0deg');
    card.style.setProperty('--ry', '0deg');
  }
  document.addEventListener('pointermove', onPointerMove, { passive: true });
  document.addEventListener('pointerout', (e) => {
    const card = e.target.closest && e.target.closest('.clip');
    if (card && !card.contains(e.relatedTarget)) resetTilt(card);
  }, { passive: true });

  // ------------------------------------------------------------ ripple
  document.addEventListener('pointerdown', (e) => {
    if (reduceMotion.matches || e.button !== 0) return;
    const btn = e.target.closest && e.target.closest('.btn');
    if (!btn || btn.disabled) return;
    const r = btn.getBoundingClientRect();
    const dot = document.createElement('span');
    dot.className = 'ripple';
    dot.style.left = (e.clientX - r.left) + 'px';
    dot.style.top = (e.clientY - r.top) + 'px';
    btn.appendChild(dot);
    dot.addEventListener('animationend', () => dot.remove());
    setTimeout(() => dot.remove(), 800);
  }, { passive: true });

  // ------------------------------------------------------------ glass drop indicator
  const tracks = new WeakMap(); // track element -> indicator element
  const resizeObs = 'ResizeObserver' in window ? new ResizeObserver((list) => list.forEach((en) => place(en.target))) : null;

  function attach(track) {
    if (tracks.has(track)) return;
    const ind = document.createElement('span');
    ind.className = 'tab-ind';
    ind.setAttribute('aria-hidden', 'true');
    track.prepend(ind);
    tracks.set(track, ind);
    track.classList.add('has-ind');
    if (resizeObs) resizeObs.observe(track);
    place(track, true);
  }
  function place(track, instant) {
    const ind = tracks.get(track);
    if (!ind) return;
    const sel = track.querySelector(SELECTED_SEL);
    if (!sel || !sel.offsetWidth) { ind.style.opacity = '0'; return; }
    if (instant || ind.style.opacity === '0') ind.style.transition = 'none';
    ind.style.opacity = '1';
    ind.style.width = sel.offsetWidth + 'px';
    ind.style.height = sel.offsetHeight + 'px';
    ind.style.transform = `translate(${sel.offsetLeft}px, ${sel.offsetTop}px)`;
    if (ind.style.transition === 'none') { void ind.offsetWidth; ind.style.transition = ''; }
  }
  function scan(root) {
    if (root.matches && root.matches(TRACK_SEL)) attach(root);
    if (root.querySelectorAll) root.querySelectorAll(TRACK_SEL).forEach(attach);
  }

  // ------------------------------------------------------------ DOM watcher
  // One observer: new tracks get an indicator, selection changes move it,
  // new clip cards get their cascade index.
  function watch() {
    scan(document.body);
    const mo = new MutationObserver((muts) => {
      const moved = new Set();
      let clipIndex = 0;
      for (const m of muts) {
        if (m.type === 'attributes') {
          const track = m.target.closest(TRACK_SEL);
          if (track) moved.add(track);
          continue;
        }
        m.addedNodes.forEach((n) => {
          if (n.nodeType !== 1) return;
          scan(n);
          if (n.classList.contains('clip')) n.style.setProperty('--i', String(clipIndex++));
        });
      }
      moved.forEach((t) => place(t));
    });
    mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-selected', 'aria-pressed'] });
    window.addEventListener('resize', () => document.querySelectorAll(TRACK_SEL).forEach((t) => place(t, true)));
    // web fonts change button widths after first paint
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => document.querySelectorAll(TRACK_SEL).forEach((t) => place(t, true)));
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watch);
  else watch();
})();
