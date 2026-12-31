const $ = (id) => document.getElementById(id);
const views = new Map([
  ['practice', '精听练习'],
  ['materials', '练习素材'],
  ['review', '复习本'],
  ['history', '学习记录'],
]);

export function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS(svg.namespaceURI, 'use');
  svg.classList.add('icon');
  svg.setAttribute('aria-hidden', 'true');
  use.setAttribute('href', '#i-' + name);
  svg.append(use);
  return svg;
}

function label(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function artwork(source) {
  const art = document.createElement('span');
  art.className = 'thumbnail';
  if (source === 'cornwall') art.classList.add('coast');
  else if (source === 'demo') art.classList.add('habit');
  else if (source === 'BV1FU4y1F7Px') art.classList.add('museum');
  else {
    art.classList.add('bili');
    art.append(icon('tv-minimal'));
  }
  return art;
}

function lessonTitle(item) {
  return item.title + (item.part > 1 ? ' · P' + item.part : '');
}

function historyRow(item, review, selectLesson, clockTime) {
  const button = document.createElement('button');
  button.className = 'lesson-link';
  const text = document.createElement('span');
  text.className = 'lesson-text';
  if (review) {
    const kind = [item.errors && '听写错句', item.saved && '已收藏'].filter(Boolean).join(' · ');
    text.append(label('strong', item.text), label('small', lessonTitle(item) + ' · ' + clockTime(item.start) + ' · ' + kind));
    button.append(icon(item.errors ? 'circle-alert' : 'bookmark'));
  } else {
    const date = new Date(item.touched).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' });
    const detail = [date, item.label, '已练 ' + item.practised + ' / ' + item.total + ' 句'].join(' · ');
    text.append(label('strong', lessonTitle(item)), label('small', detail));
    const bar = document.createElement('progress');
    bar.max = item.total;
    bar.value = item.practised;
    bar.setAttribute('aria-label', '已练句数');
    text.append(bar);
    button.append(artwork(item.source));
  }
  const action = label('span', review ? '去练习' : '继续第 ' + (item.position + 1) + ' 句');
  action.className = 'row-action';
  button.append(text, action, icon('chevron-right'));
  button.addEventListener('click', () => selectLesson(item.lesson || item.id, item.idx));
  return button;
}

export function showRecords(container, items, review, selectLesson, clockTime, filter) {
  const fragment = document.createDocumentFragment();
  if (!items.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    let title = '还没有学习记录';
    let subtitle = '从一段短课开始，随时回来接着练。';
    if (review) {
      title = filter === 'saved' ? '还没有收藏的句子' : filter === 'errors' ? '没有待复习的错句' : '复习本还是空的';
      subtitle = filter === 'errors' ? '新错句会自动加入，写对后就会移出。' : '练习时点一下书签，就能在这里重听那一句。';
    }
    const link = document.createElement('a');
    link.href = '#practice';
    link.textContent = '去精听练习';
    empty.append(icon(review ? 'bookmark' : 'headphones'), label('strong', title), label('p', subtitle), link);
    fragment.append(empty);
  }
  for (const item of items) fragment.append(historyRow(item, review, selectLesson, clockTime));
  container.replaceChildren(fragment);
}

export function createWorkspace({ request, onNavigate, onResume }) {
  let view = 'practice';
  let overview;
  let recentKey;
  let goalPending = false;
  const nav = $('navigation');
  const shell = $('app-shell');
  const collapsedKey = 'sentence-practice-sidebar';

  function setSidebar(collapsed) {
    shell.classList.toggle('compact-sidebar', collapsed);
    const button = $('toggle-sidebar');
    button.setAttribute('aria-expanded', String(!collapsed));
    button.title = collapsed ? '展开侧栏' : '收起侧栏';
    button.setAttribute('aria-label', button.title);
  }

  function updateOverview(data) {
    if (!data) return;
    overview = data;
    $('review-count').hidden = !data.reviewCount;
    $('review-count').textContent = data.reviewCount;
    $('nav-review').setAttribute('aria-label', data.reviewCount ? '复习本 ' + data.reviewCount + ' 句' : '复习本');
    const count = data.done + ' / ' + data.goal + ' 句';
    $('today-count').textContent = count;
    $('goal-link').setAttribute('aria-label', '今日练习 ' + count + '，查看学习记录');
    $('goal-heading').textContent = '今日已练 ' + count;
    $('goal-detail').textContent = '听写 ' + data.written + ' 句，跟读 ' + data.spoken + ' 句。同一句每天计一次。';
    if (!goalPending) $('daily-goal').value = String(data.goal);
    for (const ring of document.querySelectorAll('.goal-ring')) {
      ring.style.setProperty('--angle', Math.min(360, data.done * 360 / data.goal) + 'deg');
    }
    $('recents').hidden = !data.recent.length;
    const key = data.recent.map((item) => item.id).join(',');
    if (recentKey !== key) {
      const rows = data.recent.map((item) => {
        const button = document.createElement('button');
        button.className = 'recent-item';
        button.title = lessonTitle(item);
        const copy = document.createElement('span');
        copy.className = 'recent-text';
        copy.append(label('strong', lessonTitle(item)), document.createElement('small'));
        button.append(artwork(item.source), copy);
        button.addEventListener('click', () => onResume(item.id));
        return button;
      });
      $('recent-lessons').replaceChildren(...rows);
      recentKey = key;
    }
    data.recent.forEach((item, index) => {
      $('recent-lessons').children[index].querySelector('small').textContent =
        '第 ' + (item.position + 1) + ' / ' + item.total + ' 句';
    });
  }

  function render(next) {
    if (!views.has(next)) next = 'practice';
    view = next;
    for (const button of nav.children) {
      if (button.dataset.view === view) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    }
    $('practice-view').hidden = view !== 'practice';
    $('materials-view').hidden = view !== 'materials';
    $('library-view').hidden = !['review', 'history'].includes(view);
    $('view-title').textContent = views.get(view);
    document.title = '逐句英语 · ' + views.get(view);
    shell.dataset.section = view;
    window.scrollTo({ top: 0, behavior: 'instant' });
    onNavigate(view);
  }

  function navigate(next) {
    if (location.hash !== '#' + next) history.pushState(null, '', '#' + next);
    render(next);
  }

  function readHash() {
    render(location.hash.slice(1));
  }
  nav.addEventListener('click', (event) => {
    const action = event.target.closest('[data-view]');
    if (action) navigate(action.dataset.view);
  });
  $('goal-link').addEventListener('click', () => navigate('history'));
  $('daily-goal').addEventListener('change', async (event) => {
    if (goalPending) return;
    goalPending = true;
    const select = event.target;
    select.disabled = true;
    $('goal-status').hidden = true;
    try {
      const data = await request('/api/goal', { goal: Number(select.value) });
      updateOverview(data);
    } catch (error) {
      $('goal-status').textContent = error.message;
      $('goal-status').hidden = false;
      if (overview) select.value = String(overview.goal);
    } finally {
      select.disabled = false;
      goalPending = false;
    }
  });
  $('toggle-sidebar').addEventListener('click', () => {
    const collapsed = !shell.classList.contains('compact-sidebar');
    setSidebar(collapsed);
    try { localStorage.setItem(collapsedKey, String(collapsed)); } catch {}
  });
  try {
    const saved = localStorage.getItem(collapsedKey);
    setSidebar(saved === null ? matchMedia('(max-width: 1150px)').matches : saved === 'true');
  } catch {
    setSidebar(false);
  }
  window.addEventListener('hashchange', readHash);
  return { navigate, readHash, updateOverview, get view() { return view; } };
}
