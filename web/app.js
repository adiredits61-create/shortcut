/* ShortCut — a focused interface for the OpenShorts clip generator.
 *
 * Talks to the OpenShorts REST API:
 *   GET  /health, /api/config
 *   POST /api/process            (JSON for a URL, multipart for a file)
 *   GET  /api/status/{job_id}    (polled until completed / failed)
 *   GET  /api/jobs/{job_id}/download-all
 *   GET  /videos/{job_id}/{file} (the rendered clips)
 *
 * No build step, no dependencies. Settings, options and the job history live
 * in localStorage of this browser only.
 */
(function () {
  'use strict';

  // ------------------------------------------------------------------ storage
  const LS = { settings: 'sc.settings.v1', options: 'sc.options.v1', history: 'sc.history.v1' };
  function load(key, fallback) {
    try { const v = JSON.parse(localStorage.getItem(key)); return v == null ? fallback : v; } catch { return fallback; }
  }
  function save(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode */ } }

  const DEFAULT_OPTIONS = {
    clips: 'auto', length: 'auto', format: 'vertical', layout: 'auto',
    captions: true, punch: false, hook: true, hookStyle: 'pill',
  };
  const LENGTHS = { auto: null, short: [15, 30], medium: [30, 60], long: [60, 90] };

  const state = {
    settings: Object.assign({ server: '', geminiKey: '' }, load(LS.settings, {})),
    options: Object.assign({}, DEFAULT_OPTIONS, load(LS.options, {})),
    history: load(LS.history, []),
    tab: 'url',
    file: null,
    server: { state: 'unknown', config: null },
    demo: /[?&]demo\b/.test(location.search),
    job: null,          // { id, source, sourceType, sourceUrl, createdAt, status, logs, clips, ... }
    pollTimer: null,
    tickTimer: null,
    sortBy: 'score',
    cards: new Map(),   // clip key -> element (kept so playing videos are not rebuilt)
  };

  // ---------------------------------------------------------------- helpers
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'html') el.innerHTML = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      // CSS variables (--p, --c) are ignored by Object.assign on el.style; they need setProperty.
      else if (k === 'style' && typeof v === 'object') for (const [p, pv] of Object.entries(v)) { if (p.startsWith('--')) el.style.setProperty(p, String(pv)); else el.style[p] = pv; }
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children.flat()) {
      if (c == null || c === false) continue;
      el.append(c.nodeType ? c : document.createTextNode(String(c)));
    }
    return el;
  }
  function svg(path, opts) {
    const o = Object.assign({ fill: 'none', sw: 2 }, opts);
    const s = `<svg viewBox="0 0 24 24" fill="${o.fill}" stroke="${o.fill === 'none' ? 'currentColor' : 'none'}" stroke-width="${o.sw}" stroke-linecap="round" stroke-linejoin="round">${path}</svg>`;
    const t = document.createElement('template'); t.innerHTML = s; return t.content.firstChild;
  }
  const ICON = {
    check: '<path d="M5 12l5 5L20 7"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="M7 10l5 5 5-5"/><path d="M12 15V3"/>',
    copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    film: '<rect x="2" y="2" width="20" height="20" rx="2.5"/><path d="M7 2v20M17 2v20M2 12h20M2 7h5M2 17h5M17 17h5M17 7h5"/>',
    ext: '<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><path d="M15 3h6v6M10 14L21 3"/>',
    text: '<path d="M4 7V4h16v3M9 20h6M12 4v16"/>',
    link: '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>',
    upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="M17 8l-5-5-5 5"/><path d="M12 3v12"/>',
    alert: '<circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16.5v.5"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7.5v.5"/>',
    x: '<path d="M18 6L6 18M6 6l12 12"/>',
    trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/>',
    spark: '<path d="M12 3l2.2 5.8L20 11l-5.8 2.2L12 19l-2.2-5.8L4 11l5.8-2.2z"/>',
  };

  function fmtTime(sec) {
    sec = Math.max(0, Math.round(Number(sec) || 0));
    const hh = Math.floor(sec / 3600), mm = Math.floor((sec % 3600) / 60), ss = sec % 60;
    const p = (n) => String(n).padStart(2, '0');
    return hh ? `${hh}:${p(mm)}:${p(ss)}` : `${mm}:${p(ss)}`;
  }
  function fmtBytes(b) {
    if (!b) return '';
    const u = ['B', 'KB', 'MB', 'GB']; let i = 0;
    while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
    return `${b.toFixed(i > 1 ? 1 : 0)} ${u[i]}`;
  }
  function fmtAgo(ts) {
    const s = Math.round((Date.now() - ts) / 1000);
    if (s < 60) return 'הרגע';
    if (s < 3600) return `לפני ${Math.round(s / 60)} דק'`;
    if (s < 86400) return `לפני ${Math.round(s / 3600)} שע'`;
    return new Date(ts).toLocaleDateString('he-IL', { day: 'numeric', month: 'short' });
  }
  // Exit animation from fx.js when it loaded; a plain remove otherwise.
  function leave(el) { if (window.scLeave) window.scLeave(el); else el.remove(); }
  function toast(msg, kind) {
    const t = h('div', { class: 'toast' + (kind === 'err' ? ' err' : '') }, msg);
    $('#toasts').append(t);
    setTimeout(() => leave(t), 2800);
  }
  async function copyText(text, btn) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = h('textarea', { style: { position: 'fixed', opacity: '0' } }); ta.value = text;
      document.body.append(ta); ta.select();
      try { document.execCommand('copy'); } catch { /* ignore */ }
      ta.remove();
    }
    toast('הועתק ללוח');
    if (btn) { btn.classList.add('copied'); setTimeout(() => btn.classList.remove('copied'), 1200); }
  }
  function youtubeId(url) {
    try {
      const u = new URL(url);
      if (/(^|\.)youtu\.be$/.test(u.hostname)) return u.pathname.slice(1).split('/')[0] || null;
      if (/(^|\.)youtube\.com$/.test(u.hostname)) {
        if (u.searchParams.get('v')) return u.searchParams.get('v');
        const m = u.pathname.match(/^\/(shorts|live|embed)\/([\w-]{6,})/);
        if (m) return m[2];
      }
    } catch { /* not a URL */ }
    return null;
  }
  function sourceAt(job, seconds) {
    if (!job || job.sourceType !== 'url' || !job.sourceUrl) return null;
    const id = youtubeId(job.sourceUrl);
    return id ? `https://www.youtube.com/watch?v=${id}&t=${Math.floor(seconds)}s` : null;
  }
  function scoreInfo(score) {
    const s = Number(score);
    if (!Number.isFinite(s)) return { c: 'var(--faint)', label: 'ללא ציון' };
    if (s >= 85) return { c: 'var(--good)', label: 'פוטנציאל ויראלי גבוה' };
    if (s >= 70) return { c: '#84cc16', label: 'חזק' };
    if (s >= 55) return { c: 'var(--ok)', label: 'סביר' };
    return { c: 'var(--meh)', label: 'חלש יחסית' };
  }

  // ---------------------------------------------------------------- API
  function defaultBase() { return location.protocol === 'file:' ? 'http://localhost:8000' : ''; }
  function apiBase() { return (state.settings.server || defaultBase()).trim().replace(/\/+$/, ''); }
  function absUrl(u) {
    if (!u) return u;
    if (/^(https?:|blob:|data:)/i.test(u)) return u;
    return apiBase() + (u.startsWith('/') ? u : '/' + u);
  }
  function authHeaders() {
    const hd = {};
    if (state.settings.geminiKey) hd['X-Gemini-Key'] = state.settings.geminiKey.trim();
    return hd;
  }

  class ApiError extends Error {
    constructor(status, message, raw) { super(message); this.status = status; this.raw = raw; }
  }
  function detailText(detail) {
    if (!detail) return '';
    if (typeof detail === 'string') return detail;
    if (Array.isArray(detail)) return detail.map((d) => d.msg || JSON.stringify(d)).join('; ');
    if (typeof detail === 'object') return detail.message || detail.detail || JSON.stringify(detail);
    return String(detail);
  }
  // Server messages are English; the common ones get a Hebrew explanation.
  function friendlyError(status, detail) {
    const d = detailText(detail);
    const map = [
      [/X-Gemini-Key|Gemini key|GEMINI_API_KEY/i, 'חסר מפתח Gemini. הוסף אותו בהגדרות (גלגל השיניים למעלה) או בקובץ ‎.env‎ של השרת.'],
      [/confirm you own the content/i, 'צריך לאשר שיש לך זכות להשתמש בתוכן.'],
      [/This link is (.+?)\. Paste/i, 'זה לא קישור לסרטון בודד (נראה כמו פלייליסט, ערוץ או חיפוש). הדבק קישור לסרטון אחד.'],
      [/can't be processed/i, 'אי אפשר לעבד את הכתובת הזו. ודא שזה קישור ציבורי לסרטון.'],
      [/File too large/i, 'הקובץ גדול מדי (המקסימום 2GB).'],
      [/not a readable video/i, 'הקובץ אינו קובץ וידאו תקין.'],
      [/too short|at least \d+ ?s|shorter than/i, 'הסרטון קצר מדי. צריך סרטון של לפחות 45 שניות.'],
      [/YouTube URL ingest is disabled/i, 'השרת הזה לא מאפשר קישורי YouTube. העלה קובץ במקום.'],
      [/Must provide URL/i, 'צריך להדביק קישור או לבחור קובץ.'],
      [/must be between|must be at least|must be a number|must be an integer/i, 'אחת מהגדרות החיתוך לא תקינה: ' + d],
    ];
    for (const [re, he] of map) if (re.test(d)) return he;
    if (status === 0) return 'אין חיבור לשרת. ודא שהשרת רץ ושהכתובת בהגדרות נכונה.';
    if (status === 404) return 'לא נמצא בשרת (אולי העבודה כבר נמחקה).';
    if (status === 413) return 'הקובץ גדול מדי.';
    if (status === 429) return 'השרת עמוס כרגע. נסה שוב בעוד רגע.';
    if (status >= 500) return 'שגיאה בשרת' + (d ? `: ${d}` : '.');
    return d || `שגיאה (${status})`;
  }
  async function api(path, opts) {
    opts = opts || {};
    let res;
    try {
      res = await fetch(apiBase() + path, Object.assign({}, opts, { headers: Object.assign(authHeaders(), opts.headers || {}) }));
    } catch (e) {
      throw new ApiError(0, friendlyError(0), e);
    }
    let data = null;
    const text = await res.text();
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!res.ok) throw new ApiError(res.status, friendlyError(res.status, data && data.detail != null ? data.detail : text.slice(0, 200)), data);
    return data;
  }

  // Multipart upload through XHR so the upload shows real progress.
  function uploadProcess(form, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', apiBase() + '/api/process');
      for (const [k, v] of Object.entries(authHeaders())) xhr.setRequestHeader(k, v);
      xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total, e.loaded, e.total); };
      xhr.onload = () => {
        let data = null; try { data = JSON.parse(xhr.responseText); } catch { /* not json */ }
        if (xhr.status >= 200 && xhr.status < 300) resolve(data);
        else reject(new ApiError(xhr.status, friendlyError(xhr.status, data && data.detail != null ? data.detail : xhr.responseText.slice(0, 200)), data));
      };
      xhr.onerror = () => reject(new ApiError(0, friendlyError(0)));
      xhr.send(form);
    });
  }

  // ---------------------------------------------------------------- server status
  async function checkServer() {
    if (state.demo) { setServerState('demo'); return; }
    try {
      await api('/health');
      let config = null;
      try { config = await api('/api/config'); } catch { /* older servers */ }
      state.server.config = config;
      setServerState('ok');
    } catch {
      setServerState('down');
    }
  }
  function setServerState(s) {
    state.server.state = s;
    const pill = $('#statusPill');
    pill.dataset.state = s;
    $('#statusLabel').textContent = { ok: 'השרת מחובר', down: 'השרת לא מחובר', demo: 'מצב הדגמה', unknown: 'בודק חיבור…' }[s];
    renderHomeBanner();
  }
  function renderHomeBanner() {
    const box = $('#homeBanner');
    box.innerHTML = '';
    if (state.demo) {
      box.append(h('div', { class: 'banner info' }, svg(ICON.info),
        h('div', { class: 'grow' }, h('b', {}, 'מצב הדגמה. '), 'שום דבר לא נשלח לשרת; התוצאות לדוגמה בלבד.',
          h('div', { class: 'actions' }, h('a', { class: 'btn btn-sm', href: location.pathname }, 'יציאה ממצב הדגמה')))));
      return;
    }
    if (state.server.state === 'down') {
      box.append(h('div', { class: 'banner' }, svg(ICON.alert),
        h('div', { class: 'grow' },
          h('b', {}, 'אין חיבור לשרת OpenShorts. '),
          'הפעל את השרת (', h('code', { class: 'k' }, 'docker compose up -d'), ') ואז רענן. ',
          'אם השרת רץ במחשב אחר, עדכן את הכתובת בהגדרות.',
          h('div', { class: 'actions' },
            h('button', { class: 'btn btn-sm', type: 'button', onclick: checkServer }, 'בדוק שוב'),
            h('button', { class: 'btn btn-sm', type: 'button', onclick: openSettings }, 'הגדרות'),
            h('a', { class: 'btn btn-sm btn-ghost', href: '?demo' }, 'צפה בהדגמה')))));
      return;
    }
    const cfg = state.server.config;
    if (cfg && cfg.youtubeUrlEnabled === false && state.tab === 'url') {
      box.append(h('div', { class: 'banner warn' }, svg(ICON.alert),
        h('div', { class: 'grow' }, 'השרת הזה לא מקבל קישורי YouTube. אפשר להעלות קובץ.')));
    }
  }

  // ---------------------------------------------------------------- options UI
  function bindOptions() {
    $$('.seg[data-opt]').forEach((seg) => {
      const key = seg.dataset.opt;
      seg.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-v]'); if (!b) return;
        state.options[key] = b.dataset.v; save(LS.options, state.options); renderOptions();
      });
    });
    $('#optCaptions').addEventListener('change', (e) => { state.options.captions = e.target.checked; save(LS.options, state.options); renderOptions(); });
    $('#optPunch').addEventListener('change', (e) => { state.options.punch = e.target.checked; save(LS.options, state.options); renderOptions(); });
    $('#optHook').addEventListener('change', (e) => { state.options.hook = e.target.checked; save(LS.options, state.options); renderOptions(); });
    $('#hookStyles').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-v]'); if (!b) return;
      state.options.hookStyle = b.dataset.v; state.options.hook = true; save(LS.options, state.options); renderOptions();
    });
    $('#optionsToggle').addEventListener('click', () => {
      const open = $('#optionsPanel').hidden;
      $('#optionsPanel').hidden = !open;
      $('#optionsToggle').setAttribute('aria-expanded', String(open));
    });
  }
  function renderOptions() {
    const o = state.options;
    $$('.seg[data-opt]').forEach((seg) => {
      $$('button[data-v]', seg).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === String(o[seg.dataset.opt]))));
    });
    $('#optCaptions').checked = !!o.captions;
    $('#optPunch').checked = !!o.punch;
    $('#optHook').checked = !!o.hook;
    $$('#hookStyles button').forEach((b) => {
      b.setAttribute('aria-pressed', String(o.hook && b.dataset.v === o.hookStyle));
      b.style.opacity = o.hook ? '1' : '.4';
    });
    const parts = [];
    parts.push(o.clips === 'auto' ? 'מספר קליפים אוטומטי' : `${o.clips} קליפים`);
    parts.push({ auto: 'אורך אוטומטי', short: '15–30 שנ\'', medium: '30–60 שנ\'', long: '60–90 שנ\'' }[o.length]);
    parts.push({ vertical: '9:16', square: '1:1', horizontal: '16:9' }[o.format] || '9:16');
    if (o.captions) parts.push('כתוביות');
    if (o.hook) parts.push('הוק');
    $('#optionsSummary').textContent = '· ' + parts.join(' · ');
  }
  function buildPayload() {
    const o = state.options;
    const p = { acknowledged: true };
    if (o.clips !== 'auto') p.target_clips = Number(o.clips);
    const band = LENGTHS[o.length];
    if (band) { p.clip_min_seconds = band[0]; p.clip_max_seconds = band[1]; }
    p.output_format = o.format === 'auto' ? undefined : o.format;
    const layouts = [];
    if (o.layout === 'auto') layouts.push('auto');
    else if (o.layout === 'plain') layouts.push('none');
    else layouts.push(o.layout);
    if (o.punch) layouts.push('punch_in');
    p.layouts = layouts;
    p.captions = !!o.captions;
    p.auto_hook = !!o.hook;
    if (o.hook) p.auto_hook_style = o.hookStyle;
    return p;
  }

  // ---------------------------------------------------------------- source input
  function setTab(tab) {
    state.tab = tab;
    $('#tabUrl').setAttribute('aria-selected', String(tab === 'url'));
    $('#tabFile').setAttribute('aria-selected', String(tab === 'file'));
    $('#paneUrl').hidden = tab !== 'url';
    $('#paneFile').hidden = tab !== 'file';
    renderHomeBanner();
    if (tab === 'url') $('#urlInput').focus();
  }
  function validateUrl(v) {
    v = (v || '').trim();
    if (!v) return 'הדבק קישור לסרטון.';
    let u;
    try { u = new URL(/^https?:\/\//i.test(v) ? v : 'https://' + v); } catch { return 'זה לא נראה כמו קישור תקין.'; }
    if (!/\./.test(u.hostname)) return 'זה לא נראה כמו קישור תקין.';
    if (/(^|\.)youtube\.com$/.test(u.hostname)) {
      if (u.pathname === '/playlist') return 'זה קישור לפלייליסט. הדבק קישור לסרטון אחד מתוכו.';
      if (/^\/(@|c\/|channel\/|user\/)/.test(u.pathname)) return 'זה קישור לערוץ. הדבק קישור לסרטון אחד.';
      if (u.pathname === '/results') return 'זה קישור לחיפוש. הדבק קישור לסרטון אחד.';
    }
    return null;
  }
  function normalizeUrl(v) { v = v.trim(); return /^https?:\/\//i.test(v) ? v : 'https://' + v; }
  function setFile(f) {
    state.file = f || null;
    $('#dropEmpty').hidden = !!f;
    $('#dropChosen').hidden = !f;
    $('#fileHint').textContent = '';
    $('#fileHint').classList.remove('err');
    if (f) {
      $('#fileName').textContent = f.name;
      $('#fileMeta').textContent = fmtBytes(f.size);
      if (f.size > 2048 * 1024 * 1024) { $('#fileHint').textContent = 'הקובץ גדול מ-2GB, השרת ידחה אותו.'; $('#fileHint').classList.add('err'); }
      const v = document.createElement('video');
      v.preload = 'metadata';
      v.onloadedmetadata = () => {
        if (Number.isFinite(v.duration)) $('#fileMeta').textContent = `${fmtBytes(f.size)} · ${fmtTime(v.duration)}`;
        URL.revokeObjectURL(v.src);
      };
      v.onerror = () => URL.revokeObjectURL(v.src);
      v.src = URL.createObjectURL(f);
    }
  }
  function bindSource() {
    $('#tabUrl').addEventListener('click', () => setTab('url'));
    $('#tabFile').addEventListener('click', () => setTab('file'));
    const input = $('#urlInput');
    input.addEventListener('input', () => { input.classList.remove('invalid'); $('#urlHint').classList.remove('err'); });
    $('#pasteBtn').addEventListener('click', async () => {
      try {
        const t = await navigator.clipboard.readText();
        if (t) { input.value = t.trim(); input.dispatchEvent(new Event('input')); }
      } catch { toast('אין גישה ללוח. הדבק ידנית (Ctrl+V).', 'err'); input.focus(); }
    });
    const dz = $('#dropzone'), fi = $('#fileInput');
    fi.addEventListener('change', () => setFile(fi.files[0]));
    $('#fileClear').addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); fi.value = ''; setFile(null); fi.click(); });
    dz.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fi.click(); } });
    ['dragenter', 'dragover'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('drag'); }));
    ['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('drag'); }));
    dz.addEventListener('drop', (e) => { const f = e.dataTransfer.files[0]; if (f) setFile(f); });
    // Dropping a file anywhere on the home page switches to the file tab.
    document.addEventListener('dragover', (e) => { if (!$('#homeView').hidden) e.preventDefault(); });
    document.addEventListener('drop', (e) => {
      if ($('#homeView').hidden || e.target.closest('#dropzone')) return;
      e.preventDefault();
      const f = e.dataTransfer.files[0]; if (f) { setTab('file'); setFile(f); }
    });
    $('#rightsCheck').addEventListener('change', (e) => save(LS.settings, Object.assign(state.settings, { rights: e.target.checked })));
    $('#rightsCheck').checked = !!state.settings.rights;
    $('#composer').addEventListener('submit', (e) => { e.preventDefault(); submit(); });
  }

  // ---------------------------------------------------------------- submit
  let submitting = false;
  function setSubmitting(on, label) {
    submitting = on;
    $('#submitBtn').disabled = on;
    $('#submitLabel').textContent = label || (on ? 'שולח…' : 'צור קליפים');
  }
  async function submit(forceLow) {
    if (submitting) return;
    if (!$('#rightsCheck').checked) {
      toast('סמן שיש לך זכות להשתמש בתוכן', 'err');
      $('#rightsCheck').focus();
      return;
    }
    const payload = buildPayload();
    if (forceLow) payload.force_low_quality = true;
    let source, sourceType, sourceUrl = null;

    if (state.tab === 'url') {
      const raw = $('#urlInput').value;
      const err = validateUrl(raw);
      if (err) {
        $('#urlInput').classList.add('invalid');
        $('#urlHint').textContent = err; $('#urlHint').classList.add('err');
        $('#urlInput').focus();
        return;
      }
      sourceUrl = normalizeUrl(raw);
      payload.url = sourceUrl;
      sourceType = 'url';
      source = sourceUrl;
    } else {
      if (!state.file) { $('#fileHint').textContent = 'בחר קובץ וידאו.'; $('#fileHint').classList.add('err'); return; }
      sourceType = 'file';
      source = state.file.name;
    }

    if (state.demo) { startDemoJob(source, sourceType, sourceUrl); return; }

    setSubmitting(true, sourceType === 'file' ? 'מעלה… 0%' : 'בודק את הסרטון…');
    try {
      let res;
      if (sourceType === 'url') {
        res = await api('/api/process', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
        });
      } else {
        const fd = new FormData();
        for (const [k, v] of Object.entries(payload)) {
          if (v === undefined) continue;
          fd.append(k, Array.isArray(v) ? v.join(',') : String(v));
        }
        fd.append('file', state.file, state.file.name);
        res = await uploadProcess(fd, (frac) => {
          const pct = Math.round(frac * 100);
          setSubmitting(true, pct >= 100 ? 'השרת בודק את הקובץ…' : `מעלה… ${pct}%`);
        });
      }
      if (res && res.needs_confirmation) {
        setSubmitting(false);
        confirmLowQuality(res.quality_check || {});
        return;
      }
      if (!res || !res.job_id) throw new ApiError(500, 'השרת לא החזיר מזהה עבודה.');
      const job = newJobRecord(res.job_id, source, sourceType, sourceUrl);
      addHistory(job);
      if (sourceType === 'url') $('#urlInput').value = '';
      else { $('#fileInput').value = ''; setFile(null); }
      setSubmitting(false);
      openJob(job.id);
    } catch (e) {
      setSubmitting(false);
      showSubmitError(e);
    }
  }
  function showSubmitError(e) {
    const msg = e && e.message ? e.message : 'משהו השתבש.';
    const hint = state.tab === 'url' ? $('#urlHint') : $('#fileHint');
    hint.textContent = msg; hint.classList.add('err');
    if (/Gemini/.test(msg)) {
      modal({
        title: 'חסר מפתח Gemini',
        body: [h('p', { style: { margin: 0 } }, 'כדי לזהות את הרגעים הטובים, OpenShorts צריך מפתח Google Gemini (חינמי).'),
          h('p', { class: 'muted', style: { margin: 0, fontSize: '13.5px' } }, 'קבל מפתח ב-',
            h('a', { href: 'https://aistudio.google.com/app/apikey', target: '_blank', rel: 'noopener noreferrer' }, 'Google AI Studio'),
            ' והדבק אותו בהגדרות. לחלופין שים אותו בקובץ ', h('code', { class: 'k' }, '.env'), ' של השרת בתור ', h('code', { class: 'k' }, 'GEMINI_API_KEY'), '.')],
        actions: [{ label: 'פתח הגדרות', primary: true, onClick: openSettings }, { label: 'סגור' }],
      });
    } else {
      toast(msg, 'err');
    }
    if (e && e.status === 0) checkServer();
  }
  function confirmLowQuality(q) {
    modal({
      title: 'איכות המקור נמוכה',
      body: [
        h('p', { style: { margin: 0 } }, `הסרטון זמין רק ב-${q.max_height || '?'}p (מומלץ לפחות ${q.min_height || 720}p). הקליפים ייצאו פחות חדים.`),
        q.cookies_invalid ? h('p', { class: 'muted', style: { margin: 0, fontSize: '13.5px' } }, 'ייתכן שהעוגיות של YouTube בשרת פגו. רענון שלהן עשוי להחזיר איכות גבוהה יותר.') : null,
      ],
      actions: [{ label: 'המשך בכל זאת', primary: true, onClick: () => submit(true) }, { label: 'ביטול' }],
    });
  }

  // ---------------------------------------------------------------- history
  function newJobRecord(id, source, sourceType, sourceUrl) {
    return { id, source, sourceType, sourceUrl, createdAt: Date.now(), status: 'queued', clipCount: 0, bestScore: null, options: Object.assign({}, state.options), demo: state.demo || undefined };
  }
  function addHistory(job) {
    state.history = [job].concat(state.history.filter((j) => j.id !== job.id)).slice(0, 50);
    save(LS.history, state.history);
    renderRecent();
  }
  function updateHistory(id, patch) {
    const j = state.history.find((x) => x.id === id);
    if (!j) return;
    Object.assign(j, patch);
    save(LS.history, state.history);
  }
  function removeHistory(id) {
    state.history = state.history.filter((j) => j.id !== id);
    save(LS.history, state.history);
    renderRecent();
  }
  function histItem(j, onOpen) {
    const status = j.status === 'completed' ? h('span', { class: 'badge good' }, `${j.clipCount || 0} קליפים${j.bestScore != null ? ` · ${j.bestScore}` : ''}`)
      : j.status === 'failed' ? h('span', { class: 'badge bad' }, 'נכשל')
      : j.status === 'expired' ? h('span', { class: 'badge' }, 'פג תוקף')
      : h('span', { class: 'badge run' }, 'בעבודה…');
    return h('button', { class: 'hist-item', type: 'button', onclick: () => onOpen(j) },
      h('span', { class: 'ic' }, svg(j.sourceType === 'file' ? ICON.film : ICON.link)),
      h('span', { class: 'main' },
        h('div', { class: 'name', dir: 'auto' }, shortSource(j)),
        h('div', { class: 'sub' }, fmtAgo(j.createdAt) + (j.demo ? ' · הדגמה' : ''))),
      status);
  }
  function shortSource(j) {
    if (j.title) return j.title;
    if (j.sourceType === 'url') {
      try { const u = new URL(j.source); return u.hostname.replace(/^www\./, '') + u.pathname + (u.search.length < 30 ? u.search : ''); } catch { return j.source; }
    }
    return j.source;
  }
  function renderRecent() {
    const list = state.history.filter((j) => !!j.demo === !!state.demo).slice(0, 4);
    $('#recentSection').hidden = !list.length;
    const box = $('#recentList'); box.innerHTML = '';
    list.forEach((j) => box.append(histItem(j, (x) => openJob(x.id))));
  }
  function openHistory() {
    const list = state.history.filter((j) => !!j.demo === !!state.demo);
    const body = list.length ? h('div', { class: 'hist-list' }, list.map((j) => {
      const row = histItem(j, (x) => { close(); openJob(x.id); });
      const del = h('button', { class: 'btn btn-ghost icon-btn', type: 'button', title: 'הסר מהרשימה', 'aria-label': 'הסר מהרשימה',
        onclick: (e) => { e.stopPropagation(); removeHistory(j.id); row.remove(); } }, svg(ICON.trash));
      row.append(del);
      return row;
    })) : h('div', { class: 'empty' }, 'עוד אין עבודות. הדבק קישור כדי להתחיל.');
    const close = drawer('היסטוריה', [body,
      h('p', { class: 'muted', style: { fontSize: '12.5px', margin: '6px 0 0' } },
        `השרת שומר כל עבודה ${retentionText()}; אחרי זה הקליפים נמחקים ממנו. הורד את מה שחשוב לך.`)]);
  }
  function retentionText() {
    const s = state.server.config && state.server.config.jobRetentionSeconds;
    if (!s) return 'לזמן מוגבל';
    const hrs = Math.round(s / 3600);
    return hrs >= 24 && hrs % 24 === 0 ? `${hrs / 24 === 1 ? 'יממה' : hrs / 24 + ' ימים'}` : `${hrs} שעות`;
  }

  // ---------------------------------------------------------------- modal / drawer
  function modal({ title, body, actions }) {
    const ov = h('div', { class: 'overlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': title });
    const close = () => { leave(ov); document.removeEventListener('keydown', onKey); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    const ft = h('div', { class: 'modal-ft' }, (actions || [{ label: 'סגור' }]).map((a) =>
      h('button', { class: 'btn' + (a.primary ? ' btn-primary' : ''), type: 'button', onclick: () => { if (a.keepOpen) { a.onClick && a.onClick(close); return; } close(); a.onClick && a.onClick(); } }, a.label)));
    ov.append(h('div', { class: 'modal' },
      h('div', { class: 'modal-hd' }, h('h3', {}, title), h('button', { class: 'btn btn-ghost icon-btn', type: 'button', 'aria-label': 'סגור', onclick: close }, svg(ICON.x))),
      h('div', { class: 'modal-bd' }, body), ft));
    ov.addEventListener('mousedown', (e) => { if (e.target === ov) close(); });
    document.addEventListener('keydown', onKey);
    document.body.append(ov);
    const first = ov.querySelector('input, .modal-ft .btn-primary, .modal-ft .btn');
    if (first) setTimeout(() => first.focus(), 30);
    return close;
  }
  function drawer(title, body) {
    const ov = h('div', { class: 'overlay drawer-overlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': title });
    const close = () => { leave(ov); document.removeEventListener('keydown', onKey); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    ov.append(h('div', { class: 'drawer' },
      h('div', { class: 'modal-hd' }, h('h3', {}, title), h('button', { class: 'btn btn-ghost icon-btn', type: 'button', 'aria-label': 'סגור', onclick: close }, svg(ICON.x))),
      h('div', { class: 'modal-bd' }, body)));
    ov.addEventListener('mousedown', (e) => { if (e.target === ov) close(); });
    document.addEventListener('keydown', onKey);
    document.body.append(ov);
    return close;
  }

  // ---------------------------------------------------------------- settings
  function openSettings() {
    const server = h('input', { class: 'input', type: 'url', placeholder: defaultBase() || 'אותו שרת שמגיש את הדף (ברירת מחדל)', spellcheck: 'false' });
    server.value = state.settings.server || '';
    const key = h('input', { class: 'input', type: 'password', placeholder: 'AIza…', autocomplete: 'off', spellcheck: 'false' });
    key.value = state.settings.geminiKey || '';
    const result = h('div', { class: 'conn-result', hidden: true });
    const llm = state.server.config && state.server.config.localLlm;
    const body = [
      h('div', { class: 'field' }, h('label', {}, 'כתובת שרת OpenShorts'), server,
        h('div', { class: 'help' }, 'השאר ריק אם הממשק רץ דרך docker compose של ShortCut. אחרת, למשל ', h('code', { class: 'k' }, 'http://localhost:8000'))),
      h('div', { class: 'field' }, h('label', {}, 'מפתח Google Gemini ', h('span', { class: 'muted', style: { fontWeight: 400 } }, '(לא חובה אם מוגדר בשרת)')), key,
        h('div', { class: 'help' }, 'נשמר רק בדפדפן הזה ונשלח לשרת שלך בכל עבודה. מפתח חינמי: ',
          h('a', { href: 'https://aistudio.google.com/app/apikey', target: '_blank', rel: 'noopener noreferrer' }, 'aistudio.google.com'),
          llm ? h('div', { style: { marginTop: '4px' } }, '✓ השרת מוגדר עם מודל מקומי, כך שהמפתח אופציונלי.') : null)),
      result,
    ];
    async function test() {
      result.hidden = false; result.className = 'conn-result'; result.textContent = 'בודק…';
      const prev = state.settings.server;
      state.settings.server = server.value.trim();
      try {
        await api('/health');
        let cfg = null; try { cfg = await api('/api/config'); } catch { /* ignore */ }
        result.className = 'conn-result ok';
        result.textContent = '✓ מחובר ל-OpenShorts' + (cfg && cfg.localLlm ? ' (מודל מקומי פעיל)' : '') + (cfg && cfg.youtubeUrlEnabled === false ? ' · קישורי YouTube כבויים בשרת' : '');
      } catch (e) {
        result.className = 'conn-result err';
        result.textContent = '✗ ' + e.message;
      } finally { state.settings.server = prev; }
    }
    modal({
      title: 'הגדרות', body,
      actions: [
        { label: 'שמור', primary: true, onClick: () => {
          state.settings.server = server.value.trim();
          state.settings.geminiKey = key.value.trim();
          save(LS.settings, state.settings);
          toast('ההגדרות נשמרו');
          checkServer();
        } },
        { label: 'בדוק חיבור', keepOpen: true, onClick: test },
        { label: 'ביטול' },
      ],
    });
  }

  // ---------------------------------------------------------------- views
  function showView(name) {
    $('#homeView').hidden = name !== 'home';
    $('#jobView').hidden = name !== 'job';
    window.scrollTo({ top: 0 });
  }
  function goHome(push) {
    stopPolling();
    state.job = null;
    document.title = 'ShortCut — קליפים ויראליים מסרטונים ארוכים';
    showView('home');
    renderRecent();
    if (push !== false && location.hash) history.pushState(null, '', location.pathname + location.search);
  }

  // ---------------------------------------------------------------- job view
  const STAGES = [
    { id: 'queued', label: 'בתור' },
    { id: 'download', label: 'הורדה' },
    { id: 'transcribe', label: 'תמלול' },
    { id: 'analyze', label: 'זיהוי רגעים' },
    { id: 'render', label: 'חיתוך ועיבוד' },
  ];
  // Reads how far a job is from its own log, as the OpenShorts dashboard does.
  function parseProgress(job) {
    const logs = job.logs || [];
    let stage = 'queued', total = 0;
    const ready = new Set();
    for (const raw of logs) {
      const line = String(raw);
      let m;
      if (/Downloading|Download attempt|📥/.test(line)) stage = maxStage(stage, 'download');
      if (/Transcrib|🎙/.test(line)) stage = maxStage(stage, 'transcribe');
      if (/Analyzing with|Analyzing Scenes|🤖|Silent video/.test(line) && !/Step 3/.test(line)) stage = maxStage(stage, 'analyze');
      if ((m = /Found (\d+) (?:viral )?clips/.exec(line))) { total = Number(m[1]); stage = maxStage(stage, 'render'); }
      if ((m = /Clip (\d+) ready/.exec(line))) { ready.add(m[1]); stage = maxStage(stage, 'render'); }
      if (/Processing clip|Step 1: Detecting scenes/.test(line) && total) stage = maxStage(stage, 'render');
    }
    if (job.status === 'processing' && stage === 'queued') stage = job.sourceType === 'file' ? 'transcribe' : 'download';
    const clipsShown = (job.clips || []).length;
    const readyN = Math.max(ready.size, clipsShown);
    const idx = STAGES.findIndex((s) => s.id === stage);
    const base = [2, 8, 22, 45, 60][idx];
    let pct = base;
    if (stage === 'render') pct = 60 + (total ? 38 * Math.min(readyN, total) / total : 5);
    if (job.status === 'completed') pct = 100;
    return { stage, idx, total, ready: total ? Math.min(readyN, total) : readyN, pct };
  }
  function maxStage(a, b) {
    const ia = STAGES.findIndex((s) => s.id === a), ib = STAGES.findIndex((s) => s.id === b);
    return ib > ia ? b : a;
  }

  function openJob(id) {
    stopPolling();
    const rec = state.history.find((j) => j.id === id);
    state.job = Object.assign({ id, status: 'queued', logs: [], clips: [], source: '', sourceType: null, createdAt: Date.now() }, rec || {}, { logs: [], clips: [], knownStart: !!rec });
    state.cards = new Map();
    $('#clips').innerHTML = '';
    $('#jobError').innerHTML = '';
    $('#logs').hidden = true; $('#logsToggle').setAttribute('aria-expanded', 'false'); $('#logsToggle').textContent = 'הצג לוג מלא';
    if (location.hash !== '#job=' + id) history.pushState(null, '', '#job=' + id);
    showView('job');
    renderJob();
    if (state.job.demo) { resumeDemo(); return; }
    poll();
    state.tickTimer = setInterval(renderClock, 1000);
  }
  function stopPolling() {
    clearTimeout(state.pollTimer); state.pollTimer = null;
    clearInterval(state.tickTimer); state.tickTimer = null;
    if (demoTimer) { clearInterval(demoTimer); demoTimer = null; }
  }
  let pollFailures = 0;
  async function poll() {
    const job = state.job; if (!job) return;
    const id = job.id;
    try {
      const s = await api('/api/status/' + encodeURIComponent(id));
      if (!state.job || state.job.id !== id) return;
      pollFailures = 0;
      job.status = s.status;
      job.logs = s.logs || [];
      job.queue = s.queue || null;
      job.partial = s.partial || null;
      job.clips = (s.result && Array.isArray(s.result.clips)) ? s.result.clips : [];
      job.connLost = false;
      onJobUpdate();
      if (s.status === 'completed' || s.status === 'failed') { clearInterval(state.tickTimer); state.tickTimer = null; return; }
    } catch (e) {
      if (!state.job || state.job.id !== id) return;
      if (e.status === 404) {
        job.status = 'expired';
        updateHistory(id, { status: 'expired' });
        renderJob();
        clearInterval(state.tickTimer); state.tickTimer = null;
        return;
      }
      pollFailures++;
      job.connLost = pollFailures >= 2;
      renderJob();
    }
    state.pollTimer = setTimeout(poll, pollFailures ? Math.min(15000, 2000 * 2 ** pollFailures) : 2000);
  }
  function onJobUpdate() {
    const job = state.job;
    const scores = job.clips.map((c) => Number(c.predicted_score)).filter(Number.isFinite);
    const best = scores.length ? Math.max(...scores) : null;
    const wasDone = (state.history.find((j) => j.id === job.id) || {}).status === 'completed';
    updateHistory(job.id, { status: job.status, clipCount: job.clips.length, bestScore: best });
    if (job.status === 'completed' && !wasDone) {
      if (document.hidden) document.title = '✓ הקליפים מוכנים — ShortCut';
      toast(`מוכן! ${job.clips.length} קליפים`);
    }
    renderJob();
  }

  function renderClock() {
    const job = state.job; if (!job) return;
    if (!job.knownStart) { $('#progTime').textContent = ''; return; }
    const end = (job.status === 'completed' || job.status === 'failed' || job.status === 'expired') && job.finishedAt ? job.finishedAt : Date.now();
    $('#progTime').textContent = fmtTime((end - job.createdAt) / 1000);
  }

  function renderJob() {
    const job = state.job; if (!job) return;
    if ((job.status === 'completed' || job.status === 'failed') && !job.finishedAt) job.finishedAt = Date.now();
    // header
    $('#jobEyebrow').textContent = job.sourceType === 'file' ? 'קובץ' : job.sourceType === 'url' ? 'קישור' : 'עבודה';
    $('#jobTitle').textContent = (job.sourceType === 'file' ? job.source : shortSource(job)) || ('עבודה ' + String(job.id).slice(0, 8));
    $('#jobTitle').setAttribute('dir', 'auto');
    const link = $('#jobSrcLink');
    if (job.sourceType === 'url' && job.sourceUrl) { link.hidden = false; link.href = job.sourceUrl; link.textContent = 'פתח את הסרטון המקורי ↗'; } else link.hidden = true;

    // progress
    const p = parseProgress(job);
    const done = job.status === 'completed', failed = job.status === 'failed', expired = job.status === 'expired';
    const bar = $('#progBar');
    bar.className = 'bar' + (done ? ' done' : '') + (failed || expired ? ' failed' : '');
    bar.firstElementChild.style.width = (failed || expired ? 100 : Math.max(3, p.pct)) + '%';
    $('#progSpinner').hidden = done || failed || expired;
    let title, sub = '';
    if (done) { title = `מוכן — ${job.clips.length} קליפים`; sub = 'אפשר לצפות, להוריד ולהעתיק טקסטים'; }
    else if (failed) { title = 'העבודה נכשלה'; sub = 'פרטים בלוג למטה'; }
    else if (expired) { title = 'העבודה לא נמצאת בשרת'; sub = 'כנראה שעבר זמן השמירה, או שהשרת אותחל ונמחקו הקבצים'; }
    else if (job.status === 'queued' || p.stage === 'queued') {
      title = 'ממתין בתור';
      if (job.queue && job.queue.position) sub = `מקום ${job.queue.position} בתור` + (job.queue.eta_seconds ? ` · בערך ${Math.max(1, Math.round(job.queue.eta_seconds / 60))} דק'` : '');
      else sub = 'העבודה תתחיל עוד רגע';
    } else {
      title = { download: 'מוריד את הסרטון', transcribe: 'מתמלל את הדיבור', analyze: 'ה-AI מחפש את הרגעים החזקים', render: 'חותך ומעבד קליפים' }[p.stage] || 'עובד…';
      if (p.stage === 'render' && p.total) sub = `${p.ready} מתוך ${p.total} קליפים מוכנים`;
      else sub = { download: 'זה תלוי באורך ובאיכות הסרטון', transcribe: 'תמלול מילה-במילה עם חותמות זמן', analyze: 'מדרג כל קטע לפי פוטנציאל ויראלי' }[p.stage] || '';
      sub += (sub ? ' · ' : '') + 'אפשר להשאיר את הדף פתוח ברקע';
    }
    if (job.connLost) sub = 'החיבור לשרת נותק, מנסה שוב…';
    $('#progTitle').textContent = title;
    $('#progSub').textContent = sub;
    renderClock();

    const st = $('#stages'); st.innerHTML = '';
    STAGES.forEach((s, i) => {
      const cls = done || i < p.idx ? 'done' : (!failed && !expired && i === p.idx ? 'active' : '');
      st.append(h('div', { class: 'stage ' + cls }, h('span', { class: 'ic' }, cls === 'done' ? svg(ICON.check, { sw: 3 }) : ''), s.label));
    });

    const err = $('#jobError'); err.innerHTML = '';
    if (failed) {
      const reason = failureReason(job.logs);
      err.append(h('div', { class: 'banner', style: { margin: '14px 0 0', maxWidth: 'none' } }, svg(ICON.alert),
        h('div', { class: 'grow' }, h('b', {}, 'מה קרה: '), reason,
          h('div', { class: 'actions' }, h('button', { class: 'btn btn-sm', type: 'button', onclick: () => retryJob(job) }, 'נסה שוב עם אותו מקור')))));
    }

    const logs = $('#logs');
    const nearBottom = logs.scrollHeight - logs.scrollTop - logs.clientHeight < 40;
    logs.textContent = (job.logs || []).join('\n') || '(הלוג ריק עדיין)';
    if (nearBottom) logs.scrollTop = logs.scrollHeight;

    renderClips();
  }
  function failureReason(logs) {
    const text = (logs || []).join('\n');
    const rules = [
      [/Sign in to confirm|not a bot|cookies are no longer valid/i, 'YouTube חסם את ההורדה (בדיקת בוט). נסה שוב מאוחר יותר, הוסף YOUTUBE_COOKIES ב-.env של השרת, או העלה את הקובץ ישירות.'],
      [/Private video|Video unavailable|This video is unavailable|members-only|age-restricted|confirm your age/i, 'הסרטון פרטי, חסום או לא זמין. נסה סרטון אחר או העלה קובץ.'],
      [/API key not valid|API_KEY_INVALID/i, 'מפתח Gemini לא תקין. בדוק אותו בהגדרות.'],
      [/RESOURCE_EXHAUSTED|exceeded your current quota/i, 'נגמרה המכסה של Gemini לזמן הזה. נסה שוב בעוד כמה דקות.'],
      [/No space left on device/i, 'נגמר המקום בדיסק של השרת.'],
      [/ProxyError|ConnectError|ConnectTimeout|Connection refused|Name or service not known|Temporary failure in name resolution|Failed to resolve/i, 'השרת לא הצליח להתחבר לשירות חיצוני (הורדת מודל תמלול, הסרטון או ה-AI). ודא שלשרת יש חיבור לאינטרנט ונסה שוב.'],
      [/No clips could be rendered/i, 'לא הצלחתי לרנדר קליפים מהסרטון הזה.'],
      [/no speech|has no audio|Silent video/i, 'לא נמצא דיבור בסרטון. בלי דיבור צריך מפתח Gemini כדי לבחור רגעים לפי התמונה.'],
    ];
    for (const [re, he] of rules) if (re.test(text)) return he;
    const last = (logs || []).filter((l) => /❌|\w(Error|Exception):|failed/.test(l) && !/^\s*File "/.test(l)).slice(-1)[0];
    return last ? String(last).slice(0, 300) : 'שגיאה לא ידועה. פתח את הלוג המלא לפרטים.';
  }
  function retryJob(job) {
    goHome();
    if (job.sourceType === 'url' && job.sourceUrl) { setTab('url'); $('#urlInput').value = job.sourceUrl; $('#urlInput').focus(); }
    else { setTab('file'); toast('בחר שוב את הקובץ'); }
  }

  // ---------------------------------------------------------------- clips
  function clipKey(c, i) { return c.video_url || `${c.start}-${c.end}-${i}`; }
  function renderClips() {
    const job = state.job;
    const clips = (job.clips || []).map((c, i) => Object.assign({ _i: i }, c));
    const done = job.status === 'completed';
    const box = $('#clips');
    const bar = $('#resultBar');
    bar.hidden = !clips.length;

    // ranks always by score (1 = best)
    const byScore = clips.slice().sort((a, b) => (Number(b.predicted_score) || 0) - (Number(a.predicted_score) || 0));
    byScore.forEach((c, r) => { c._rank = r + 1; });
    const ordered = state.sortBy === 'time' ? clips.slice().sort((a, b) => (a.start || 0) - (b.start || 0)) : byScore;

    if (clips.length) {
      const scores = clips.map((c) => Number(c.predicted_score)).filter(Number.isFinite);
      const avg = scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : null;
      const totalSec = clips.reduce((a, c) => a + Math.max(0, (c.end || 0) - (c.start || 0)), 0);
      const stats = $('#resultStats'); stats.innerHTML = '';
      stats.append(h('span', { class: 'chip' }, h('b', {}, clips.length), ' קליפים'));
      if (scores.length) stats.append(h('span', { class: 'chip' }, 'הכי גבוה ', h('b', {}, Math.max(...scores))), h('span', { class: 'chip' }, 'ממוצע ', h('b', {}, avg)));
      if (totalSec) stats.append(h('span', { class: 'chip' }, 'סה"כ ', h('b', { class: 'ltr' }, fmtTime(totalSec))));
      $('#resultTitle').textContent = done ? 'הקליפים שלך' : 'קליפים ראשונים מוכנים';
      const zip = $('#zipBtn');
      zip.hidden = !done || job.demo;
      if (done && !job.demo) zip.href = absUrl(`/api/jobs/${encodeURIComponent(job.id)}/download-all`);
    }

    // build / reuse cards
    const wanted = new Set();
    ordered.forEach((c) => {
      const key = clipKey(c, c._i); wanted.add(key);
      const old = state.cards.get(key);
      if (!old || old.dataset.sig !== cardSig(c)) {
        const card = buildCard(c, job);
        if (old) old.replaceWith(card);
        state.cards.set(key, card);
      }
    });
    for (const [k, el] of state.cards) if (!wanted.has(k)) { el.remove(); state.cards.delete(k); }

    // order (move only when needed so playing videos keep playing)
    const want = ordered.map((c) => state.cards.get(clipKey(c, c._i)));
    const cur = Array.from(box.children).filter((el) => el.classList.contains('clip'));
    if (want.length !== cur.length || want.some((el, i) => el !== cur[i])) want.forEach((el) => box.append(el));

    // placeholders for clips still rendering
    $$('.skeleton', box).forEach((el) => el.remove());
    const p = parseProgress(job);
    if (!done && job.status !== 'failed' && job.status !== 'expired' && p.stage === 'render') {
      const missing = Math.max(1, (p.total || clips.length + 1) - clips.length);
      for (let i = 0; i < Math.min(missing, 6); i++) box.append(h('div', { class: 'skeleton' }, h('div', {}, h('div', { class: 'spinner' }), 'מעבד קליפ…')));
    }
    if (done && !clips.length) box.append(h('div', { class: 'empty skeleton', style: { aspectRatio: 'auto', gridColumn: '1/-1' } }, 'לא נמצאו קליפים בסרטון הזה.'));
  }
  function cardSig(c) {
    return [c.video_url, c._rank, c.predicted_score, c.video_title_for_youtube_short, c.viral_hook_text].join('|');
  }
  function buildCard(c, job) {
    const score = Number(c.predicted_score);
    const si = scoreInfo(score);
    const dur = Math.max(0, (c.end || 0) - (c.start || 0));
    const fmt = (job.options && job.options.format) || 'vertical';
    const title = c.video_title_for_youtube_short || c.title || `קליפ ${c._i + 1}`;
    const hook = c.viral_hook_text || '';
    const fileName = `clip-${String(c._rank).padStart(2, '0')}${Number.isFinite(score) ? '-score-' + score : ''}.mp4`;
    const dl = absUrl(c.download_url || c.video_url);

    const player = h('div', { class: 'player' + (fmt !== 'vertical' ? ' r-' + fmt : '') });
    if (c.video_url && !job.demo) {
      player.append(h('video', { src: absUrl(c.video_url) + '#t=0.1', controls: true, playsinline: true, preload: 'metadata' }));
    } else {
      player.append(h('div', { class: 'ph' }, h('div', {}, hook ? h('div', { class: 'hook-preview' }, hook) : 'תצוגה מקדימה', h('small', {}, job.demo ? 'במצב הדגמה אין וידאו אמיתי' : ''))));
    }
    player.append(h('span', { class: 'rank' + (c._rank === 1 ? ' gold' : '') }, '#' + c._rank));
    if (Number.isFinite(score)) player.append(h('span', { class: 'score-ring', style: { '--p': Math.max(0, Math.min(100, score)), '--c': si.c }, title: 'ציון ויראליות' }, h('b', {}, score)));

    const texts = h('div', { class: 'texts', hidden: true });
    const blocks = [
      ['כותרת ל-YouTube Shorts', c.video_title_for_youtube_short],
      ['תיאור ל-TikTok', c.video_description_for_tiktok],
      ['תיאור ל-Instagram', c.video_description_for_instagram],
      ['טקסט הוק', hook],
    ];
    blocks.forEach(([label, val]) => {
      if (!val) return;
      const b = h('button', { class: 'btn btn-ghost btn-sm', type: 'button', title: 'העתק' }, svg(ICON.copy), 'העתק');
      b.addEventListener('click', () => copyText(val, b));
      texts.append(h('div', { class: 'text-block' }, h('div', { class: 'hd' }, label, b), h('p', { dir: 'auto' }, val)));
    });
    const textsBtn = h('button', { class: 'btn btn-sm', type: 'button', 'aria-expanded': 'false' }, svg(ICON.text), 'טקסטים');
    textsBtn.addEventListener('click', () => {
      texts.hidden = !texts.hidden; textsBtn.setAttribute('aria-expanded', String(!texts.hidden));
    });
    const copyTitle = h('button', { class: 'btn btn-sm icon-btn', type: 'button', title: 'העתק כותרת', 'aria-label': 'העתק כותרת' }, svg(ICON.copy));
    copyTitle.addEventListener('click', () => copyText(title, copyTitle));

    const srcLink = sourceAt(job, c.start || 0);
    const card = h('article', { class: 'clip' + (c._rank === 1 && (job.clips || []).length > 1 ? ' top1' : '') },
      player,
      h('div', { class: 'clip-body' },
        Number.isFinite(score) ? h('span', { class: 'verdict', style: { '--c': si.c, color: si.c } }, si.label) : null,
        h('h4', { dir: 'auto' }, title),
        hook ? h('div', { class: 'hook-line', dir: 'auto' }, h('span', { class: 'l' }, 'הוק'), hook) : null,
        c.why ? h('div', { class: 'why', dir: 'auto' }, h('b', {}, 'למה זה עובד: '), c.why) : null,
        h('div', { class: 'meta' },
          h('span', {}, svg(ICON.clock), h('span', { class: 'ltr' }, fmtTime(dur))),
          h('span', {}, 'במקור ', h('span', { class: 'ltr' }, `${fmtTime(c.start)}–${fmtTime(c.end)}`)),
          srcLink ? h('a', { href: srcLink, target: '_blank', rel: 'noopener noreferrer' }, 'צפה במקור ↗') : null),
        h('div', { class: 'clip-actions' },
          dl && !job.demo
            ? h('a', { class: 'btn btn-primary btn-sm', href: dl, download: fileName }, svg(ICON.download), 'הורדה')
            : h('button', { class: 'btn btn-primary btn-sm', type: 'button', disabled: true }, svg(ICON.download), 'הורדה'),
          textsBtn, copyTitle),
        texts));
    card.dataset.sig = cardSig(c);
    return card;
  }

  // ---------------------------------------------------------------- demo mode
  let demoTimer = null;
  const DEMO_CLIPS = [
    { start: 312.4, end: 351.9, predicted_score: 94, viral_hook_text: 'הטעות שעלתה לי חצי מיליון 😳', video_title_for_youtube_short: 'הטעות הכי יקרה שעשיתי בעסק', why: 'וידוי אישי עם מספר מפתיע ותפנית ברורה בסוף', video_description_for_tiktok: 'הטעות שכמעט הרסה לי את העסק 👇 תכתבו "מדריך" ואשלח לכם את הצ\'קליסט #עסקים #יזמות', video_description_for_instagram: 'חצי מיליון שקל. זה המחיר של טעות אחת. שמרו את הסרטון 🔖 #יזמות #עסקים' },
    { start: 1204.0, end: 1239.6, predicted_score: 88, viral_hook_text: 'אף אחד לא מדבר על זה 🤫', video_title_for_youtube_short: 'הסוד שאף יועץ לא יגיד לכם', why: 'פתיחה סקרנית ותשובה קצרה וחדה שמזמינה תגובות', video_description_for_tiktok: 'הסוד שאף אחד לא מספר 🤫 #טיפים', video_description_for_instagram: 'שמרו לפעם הבאה 🔖' },
    { start: 2051.2, end: 2083.0, predicted_score: 81, viral_hook_text: '3 דברים שהייתי עושה אחרת', video_title_for_youtube_short: '3 דברים שהייתי עושה אחרת אם הייתי מתחיל היום', why: 'רשימה קצרה וברורה שקל לשתף', video_description_for_tiktok: 'מספר 2 הכי חשוב 👇', video_description_for_instagram: 'איזה מהם הכי הפתיע אתכם?' },
    { start: 640.5, end: 668.1, predicted_score: 73, viral_hook_text: 'זה שינה לי את כל הגישה 💡', video_title_for_youtube_short: 'המשפט ששינה לי את הגישה לכסף', why: 'ציטוט חזק, אבל ההקשר דורש מעט רקע', video_description_for_tiktok: 'מסכימים? 👇', video_description_for_instagram: 'תייגו מישהו שצריך לשמוע את זה' },
    { start: 2710.0, end: 2748.3, predicted_score: 61, viral_hook_text: 'שאלה מהקהל 🎤', video_title_for_youtube_short: 'שאלה מהקהל שתפסה אותי לא מוכן', why: 'רגע אותנטי, פחות הוק בפתיחה', video_description_for_tiktok: 'מה הייתם עונים? #שאלות', video_description_for_instagram: 'תשובה כנה לשאלה קשה' },
  ];
  const DEMO_SCRIPT = [
    [0, '📥 Downloading video from YouTube...'], [2, '✅ Download succeeded (default).'], [3, '🎙️  Transcribing video...'],
    [6, "   Detected language 'he'"], [7, '🤖  Analyzing with Gemini (2-pass: score → detail)...'], [10, `🔥 Found ${DEMO_CLIPS.length} clips!`],
    [12, '   ✅ Clip 1 ready'], [14, '   ✅ Clip 2 ready'], [16, '   ✅ Clip 3 ready'], [17, '   ✅ Clip 4 ready'], [18, '   ✅ Clip 5 ready'], [19, 'Process finished successfully.'],
  ];
  function startDemoJob(source, sourceType, sourceUrl) {
    const job = newJobRecord('demo-' + Math.random().toString(36).slice(2, 10), source, sourceType, sourceUrl);
    job.demo = true;
    addHistory(job);
    openJob(job.id);
  }
  function resumeDemo() {
    const job = state.job;
    const step = () => {
      const t = (Date.now() - job.createdAt) / 1000;
      job.logs = DEMO_SCRIPT.filter(([at]) => at <= t).map(([, l]) => l);
      const ready = job.logs.filter((l) => /Clip \d+ ready/.test(l)).length;
      job.clips = DEMO_CLIPS.slice(0, ready);
      job.status = t >= 19 ? 'completed' : t >= 0.5 ? 'processing' : 'queued';
      onJobUpdate();
      if (job.status === 'completed') { clearInterval(demoTimer); demoTimer = null; }
    };
    step();
    if (job.status !== 'completed') demoTimer = setInterval(step, 500);
  }

  // ---------------------------------------------------------------- routing / boot
  function route() {
    const m = /^#job=([\w-]+)$/.exec(location.hash);
    if (m) { if (!state.job || state.job.id !== m[1]) openJob(m[1]); }
    else if (!$('#jobView').hidden) goHome(false);
  }
  function boot() {
    bindOptions(); renderOptions(); bindSource();
    $('#brand').addEventListener('click', () => goHome());
    $('#newJobBtn').addEventListener('click', () => goHome());
    $('#settingsBtn').addEventListener('click', openSettings);
    $('#statusPill').addEventListener('click', () => (state.server.state === 'down' ? openSettings() : checkServer()));
    $('#historyBtn').addEventListener('click', openHistory);
    $('#recentAll').addEventListener('click', openHistory);
    $('#logsToggle').addEventListener('click', () => {
      const logs = $('#logs'); logs.hidden = !logs.hidden;
      $('#logsToggle').setAttribute('aria-expanded', String(!logs.hidden));
      $('#logsToggle').textContent = logs.hidden ? 'הצג לוג מלא' : 'הסתר לוג';
      if (!logs.hidden) logs.scrollTop = logs.scrollHeight;
    });
    $('#sortSeg').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-v]'); if (!b) return;
      state.sortBy = b.dataset.v;
      $$('#sortSeg button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      renderClips();
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && /מוכנים/.test(document.title)) document.title = 'ShortCut — קליפים ויראליים מסרטונים ארוכים';
    });
    window.addEventListener('popstate', route);
    renderRecent();
    checkServer();
    setInterval(() => { if (!state.demo && !document.hidden) checkServer(); }, 30000);
    route();
    if ($('#jobView').hidden) $('#urlInput').focus();
  }
  boot();
})();
