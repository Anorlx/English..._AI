// A check, a bookmark and a draft for the same sentence can arrive close together.
// Keep their order and retain unacknowledged writes across a reload of this tab.
export function createJournal(request, onError, onSaved) {
  const key = 'sentence-practice-pending';
  let lessonId;
  let timer;
  let writing;
  let pending = [];
  let failed = false;

  try {
    const stored = JSON.parse(sessionStorage.getItem(key) || '[]');
    if (Array.isArray(stored)) {
      pending = stored.filter(item => /^[a-f0-9]{32}$/.test(item?.id)
        && Number.isInteger(item.position) && Array.isArray(item.updates));
    }
  } catch {
    // Private windows may disallow session storage.
  }

  function remember() {
    try {
      if (pending.length) sessionStorage.setItem(key, JSON.stringify(pending));
      else sessionStorage.removeItem(key);
    } catch {}
  }

  async function drain() {
    while (pending.length) {
      const batch = pending[0];
      let result;
      try {
        result = await request('/api/lessons/save', batch, undefined, true);
      } catch (error) {
        if (error.status === 404) {
          pending.shift();
          remember();
          onError('原课程不存在，请重新打开素材。');
          continue;
        }
        failed = true;
        onError(error.message);
        return;
      }
      failed = false;
      pending.shift();
      remember();
      onSaved(result.overview);
    }
  }

  function flush() {
    clearTimeout(timer);
    if (writing) return writing;
    if (!pending.length) return Promise.resolve();
    writing = drain().finally(() => { writing = null; });
    return writing;
  }

  function update(position, change, immediate = false) {
    if (!lessonId) return;
    let batch = pending.at(-1);
    if (batch?.id !== lessonId || (writing && batch === pending[0]) || batch.updates.length >= 5) {
      batch = { id: lessonId, position, updates: [] };
      pending.push(batch);
    }
    batch.position = position;
    if (change) {
      const last = batch.updates.at(-1);
      if (last?.idx === change.idx && !last.checked && !change.checked) Object.assign(last, change);
      else batch.updates.push(change);
    }
    remember();
    clearTimeout(timer);
    if (immediate || failed) flush();
    else timer = setTimeout(flush, 300);
  }

  function detach() {
    lessonId = null;
    return flush();
  }

  async function getLibrary() {
    await flush();
    return request('/api/library');
  }

  async function getLesson(id) {
    await flush();
    return request('/api/lessons/' + id);
  }

  function attach(lesson) {
    lessonId = lesson.id;
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) flush();
  });
  window.addEventListener('pagehide', flush);
  window.addEventListener('online', flush);
  return { update, attach, detach, flush, getLibrary, getLesson };
}
