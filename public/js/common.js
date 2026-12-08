/* Shared helpers: DOM, dialogs, toasts, progress, downloads, lazy library loading, settings. */
(() => {
  const $ = id => document.getElementById(id);

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function shuffle(array) {
    const copy = [...array];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function hash(value) {
    let h = 5381;
    for (let i = 0; i < value.length; i++) h = ((h << 5) + h + value.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36);
  }
  const questionId = q => hash(q.type + '|' + q.q);

  /* Validates and normalises a question from untrusted input (imports, editor, parser). */
  function cleanQuestion(raw) {
    if (!raw || typeof raw.q !== 'string' || !raw.q.trim()) return null;
    const base = {
      q: raw.q.trim().slice(0, 600),
      explanation: typeof raw.explanation === 'string' ? raw.explanation.slice(0, 600) : '',
      topic: typeof raw.topic === 'string' ? raw.topic.slice(0, 40) : '',
      source: typeof raw.source === 'string' ? raw.source.slice(0, 240) : ''
    };
    if (raw.type === 'mcq') {
      const choices = Array.isArray(raw.choices) ? raw.choices.map(c => String(c).trim().slice(0, 300)).filter(Boolean).slice(0, 6) : [];
      const answer = Number(raw.answer);
      if (choices.length < 2 || !Number.isInteger(answer) || answer < 0 || answer >= choices.length) return null;
      return { type: 'mcq', ...base, choices, answer };
    }
    if (raw.type === 'tf') {
      if (typeof raw.answer !== 'boolean') return null;
      return { type: 'tf', ...base, answer: raw.answer, correction: typeof raw.correction === 'string' ? raw.correction.slice(0, 400) : '' };
    }
    if (raw.type === 'id') {
      if (typeof raw.answer !== 'string' || !raw.answer.trim()) return null;
      const alt = Array.isArray(raw.alt) ? raw.alt.map(a => String(a).trim().slice(0, 200)).filter(Boolean).slice(0, 6) : [];
      return { type: 'id', ...base, answer: raw.answer.trim().slice(0, 200), alt };
    }
    return null;
  }

  function toast(message) {
    const node = el('div', 'toast', message);
    node.setAttribute('role', 'status');
    document.body.append(node);
    setTimeout(() => node.remove(), 3200);
  }

  /* ---------- dialogs ---------- */
  function modal({ title, body, actions = [], dismissable = true, wide = false }) {
    const back = el('div', 'modal-back');
    const box = el('div', 'modal' + (wide ? ' wide' : ''));
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    const heading = el('h3', 'modal-title', title || '');
    heading.id = 'modal-title-' + Date.now();
    box.setAttribute('aria-labelledby', heading.id);
    const content = el('div', 'modal-body');
    [].concat(body || []).forEach(node => content.append(node));
    const foot = el('div', 'modal-actions');
    const opener = document.activeElement;
    const handle = {
      root: back, content, foot,
      close() {
        back.remove();
        document.removeEventListener('keydown', onKey, true);
        if (opener && opener.focus) opener.focus();
      }
    };
    actions.forEach(({ label, kind = 's', onClick, keepOpen }) => {
      const button = el('button', kind, label);
      button.type = 'button';
      button.addEventListener('click', async () => {
        const result = onClick ? await onClick(handle) : undefined;
        if (!keepOpen && result !== false) handle.close();
      });
      foot.append(button);
    });
    function onKey(event) {
      if (event.key === 'Escape' && dismissable) { event.stopPropagation(); handle.cancel ? handle.cancel() : handle.close(); }
      if (event.key === 'Tab') {                       // keep focus inside the dialog
        const items = [...box.querySelectorAll('button:not(:disabled),input,select,textarea,[tabindex="0"]')];
        if (!items.length) return;
        const first = items[0], last = items[items.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }
    }
    document.addEventListener('keydown', onKey, true);
    if (dismissable) back.addEventListener('mousedown', event => { if (event.target === back) handle.cancel ? handle.cancel() : handle.close(); });
    box.append(heading, content, foot);
    back.append(box);
    document.body.append(back);
    const firstField = box.querySelector('input,textarea,select') || foot.querySelector('button.p') || foot.querySelector('button');
    if (firstField) firstField.focus();
    return handle;
  }

  function promptText({ title, label, value = '', confirmText = 'Save', maxLength = 60, placeholder = '' }) {
    return new Promise(resolve => {
      const field = el('input'); field.type = 'text'; field.value = value; field.maxLength = maxLength; field.placeholder = placeholder;
      field.id = 'prompt-field'; field.setAttribute('aria-label', label || title);
      const labelNode = el('label', 't', label || ''); labelNode.setAttribute('for', 'prompt-field');
      let done = false;
      const finish = result => { if (!done) { done = true; resolve(result); } };
      const dialog = modal({
        title, body: [labelNode, field],
        actions: [
          { label: 'Cancel', onClick: () => finish(null) },
          { label: confirmText, kind: 'p', onClick: () => { finish(field.value.trim()); } }
        ]
      });
      dialog.cancel = () => { finish(null); dialog.close(); };
      field.addEventListener('keydown', event => { if (event.key === 'Enter') { finish(field.value.trim()); dialog.close(); } });
      field.select();
    });
  }

  function confirmBox({ title, message, confirmText = 'Confirm', danger = false }) {
    return new Promise(resolve => {
      let done = false;
      const finish = result => { if (!done) { done = true; resolve(result); } };
      const dialog = modal({
        title, body: [el('p', 'modal-text', message)],
        actions: [
          { label: 'Cancel', onClick: () => finish(false) },
          { label: confirmText, kind: danger ? 'p danger' : 'p', onClick: () => finish(true) }
        ]
      });
      dialog.cancel = () => { finish(false); dialog.close(); };
    });
  }

  function progressDialog({ title, cancelText = 'Cancel' }) {
    const controller = new AbortController();
    const bar = el('div', 'bar'), fill = el('i');
    bar.setAttribute('role', 'progressbar'); bar.setAttribute('aria-valuemin', '0'); bar.setAttribute('aria-valuemax', '100');
    bar.append(fill);
    const status = el('p', 'modal-text', 'Starting…');
    status.setAttribute('aria-live', 'polite');
    const dialog = modal({
      title, body: [status, bar], dismissable: false,
      actions: [{ label: cancelText, keepOpen: true, onClick: handle => { controller.abort(); status.textContent = 'Cancelling…'; } }]
    });
    return {
      signal: controller.signal,
      update(done, total, message) {
        const percent = total ? Math.round(done / total * 100) : 0;
        fill.style.width = percent + '%';
        bar.setAttribute('aria-valuenow', String(percent));
        status.textContent = message || `${done} of ${total}`;
      },
      close: () => dialog.close()
    };
  }

  function download(filename, content, mime = 'text/plain') {
    const url = URL.createObjectURL(new Blob([content], { type: mime + ';charset=utf-8' }));
    const link = el('a'); link.href = url; link.download = filename;
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  /* ---------- lazy library loading (local /vendor copy first, CDN as fallback) ---------- */
  const CDN = 'https://cdnjs.cloudflare.com/ajax/libs/';
  const LIBS = {
    pdf: { global: 'pdfjsLib', sources: [
      { script: '/vendor/pdf.min.js', worker: '/vendor/pdf.worker.min.js' },
      { script: CDN + 'pdf.js/3.11.174/pdf.min.js', worker: CDN + 'pdf.js/3.11.174/pdf.worker.min.js' }] },
    mammoth: { global: 'mammoth', sources: [
      { script: '/vendor/mammoth.browser.min.js' }, { script: CDN + 'mammoth/1.6.0/mammoth.browser.min.js' }] },
    qr: { global: 'QRCode', sources: [
      { script: '/vendor/qrcode.min.js' }, { script: CDN + 'qrcodejs/1.0.0/qrcode.min.js' }] }
  };
  const loading = {};
  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const tag = document.createElement('script');
      tag.src = src; tag.onload = resolve; tag.onerror = () => { tag.remove(); reject(new Error('failed ' + src)); };
      document.head.append(tag);
    });
  }
  let vendorFiles = null;
  const vendorList = () => vendorFiles || (vendorFiles = fetch('/api/status').then(r => r.json()).then(s => s.vendor || []).catch(() => []));

  function loadLib(name) {
    const lib = LIBS[name];
    if (!lib) return Promise.reject(new Error('Unknown library ' + name));
    if (window[lib.global]) return Promise.resolve(lib.chosen || lib.sources[0]);
    if (!loading[name]) {
      loading[name] = (async () => {
        const available = await vendorList();
        for (const source of lib.sources) {
          if (source.script.startsWith('/vendor/') && !available.includes(source.script.slice(8))) continue;   // not installed locally
          try { await loadScript(source.script); if (window[lib.global]) { lib.chosen = source; return source; } } catch {}
        }
        throw new Error('Could not load the ' + name + ' library. Check your internet connection.');
      })().finally(() => { delete loading[name]; });
    }
    return loading[name];
  }

  /* ---------- remembered settings ---------- */
  const SETTINGS_KEY = 'quizmaker:settings:v1';
  const settings = {
    get() { try { return JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}'); } catch { return {}; } },
    set(values) { try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(values)); } catch {} }
  };

  window.QM = { $, el, shuffle, hash, questionId, cleanQuestion, toast, modal, promptText, confirmBox, progressDialog, download, loadLib, settings };
})();
