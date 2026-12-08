/* Saved quizzes, in-progress quiz state, backups and optional Supabase cloud sync. */
(() => {
  const KEY = 'quizmaker:library:v1';
  const PROGRESS_KEY = 'quizmaker:progress:v1';
  const CLOUD_KEY = 'quizmaker:cloud-key:v1';
  const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback; } catch { return fallback; } };
  const write = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; } };

  const cloud = { available: false, enabled: false, locked: false, keyRequired: false, key: '' };
  let pushTimer = null;

  const cloudKey = () => { try { return localStorage.getItem(CLOUD_KEY) || ''; } catch { return ''; } };
  const cloudHeaders = () => {
    const key = cloudKey();
    return key ? { 'x-library-key': key } : {};
  };
  const notifyCloud = () => window.dispatchEvent(new Event('quiz-cloud-status'));
  const stamp = record => ({ ...record, updatedAt: Number(record.updatedAt) || Number(record.created) || Date.now() });

  function mergeLists(local, remote) {
    const map = new Map();
    for (const item of local) map.set(item.id, stamp(item));
    for (const item of remote) {
      if (!item || !item.id) continue;
      const current = map.get(item.id);
      if (!current || Number(stamp(item).updatedAt) > Number(current.updatedAt)) map.set(item.id, stamp(item));
    }
    return [...map.values()].sort((a, b) => (b.created || 0) - (a.created || 0));
  }

  async function pushCloud() {
    if (!cloud.enabled) return false;
    const response = await fetch('/api/library', {
      method: 'PUT',
      headers: { ...cloudHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ quizzes: QuizStore.all() })
    });
    if (response.status === 401) {
      cloud.locked = true;
      notifyCloud();
      throw new Error('The cloud sync key is not correct.');
    }
    if (!response.ok) throw new Error('Could not save to the cloud library.');
    return true;
  }

  async function pullCloud() {
    if (!cloud.enabled) return false;
    const response = await fetch('/api/library', { headers: cloudHeaders(), cache: 'no-store' });
    if (response.status === 401) {
      cloud.locked = true;
      notifyCloud();
      throw new Error('The cloud sync key is not correct.');
    }
    if (!response.ok) throw new Error('Could not read the cloud library.');
    const data = await response.json().catch(() => ({}));
    const remote = Array.isArray(data.quizzes) ? data.quizzes : [];
    const local = QuizStore.all();
    const merged = mergeLists(local, remote);
    write(KEY, merged);
    const fingerprint = list => JSON.stringify([...list].sort((a, b) => String(a.id).localeCompare(String(b.id))));
    if (fingerprint(merged) !== fingerprint(remote)) await pushCloud().catch(() => {});
    window.dispatchEvent(new Event('quiz-library-change'));
    notifyCloud();
    return true;
  }

  function schedulePush() {
    if (!cloud.enabled || cloud.locked) return;
    clearTimeout(pushTimer);
    pushTimer = setTimeout(() => { pushCloud().catch(() => {}); }, 700);
  }

  function initCloud() {
    fetch('/api/status').then(response => response.json()).then(status => {
      if (!status || !status.database) return;
      cloud.available = true;
      cloud.keyRequired = Boolean(status.libraryKeyRequired);
      const key = cloudKey();
      cloud.key = key;
      if (cloud.keyRequired && !key) {
        cloud.enabled = false;
        cloud.locked = true;
        notifyCloud();
        return;
      }
      cloud.enabled = true;
      cloud.locked = false;
      notifyCloud();
      pullCloud().catch(() => {});
    }).catch(() => {});
  }

  const QuizStore = {
    all() { const list = read(KEY, []); return Array.isArray(list) ? list : []; },
    get(id) { return this.all().find(x => x.id === id) || null; },
    save(list) {
      const saved = write(KEY, list);
      if (saved) schedulePush();
      return saved;
    },
    add(record) {
      const list = this.all();
      record.id = 'q' + Date.now() + Math.random().toString(16).slice(2, 6);
      record.updatedAt = Date.now();
      list.unshift(record);
      this.save(list);
      return record;
    },
    update(id, patch) { this.save(this.all().map(x => (x.id === id ? { ...x, ...patch, updatedAt: Date.now() } : x))); },
    remove(id) { this.save(this.all().filter(x => x.id !== id)); },

    /* Backup format: { format, version, exported, quizzes: [...] } */
    exportData(ids) {
      const quizzes = this.all().filter(x => !ids || ids.includes(x.id));
      return JSON.stringify({ format: 'quizmaker-backup', version: 1, exported: new Date().toISOString(), quizzes }, null, 2);
    },
    /* Merges quizzes from a backup file. Returns how many were added. */
    importData(raw) {
      const data = JSON.parse(raw);
      const incoming = Array.isArray(data) ? data : Array.isArray(data.quizzes) ? data.quizzes : data && data.qs ? [data] : [];
      const existing = this.all();
      const seen = new Set(existing.map(x => x.id));
      let added = 0;
      for (const item of incoming) {
        const qs = (Array.isArray(item.qs) ? item.qs : []).map(window.QM.cleanQuestion).filter(Boolean);
        if (!qs.length) continue;
        const record = {
          id: item.id && !seen.has(item.id) ? String(item.id) : 'q' + Date.now() + Math.random().toString(16).slice(2, 6),
          title: String(item.title || 'Imported quiz').slice(0, 60),
          created: Number(item.created) || Date.now(),
          updatedAt: Date.now(),
          count: qs.length, attempts: Number(item.attempts) || 0, best: Number(item.best) || 0,
          history: Array.isArray(item.history) ? item.history.slice(-20) : [],
          srs: item.srs && typeof item.srs === 'object' ? item.srs : {},
          qs
        };
        seen.add(record.id);
        existing.unshift(record);
        added++;
      }
      if (added) this.save(existing);
      return added;
    },

    /* Cloud sync (only active when the server has Supabase configured). */
    cloud,
    getCloudKey: cloudKey,
    syncCloud: pullCloud,
    async setCloudKey(key) {
      const value = String(key || '').trim();
      try { if (value) localStorage.setItem(CLOUD_KEY, value); else localStorage.removeItem(CLOUD_KEY); } catch {}
      cloud.key = value;
      if (!cloud.available) { notifyCloud(); return false; }
      if (cloud.keyRequired && !value) {
        cloud.enabled = false;
        cloud.locked = true;
        notifyCloud();
        return false;
      }
      cloud.enabled = true;
      cloud.locked = false;
      notifyCloud();
      await pullCloud();
      return true;
    }
  };

  /* Keeps the quiz you are taking so a refresh does not lose it. */
  const QuizProgress = {
    get() { const saved = read(PROGRESS_KEY, null); return saved && Array.isArray(saved.questions) ? saved : null; },
    set(state) { write(PROGRESS_KEY, state); },
    clear() { try { localStorage.removeItem(PROGRESS_KEY); } catch {} }
  };

  window.QuizStore = QuizStore;
  window.QuizProgress = QuizProgress;
  initCloud();
})();
