import { clockTime, compareWords, readSubtitleFile, segmentPlayer, subtitleSegments } from './practice.mjs';
import { startRecording, wavData } from './recording.mjs';
import { createJournal } from './journal.mjs';
import { createWorkspace, showRecords, icon } from './workspace.mjs';

const $ = (id) => document.getElementById(id);
const exampleVideo = 'https://www.bilibili.com/video/BV1FU4y1F7Px/';
// A short excerpt of the timed transcript from the original TED-Ed lesson.
// https://www.ted.com/talks/noah_charney_why_is_the_mona_lisa_so_famous?view=transcript
const exampleVideoCaptions = [
  { from: 25.897, to: 28.733, content: 'the door was locked and footsteps were approaching.' },
  { from: 34.197, to: 37.492, content: "It's arguably the world's most famous painting today." },
  { from: 37.492, to: 39.911, content: 'But how did it achieve its status?' },
];
const settingsKey = 'sentence-practice-settings';
const captionPreferenceKey = 'sentence-practice-show-caption';
const settingsNames = ['baseUrl', 'model', 'key', 'speechMode', 'speechModel', 'speechBaseUrl', 'speechKey'];
let settings = { baseUrl: '', model: '', key: '', speechMode: 'off', speechModel: '', speechBaseUrl: '', speechKey: '' };
try {
  Object.assign(settings, JSON.parse(localStorage.getItem(settingsKey) ?? '{}'), { key: '', speechKey: '' });
  $('show-caption').checked = localStorage.getItem(captionPreferenceKey) !== 'false';
} catch {
  // The webpage still works when browser storage is disabled.
}

const study = {
  mode: null, video: null, course: null, cues: [], index: -1, attempts: new Map(),
  activeTrack: '', imported: null, generated: null, extras: [], lessonId: null,
};
const workspace = createWorkspace({ request: json, onNavigate: changeSection, onResume: restoreLesson });
const journal = createJournal(json, showSaveError, (data) => {
  $('sync-notice').hidden = true;
  workspace.updateOverview(data);
});
let sourceRequest;
let trackRequest;
let dictationRequest;
let speechRequest;
let readingRequest;
let loginRequest;
let take;
let takeUrl;
let micPending = false;
let micRun = 0;
let stopMicrophone;
let micTimer;
let recordingClock;
let selectionVersion = 0;
let libraryData;
let libraryRequest = 0;
let reviewFilter = 'all';
let playhead = 0;
let readerTrigger;
let unregistered;

const media = () => study.mode === 'video' ? $('video') : $('demo-audio');
const currentCue = () => study.cues[study.index];
const captionOn = () => $('show-caption').checked;
const player = segmentPlayer(media, (playing) => {
  $('replay-label').textContent = playing ? '暂停本句' : '重听本句';
  $('replay').classList.toggle('playing', playing);
});

function message(id, text = '', error = false) {
  const element = $(id);
  element.textContent = text;
  element.hidden = !text;
  element.classList.toggle('error', error);
}

async function json(path, body, signal, keepalive = false) {
  let response;
  try {
    response = await fetch(path, body === undefined ? { signal } : {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal, keepalive,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error('无法连接本机服务，请检查「逐句英语」是否已启动。');
  }
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error || '请求失败，请重试。');
    error.status = response.status;
    throw error;
  }
  return result;
}

function showSaveError(detail) {
  $('sync-notice').hidden = false;
  message('save-message', '进度暂时未保存。' + detail, true);
}

function captionNotice(text = '', { login = false, importFile = false, retry = false } = {}) {
  $('caption-progress').hidden = true;
  $('caption-notice').hidden = !text;
  message('caption-status', text);
  $('login').hidden = !login;
  $('caption-import').hidden = !importFile;
  $('retry-captions').hidden = !retry;
  if (!study.cues.length) message('transcript-empty', text || '正在准备字幕…');
  renderReference();
}

function syncControls() {
  const hasCue = Boolean(currentCue());
  const listening = micPending || Boolean(stopMicrophone);
  $('previous').disabled = !hasCue || study.index === 0;
  $('next').disabled = !hasCue || study.index === study.cues.length - 1;
  $('replay').disabled = !hasCue || listening;
  $('audio-play').disabled = listening || !study.mode;
  $('show-caption').disabled = !hasCue;
  $('repeat').disabled = !hasCue;
  $('save-cue').disabled = !hasCue;
  $('answer').disabled = !hasCue;
  $('explain').disabled = !hasCue || Boolean(readingRequest);
  $('dictation-ai').disabled = !hasCue || Boolean(dictationRequest);
  $('check').disabled = !hasCue || !$('answer').value.trim();
  $('record').disabled = !hasCue || micPending;
  $('voice-ai').disabled = !hasCue || !take || listening || Boolean(speechRequest);
  $('local-review').disabled = $('voice-ai').disabled;
  $('record-label').textContent = micPending ? '准备中' : stopMicrophone ? '结束录音' : take ? '重新录音' : '开始录音';
  $('record').setAttribute('aria-pressed', String(Boolean(stopMicrophone)));
  $('clear-source').hidden = !$('video-url').value;
}

function renderReference() {
  const cue = currentCue();
  $('current-meta').hidden = !cue;
  $('position').textContent = cue ? '第 ' + (study.index + 1) + ' / ' + study.cues.length + ' 句' : '';
  $('clip-time').textContent = cue ? clockTime(cue.start) + ' – ' + clockTime(cue.end) : '';
  $('reference').hidden = !cue;
  $('reference').textContent = cue && captionOn() ? cue.text : '原文已隐藏，听完再核对';
  $('reference').classList.toggle('concealed', !captionOn());
  $('reference').lang = cue && captionOn() ? study.language : 'zh-CN';
  $('caption-switch-label').textContent = captionOn() ? '隐藏原文' : '显示原文';
  const saved = Boolean(study.attempts.get(study.index)?.saved);
  $('save-cue').setAttribute('aria-pressed', String(saved));
  $('save-cue').querySelector('span').textContent = saved ? '已收藏' : '收藏本句';
  $('save-cue').title = saved ? '从收藏移除' : '收藏到复习本';
  $('save-cue').setAttribute('aria-label', $('save-cue').title);
  markWaveform();
  const note = study.extras[study.index];
  $('lesson-note').hidden = !cue || !note || !captionOn();
  message('meaning', note?.zh);
  message('grammar', note?.note);
  updateVideoCaption();
}

function updateVideoCaption() {
  const video = $('video');
  const time = video.currentTime;
  const cue = currentCue();
  const visible = study.mode === 'video' && captionOn() && video.readyState >= 2
    && cue && time >= cue.start && time < cue.end;
  const screen = $('screen-caption');
  screen.hidden = !visible;
  if (visible && screen.textContent !== cue.text) screen.textContent = cue.text;
}

function markSelected(scroll = true) {
  const list = $('cue-list');
  list.querySelector('[aria-current="true"]')?.removeAttribute('aria-current');
  const row = list.children[study.index];
  if (!row) return;
  row.firstElementChild.setAttribute('aria-current', 'true');
  if (!scroll || row.hidden || list.hidden) return;
  if (row.offsetTop < list.scrollTop + 3 || row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight - 3) {
    list.scrollTop = Math.max(0, row.offsetTop - list.clientHeight * .35);
  }
}

function filterTranscript() {
  const search = $('cue-search');
  search.disabled = !captionOn() || !study.cues.length;
  $('toggle-search').disabled = search.disabled;
  const query = search.disabled ? '' : search.value.trim().toLowerCase();
  let shown = 0;
  const rows = $('cue-list').children;
  for (let index = 0; index < rows.length; index += 1) {
    const cue = study.cues[index];
    const matches = !query || cue.text.toLowerCase().includes(query) || clockTime(cue.start).includes(query);
    rows[index].hidden = !matches;
    if (matches) shown += 1;
  }
  const total = study.cues.length;
  $('cue-count').textContent = query ? shown + ' / ' + total + ' 句' : total + ' 句';
  $('cue-count').hidden = !total;
  $('cue-list').hidden = !shown;
  $('locate-cue').disabled = !currentCue();
  $('expand-transcript').disabled = !total && !$('transcript-dialog').open;
  $('mobile-reader').disabled = !total;
  const empty = total ? (shown ? '' : '没有匹配的句子，换个关键词试试。') : '正在准备字幕…';
  message('transcript-empty', empty);
}

function refreshMarker(index) {
  const row = $('cue-list').children[index];
  if (!row) return;
  const record = study.attempts.get(index);
  const flag = row.querySelector('.row-bookmark');
  flag.setAttribute('aria-pressed', String(Boolean(record?.saved)));
  flag.title = record?.saved ? '取消收藏' : '收藏本句';
  flag.setAttribute('aria-label', flag.title + ' · 第 ' + (index + 1) + ' 句');
  row.classList.toggle('has-error', Boolean(record?.errors));
  const completed = Boolean(record?.diff || record?.spoken);
  row.classList.toggle('finished', completed);
  const status = record?.errors ? '待复习' : completed ? '已练习' : '';
  const badge = row.querySelector('.cue-status');
  badge.hidden = !status;
  if (badge.title !== status) {
    badge.title = status;
    badge.setAttribute('aria-label', status);
    badge.replaceChildren(icon(record?.errors ? 'circle-alert' : 'circle-check'));
  }
}

function renderTimeline() {
  const fragment = document.createDocumentFragment();
  study.cues.forEach((cue, index) => {
    const item = document.createElement('li');
    const button = document.createElement('button');
    const time = document.createElement('time');
    const text = document.createElement('span');
    button.type = 'button';
    button.className = 'cue-row';
    button.dataset.index = index;
    time.textContent = clockTime(cue.start);
    text.textContent = captionOn() ? cue.text : '第 ' + (index + 1) + ' 句';
    if (captionOn()) text.lang = study.language;
    const level = document.createElement('i');
    level.className = 'level';
    level.setAttribute('aria-hidden', 'true');
    level.append(document.createElement('i'));
    const badge = document.createElement('i');
    badge.className = 'cue-status';
    badge.setAttribute('role', 'img');
    button.append(time, level, text, badge);
    const save = document.createElement('button');
    save.className = 'row-bookmark icon-button';
    save.type = 'button';
    save.dataset.save = index;
    save.append($('save-cue').querySelector('svg').cloneNode(true));
    item.append(button, save);
    fragment.append(item);
  });
  $('cue-list').replaceChildren(fragment);
  study.cues.forEach((_, index) => refreshMarker(index));
  filterTranscript();
  markSelected();
}

function attempt(index = study.index) {
  if (!study.attempts.has(index)) study.attempts.set(index, { answer: '', diff: null, feedback: '' });
  return study.attempts.get(index);
}

function saveProgress(change, immediate = false) {
  if (!currentCue()) return;
  if (unregistered && change) {
    const prior = unregistered.changes.get(change.idx);
    unregistered.changes.set(change.idx, { ...prior, ...change });
    return;
  }
  journal.update(study.index, change, immediate);
}

function toggleSave(idx) {
  if (!study.cues[idx]) return;
  const record = attempt(idx);
  record.saved = !record.saved;
  refreshMarker(idx);
  if (idx === study.index) renderReference();
  saveProgress({ idx, saved: record.saved }, true);
}

function renderDictation() {
  const work = study.attempts.get(study.index);
  const diff = work?.diff;
  const list = diff?.edits.map((edit) => {
    const row = document.createElement('li');
    if (edit.kind === 'missing') row.textContent = captionOn() ? '漏写 ' + edit.expected : '漏写 1 个词';
    if (edit.kind === 'extra') row.textContent = '多写 ' + edit.written;
    if (edit.kind === 'replace') row.textContent = captionOn() ? edit.written + ' → ' + edit.expected : '检查 ' + edit.written;
    return row;
  }) ?? [];
  const summary = diff?.distance ? '有 ' + diff.distance + ' 处需要核对，已加入复习本' : '单词全部写对了';
  message('dictation-status', diff ? summary : '', Boolean(diff?.distance));
  $('dictation-edits').replaceChildren(...list);
  $('dictation-edits').hidden = list.length === 0;
  const words = $('answer').value.trim().match(/\S+/g)?.length || 0;
  $('words').textContent = words ? words + ' 词' : '';
  message('dictation-feedback', work?.feedback);
  refreshMarker(study.index);
  syncControls();
}

function stopReview() {
  dictationRequest?.abort();
  dictationRequest = null;
  readingRequest?.abort();
  readingRequest = null;
}

function resetRecording() {
  micRun += 1;
  micPending = false;
  clearTimeout(micTimer);
  clearInterval(recordingClock);
  $('record-time').textContent = '最长 45 秒';
  stopMicrophone?.();
  stopMicrophone = null;
  speechRequest?.abort();
  speechRequest = null;
  take = null;
  $('take').pause();
  $('take').removeAttribute('src');
  $('take').load();
  $('take').hidden = true;
  if (takeUrl) URL.revokeObjectURL(takeUrl);
  takeUrl = null;
  message('voice-status');
  message('voice-feedback');
}

function showSelection(index, { scroll = true, seek = true } = {}) {
  if (!study.cues[index]) return;
  if (seek) player.stop();
  stopReview();
  resetRecording();
  study.index = index;
  $('answer').value = study.attempts.get(index)?.answer || '';
  if (seek) media().currentTime = currentCue().start;
  message('play-status');
  message('reading-feedback', study.attempts.get(index)?.explanation);
  renderReference();
  markSelected(scroll);
  renderDictation();
}

function selectCue(index) {
  if (!study.cues[index] || study.index === index) return;
  showSelection(index);
  saveProgress();
}

function clearCues() {
  selectionVersion += 1;
  if (unregistered) $('sync-notice').hidden = true;
  unregistered = null;
  journal.detach();
  player.stop();
  stopReview();
  resetRecording();
  study.cues = [];
  study.extras = [];
  study.lessonId = null;
  study.index = -1;
  study.attempts.clear();
  $('answer').value = '';
  $('cue-search').value = '';
  $('cue-list').scrollTop = 0;
  $('search-bar').hidden = true;
  $('toggle-search').setAttribute('aria-expanded', 'false');
  message('reading-feedback');
  renderReference();
  renderTimeline();
  renderDictation();
}

async function applyCues(cues, track, label, language, { snapshot, idx, extras = [] } = {}) {
  clearCues();
  const version = selectionVersion;
  if (!cues.length) return false;
  const dataset = { video: study.video?.id, course: study.course, track, label, lang: language, cues };
  let progress;
  try {
    await journal.flush();
    progress = snapshot || await json('/api/lessons/open', dataset);
  } catch (error) {
    if (version === selectionVersion) {
      unregistered = { dataset, changes: new Map() };
      showSaveError(error.message);
    }
  }
  if (version !== selectionVersion) return;
  study.cues = cues;
  study.language = language || 'en';
  study.extras = extras;
  study.lessonId = progress?.id;
  if (progress) {
    journal.attach(progress);
    for (const record of progress.records) {
      const diff = record.checked ? compareWords(cues[record.idx].text, record.answer) : null;
      study.attempts.set(record.idx, { ...record, diff });
    }
  }
  const position = idx ?? progress?.position ?? 0;
  const target = cues[position] ? position : 0;
  study.activeTrack = track;
  if (![...$('track').options].some((option) => option.value === track)) {
    $('track').add(new Option(label, track));
  }
  $('track').value = track;
  renderTimeline();
  showSelection(target, { seek: target > 0 || idx === 0 });
  if (idx !== undefined) saveProgress();
  return true;
}

async function replay() {
  if (!currentCue() || micPending || stopMicrophone) return;
  if (player.active) return player.stop();
  message('play-status');
  $('take').pause();
  saveProgress();
  try {
    await player.play(currentCue());
  } catch (error) {
    if (error.name !== 'AbortError') message('play-status', error.message || '暂时无法播放这一句。');
  }
}

function loadWaveform(levels) {
  $('waveform').replaceChildren(...levels.map((value) => {
    const bar = document.createElement('span');
    bar.className = 'wave-bar';
    bar.style.setProperty('--power', Math.max(0, Math.min(1, Number(value))));
    return bar;
  }));
}

function beginSource() {
  sourceRequest?.abort();
  trackRequest?.abort();
  const request = new AbortController();
  sourceRequest = request;
  $('open-video').disabled = true;
  $('video-part').disabled = true;
  $('track').disabled = true;
  message('play-status');
  return request;
}

function sourceReady(request) {
  if (sourceRequest !== request) return;
  $('open-video').disabled = false;
  $('video-part').disabled = false;
  $('track').disabled = !$('track').options.length;
  syncControls();
}

function changeMedia(video, course = null) {
  clearCues();
  $('workbench').classList.toggle('video-mode', Boolean(video));
  $('audio-timeline').hidden = Boolean(video);
  $('cue-list').classList.remove('playing-list');
  $('mask').checked = false;
  $('caption-mask').hidden = true;
  study.mode = video ? 'video' : 'course';
  study.course = course;
  study.video = video;
  study.imported = null;
  study.generated = null;
  study.activeTrack = '';
  $('track').replaceChildren();
  updatePlayButton();
  $('video').hidden = !video;
  $('media-details').hidden = !video;
  $('demo-screen').hidden = Boolean(video);
  const inactive = video ? $('demo-audio') : $('video');
  inactive.removeAttribute('src');
  inactive.load();
  captionNotice();
}

function setSourceField(url) {
  $('video-url').value = url;
  $('clear-source').hidden = !url;
}

async function openCourse(course, snapshot, idx) {
  const request = beginSource();
  message('source-status');
  try {
    const data = await json('/' + course + '.json', undefined, request.signal);
    if (request.signal.aborted) return;
    changeMedia(null, course);
    study.courseData = data;
    const coast = course === 'cornwall';
    $('demo-screen').classList.toggle('habits', !coast);
    $('course-tag').textContent = coast ? '旅行英语 · 英音' : '学习习惯 · 美音';
    $('course-name').textContent = coast ? 'A Morning in Cornwall' : 'Small Steps, Better English';

    $('track').add(new Option('英文原文', 'original'));
    setSourceField('');
    playhead = 0;
    loadWaveform(data.waveform);
    $('duration').textContent = clockTime(data.duration);
    const audio = $('demo-audio');
    audio.src = '/' + course + '.m4a';
    audio.playbackRate = Number($('speed').value);
    $('audio-range').max = data.duration;
    updateAudio();
    if (snapshot?.track === 'local') {
      study.imported = snapshot;
      await applyCues(snapshot.cues, 'local', snapshot.label, snapshot.lang, { snapshot, idx });
    } else {
      await applyCues(subtitleSegments(data.body), 'original', '英文原文', 'en', { snapshot, idx, extras: data.body });
    }
  } catch (error) {
    if (!request.signal.aborted) message('source-status', '短课未能载入。' + error.message, true);
  } finally {
    sourceReady(request);
  }
}

function options(select, entries, value, label) {
  select.replaceChildren(...entries.map((item) => new Option(label(item), value(item))));
}

async function loadTrack(index) {
  const video = study.video;
  const track = video?.tracks.find((item) => item.index === index);
  if (!track) return;
  trackRequest?.abort();
  const request = new AbortController();
  trackRequest = request;
  captionNotice('正在读取字幕…');
  try {
    const entries = await json('/api/video/' + video.id + '/subtitle/' + index, undefined, request.signal);
    if (request.signal.aborted) return;
    const lang = track.language.replace(/^ai-/, '') || 'en';
    const cues = subtitleSegments(entries, /^en(?:-|$)/i.test(lang));
    if (!cues.length) throw new Error('这条字幕轨没有有效的时间轴。');
    await applyCues(cues, String(index), track.label, lang);
    if (!request.signal.aborted) captionNotice();
    return true;
  } catch (error) {
    if (request.signal.aborted) return;
    $('track').value = study.activeTrack;
    captionNotice(error.message, { importFile: true, retry: true });
    return false;
  }
}

async function switchTrack(value) {
  trackRequest?.abort();
  if (value === 'original') {
    const rows = study.courseData.body;
    await applyCues(subtitleSegments(rows), value, '英文原文', 'en', { extras: rows });
  } else if (value === 'local' || value === 'audio' || value === 'excerpt') {
    const data = value === 'local' ? study.imported : study.generated;
    if (!data) return;
    await applyCues(data.cues, value, data.label, data.lang);
  } else {
    await loadTrack(Number(value));
    return;
  }
  captionNotice();
}

async function transcribeVideo(id, signal) {
  const response = await fetch('/api/video/' + id + '/transcript', {
    method: 'POST', body: '{}', signal,
    headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
  });
  if (!response.ok) throw new Error((await response.json()).error || '无法启动转写，请重试。');
  if (response.headers.get('content-type')?.includes('application/json')) return response.json();

  const stages = { queued: '等待本机转写', download: '正在读取视频音频', convert: '正在准备音频', recognize: '正在生成英文字幕' };
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  const progress = $('caption-progress');
  let buffer = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    signal.throwIfAborted();
    buffer += value;
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      if (!line) continue;
      const event = JSON.parse(line);
      if (event.entries) return event.entries;
      if (event.error) throw new Error(event.error);
      const stage = stages[event.phase];
      if (!stage) continue;
      const measured = Number.isFinite(event.percent);
      const text = measured ? stage + ' · ' + event.percent + '%' : stage + '…';
      message('caption-status', text);
      if (!study.cues.length) message('transcript-empty', '字幕准备好后就可以逐句练习。');
      progress.hidden = false;
      if (measured) progress.value = event.percent;
      else progress.removeAttribute('value');
    }
  }
  throw new Error('转写连接已中断，可以重新生成。');
}

async function generateCaptions(video) {
  if (!video) return;
  trackRequest?.abort();
  const request = new AbortController();
  trackRequest = request;
  captionNotice('本机正在转写英文字幕，可以先播放视频。');
  if (!study.activeTrack) $('track').value = '';
  try {
    const entries = await transcribeVideo(video.id, request.signal);
    if (request.signal.aborted || study.video !== video) return;
    const cues = subtitleSegments(entries, true);
    if (!cues.length) throw new Error('这段视频里没有识别到可练习的英文。');
    const label = '英文 · 本机转写';
    study.generated = { cues, label, lang: 'en' };
    await applyCues(cues, 'audio', label, 'en');
    if (!request.signal.aborted) captionNotice();
  } catch (error) {
    if (request.signal.aborted || study.video !== video) return;
    if (video.url === exampleVideo && !study.cues.length) {
      const cues = subtitleSegments(exampleVideoCaptions);
      study.generated = { cues, label: '示例节选', lang: 'en' };
      await applyCues(cues, 'excerpt', '示例节选', 'en');
      if (request.signal.aborted) return;
      media().currentTime = cues[0].start;
      captionNotice('完整字幕暂时无法生成。已载入 3 句示例字幕。', { login: video.captionState === 'login', retry: true });
    } else if (!study.cues.length && video.tracks.length) {
      await loadTrack(video.tracks[0].index);
    } else {
      captionNotice(error.message, { login: video.captionState === 'login', importFile: true, retry: true });
    }
  } finally {
    if (study.video === video) $('track').disabled = !$('track').options.length;
  }
}

async function openVideo(url, part, snapshot, idx) {
  const request = beginSource();
  message('source-status', '正在打开 B 站视频…');
  try {
    const data = await json('/api/video', { url, part }, request.signal);
    if (request.signal.aborted) return;
    changeMedia(data);
    const video = $('video');
    video.src = '/api/video/' + data.id + '/media';
    video.playbackRate = Number($('speed').value);
    $('media-title').textContent = data.title;
    $('original-video').href = data.url;
    setSourceField(data.url);
    $('part-label').hidden = data.parts.length < 2;
    options($('video-part'), data.parts, (item) => item.page, (item) => 'P' + item.page + ' ' + item.title);
    $('video-part').value = data.part;
    options($('track'), data.tracks, (item) => item.index, (item) => item.label);
    message('source-status', data.preview ? '当前视频只提供 B 站的试看片段。' : '');

    if (snapshot) {
      if (snapshot.track === 'local') study.imported = snapshot;
      if (['audio', 'excerpt'].includes(snapshot.track)) study.generated = snapshot;
      await applyCues(snapshot.cues, snapshot.track, snapshot.label, snapshot.lang, { snapshot, idx });
      return;
    }
    const english = data.tracks.find((track) => track.language === 'en')
      || data.tracks.find((track) => /^(?:ai-)?en(?:-|$)/i.test(track.language));
    if (english) {
      const loaded = await loadTrack(english.index);
      if (loaded !== false || request.signal.aborted || study.cues.length) return;
    }
    generateCaptions(data);
  } catch (error) {
    if (!request.signal.aborted) {
      message('source-status', error.message, true);
      if (study.video) $('video-part').value = study.video.part;
    }
  } finally {
    sourceReady(request);
  }
}

function openExampleVideo() {
  setSourceField(exampleVideo);
  return openVideo(exampleVideo);
}

function markWaveform() {
  const region = $('cue-window');
  const cue = currentCue();
  const duration = $('demo-audio').duration || study.courseData?.duration;
  region.hidden = study.mode !== 'course' || !cue || !duration || cue.start >= duration;
  if (region.hidden) return;
  region.style.left = (100 * cue.start / duration) + '%';
  region.style.width = (100 * (Math.min(cue.end, duration) - cue.start) / duration) + '%';
}

function updatePlayButton() {
  const active = !media().paused;
  $('audio-play').classList.toggle('playing', active);
  $('audio-play').title = active ? '暂停' : $('repeat').checked ? '循环播放本句' : '连续播放';
  $('audio-play').setAttribute('aria-label', $('audio-play').title);
}

function updateAudio() {
  if (study.mode !== 'course') return;
  const audio = $('demo-audio');
  const value = audio.currentTime || 0;
  const length = audio.duration || study.courseData?.duration || 1;
  const bars = $('waveform').children;
  const count = Math.round(value / length * bars.length);
  if (count !== playhead) {
    for (let i = Math.min(count, playhead); i < Math.max(count, playhead); i += 1) {
      bars[i]?.classList.toggle('played', i < count);
    }
    playhead = count;
  }
  $('audio-range').max = length;
  $('audio-range').value = value;
  $('audio-range').setAttribute('aria-valuetext', clockTime(value));
  $('now').textContent = clockTime(value);
  $('duration').textContent = clockTime(length);
  $('wave-control').style.setProperty('--progress', Math.min(100, 100 * value / length) + '%');
  updatePlayButton();
}

function followPlayback(event) {
  const source = event.target;
  if (media() !== source) return;
  if (source === $('demo-audio')) updateAudio();

  if (!player.active && (!source.paused || event.type === 'seeked') && !source.seeking && !micPending && !stopMicrophone) {
    const time = source.currentTime;
    const index = study.cues.findIndex((cue) => time >= cue.start && time < cue.end);
    if (index >= 0 && index !== study.index) {
      showSelection(index, { seek: false, scroll: $('follow').checked && !$('cue-search').value });
      saveProgress();
    }
  }
  updateVideoCaption();
}

function showSearch(open) {
  $('search-bar').hidden = !open;
  $('toggle-search').setAttribute('aria-expanded', String(open));
  if (open) $('cue-search').focus({ preventScroll: true });
  else {
    $('cue-search').value = '';
    filterTranscript();
    markSelected();
  }
}

function toggleReader(event) {
  const dialog = $('transcript-dialog');
  if (dialog.open) return dialog.close();
  readerTrigger = event.currentTarget;
  const position = $('cue-list').scrollTop;
  dialog.append($('transcript-panel'));
  $('expand-transcript').title = '收起阅读';
  $('expand-transcript').setAttribute('aria-label', '收起阅读');
  $('expand-transcript').setAttribute('aria-expanded', 'true');
  dialog.showModal();
  $('cue-list').scrollTop = position;
  $('expand-transcript').focus({ preventScroll: true });
}

function goToCurrent() {
  $('cue-search').value = '';
  filterTranscript();
  markSelected();
}

async function restoreLesson(id, idx) {
  const opened = sourceRequest;
  try {
    const snapshot = await journal.getLesson(id);
    if (opened !== sourceRequest) return;
    if (workspace.view !== 'practice') workspace.navigate('practice');
    if (id === study.lessonId) {
      if (idx !== undefined) selectCue(idx);
      goToCurrent();
    } else if (snapshot.source === 'demo' || snapshot.source === 'cornwall') {
      await openCourse(snapshot.source, snapshot, idx);
    } else {
      await openVideo(snapshot.source, snapshot.part, snapshot, idx);
    }
    if (idx !== undefined && study.lessonId === id) {
      chooseTab($('dictation-tab'));
      $('answer').focus({ preventScroll: true });
    }
  } catch (error) {
    if (workspace.view !== 'practice') message('library-content', error.message, true);
    else message('source-status', error.message, true);
  }
}

function renderLibrary() {
  const review = workspace.view === 'review';
  $('review-filter').hidden = !review;
  const items = review ? libraryData.review.filter((entry) => reviewFilter === 'all' || entry[reviewFilter]) : libraryData.lessons;
  for (const tab of $('review-filter').children) tab.setAttribute('aria-pressed', String(tab.dataset.filter === reviewFilter));
  showRecords($('library-content'), items, review, restoreLesson, clockTime, reviewFilter);
}

async function changeSection(view) {
  const loadId = ++libraryRequest;
  if (view === 'practice') {
    markSelected();
    return;
  }
  pauseForDialog();
  if (view === 'materials') return;
  $('library-title').textContent = view === 'review' ? '复习本' : '学习记录';
  $('review-filter').hidden = true;
  $('history-stats').hidden = view !== 'history';
  message('library-content', '正在读取学习记录…');
  try {
    const data = await journal.getLibrary();
    if (loadId !== libraryRequest) return;
    libraryData = data;
    workspace.updateOverview(data.overview);
    renderLibrary();
  } catch (error) {
    if (loadId === libraryRequest) message('library-content', error.message, true);
  }
}

function openSettings() {
  pauseForDialog();
  const form = $('settings-form');
  for (const name of settingsNames) {
    const field = form.elements.namedItem(name);
    if (field.type === 'password') {
      field.value = '';
      field.placeholder = settings[name] ? '已设置，留空沿用本次密钥' : name === 'key' ? '本机模型可留空' : '同一服务可沿用听写密钥';
    } else {
      field.value = settings[name];
    }
  }
  $('speech-settings').hidden = settings.speechMode === 'off';
  message('settings-status');
  $('settings-dialog').showModal();
}

function saveSettings(event) {
  event.preventDefault();
  const values = new FormData(event.currentTarget);
  const next = Object.fromEntries(settingsNames.map((name) => [name, String(values.get(name) ?? '').trim()]));
  if (Boolean(next.baseUrl) !== Boolean(next.model)) return message('settings-status', '请同时填写听写的 Base URL 和模型名称。', true);
  if (next.speechMode !== 'off' && (!next.speechModel || !(next.speechBaseUrl || next.baseUrl))) {
    return message('settings-status', '请为跟读填写语音模型名称和 API 地址。', true);
  }
  if (next.speechMode === 'transcribe' && !next.model) return message('settings-status', '转写完成后还需要听写模型来做文字纠错。', true);
  if (next.baseUrl === settings.baseUrl && next.model && !next.key) next.key = settings.key;
  if ((next.speechBaseUrl || next.baseUrl) === (settings.speechBaseUrl || settings.baseUrl)
      && next.speechModel && !next.speechKey) next.speechKey = settings.speechKey;
  settings = next;
  try {
    const { key, speechKey, ...publicSettings } = next;
    localStorage.setItem(settingsKey, JSON.stringify(publicSettings));
  } catch {
    // Settings are still usable in the current page.
  }
  $('settings-dialog').close();
}

function textProvider() {
  return { baseUrl: settings.baseUrl, key: settings.key, model: settings.model };
}

function checkAnswer() {
  if (!currentCue() || !$('answer').value.trim()) return;
  if (currentCue().text.length > 2500) return message('dictation-status', '这条字幕太长，请使用分句更短的字幕轨。', true);
  const work = attempt();
  work.diff = compareWords(currentCue().text, work.answer);
  work.errors = work.diff.distance;
  saveProgress({ idx: study.index, answer: work.answer, checked: true }, true);
  renderDictation();
}

async function requestExplanation() {
  if (!currentCue()) return;
  if (!settings.baseUrl || !settings.model) {
    openSettings();
    message('settings-status', '填写文本模型的 API 地址与名称，就可以请 AI 讲解这句话。');
    return;
  }
  const request = new AbortController();
  readingRequest = request;
  syncControls();
  message('reading-feedback', '正在分析这句话…');
  try {
    const result = await json('/api/explain', { provider: textProvider(), reference: currentCue().text }, request.signal);
    if (request.signal.aborted) return;
    attempt().explanation = result.feedback;
    message('reading-feedback', result.feedback);
  } catch (error) {
    if (!request.signal.aborted) message('reading-feedback', error.message, true);
  } finally {
    if (readingRequest === request) readingRequest = null;
    syncControls();
  }
}

async function requestDictation() {
  if (!currentCue()) return;
  if (!$('answer').value.trim()) {
    $('answer').focus();
    message('dictation-status', '先输入听到的英文，AI 会帮你核对拼写和语法。');
    return;
  }
  if (!settings.baseUrl || !settings.model) {
    openSettings();
    message('settings-status', '先填入你的听写模型 API，即可检查拼写和语法。');
    return;
  }
  const work = attempt();
  checkAnswer();
  const controller = new AbortController();
  dictationRequest = controller;
  syncControls();
  message('dictation-feedback', 'AI 正在检查听写。');
  try {
    const result = await json('/api/dictation', { provider: textProvider(), reference: currentCue().text, answer: work.answer }, controller.signal);
    if (!controller.signal.aborted) {
      work.feedback = result.feedback;
      renderDictation();
    }
  } catch (error) {
    if (!controller.signal.aborted) message('dictation-feedback', error.message, true);
  } finally {
    if (dictationRequest === controller) dictationRequest = null;
    syncControls();
  }
}

function finishRecording() {
  clearTimeout(micTimer);
  clearInterval(recordingClock);
  const stop = stopMicrophone;
  stopMicrophone = null;
  if (stop) {
    micPending = true;
    stop();
    syncControls();
  }
}

async function record() {
  if (stopMicrophone) return finishRecording();
  if (!currentCue() || micPending) return;
  player.stop();
  resetRecording();
  const run = micRun;
  micPending = true;
  syncControls();
  message('voice-status', '正在获取麦克风权限。');
  try {
    const stop = await startRecording((blob) => {
      if (run !== micRun) return;
      clearTimeout(micTimer);
      micPending = false;
      stopMicrophone = null;
      clearInterval(recordingClock);
      if (blob.size > 0) {
        attempt().spoken = true;
        refreshMarker(study.index);
        saveProgress({ idx: study.index, spoken: true }, true);
        take = blob;
        takeUrl = URL.createObjectURL(blob);
        $('take').src = takeUrl;
        $('take').hidden = false;
        $('record-time').textContent = '已录好';
        message('voice-status', '可以回听，或用本机语音识别核对读出的单词。');
      } else {
        message('voice-status', '这次没有录到声音，请重新录一遍。', true);
      }
      syncControls();
    });
    if (run !== micRun) return stop();
    stopMicrophone = stop;
    micPending = false;
    const start = Date.now();
    $('record-time').textContent = '00:00 / 00:45';
    recordingClock = setInterval(() => {
      $('record-time').textContent = clockTime((Date.now() - start) / 1000) + ' / 00:45';
    }, 250);
    micTimer = setTimeout(finishRecording, 45000);
    message('voice-status', '录音中，请读出这一句。');
  } catch (error) {
    if (run !== micRun) return;
    micPending = false;
    const detail = error.name === 'NotAllowedError' ? '麦克风权限未开启，请在浏览器地址栏旁允许麦克风。' : error.name === 'NotFoundError' ? '没有检测到麦克风。' : error.message;
    message('voice-status', detail, true);
  }
  syncControls();
}

async function requestSpeech(local) {
  const cue = currentCue();
  if (!take || !cue) return;
  if (!local && settings.speechMode === 'off') {
    openSettings();
    message('settings-status', '选择音频模型或语音转写，即可获取 AI 跟读反馈。');
    return;
  }
  const speechBase = settings.speechBaseUrl || settings.baseUrl;
  const speechKey = settings.speechKey || (speechBase.replace(/\/$/, '') === settings.baseUrl.replace(/\/$/, '') ? settings.key : '');
  const controller = new AbortController();
  speechRequest = controller;
  syncControls();
  message('voice-feedback', '正在分析录音。');
  try {
    const wav = await wavData(take);
    if (controller.signal.aborted) return;
    if (local) {
      const result = await json('/api/recognize', { wav }, controller.signal);
      if (controller.signal.aborted) return;
      const diff = compareWords(cue.text, result.transcript);
      const summary = diff.distance ? '识别文字和原句有 ' + diff.distance + ' 处差异。' : '识别到的单词与原句一致。';
      const details = diff.edits.map((edit) => {
        if (edit.kind === 'missing') return '未识别到 ' + edit.expected;
        if (edit.kind === 'extra') return '多识别到 ' + edit.written;
        return edit.written + ' → ' + edit.expected;
      });
      message('voice-feedback', [result.transcript, summary, ...details].join('\n'));
      return;
    }
    const result = await json('/api/speech', {
      mode: settings.speechMode,
      speech: { baseUrl: speechBase, key: speechKey, model: settings.speechModel },
      provider: textProvider(), reference: cue.text, wav,
    }, controller.signal);
    if (!controller.signal.aborted) {
      const transcript = result.transcript ? `识别到的英文：${result.transcript}\n\n` : '';
      message('voice-feedback', transcript + result.feedback);
    }
  } catch (error) {
    if (!controller.signal.aborted) message('voice-feedback', error.message, true);
  } finally {
    if (speechRequest === controller) speechRequest = null;
    syncControls();
  }
}

function connected(value) {
  $('header-login').hidden = value;
  $('logout').hidden = !value;
}

function pauseForDialog() {
  player.stop();
  $('take').pause();
  if (stopMicrophone) finishRecording();
  else if (micPending) resetRecording();
}

async function connectBilibili() {
  pauseForDialog();
  loginRequest?.abort();
  const request = new AbortController();
  loginRequest = request;
  if (!$('login-dialog').open) $('login-dialog').showModal();
  $('qr').hidden = true;
  $('refresh-login').hidden = true;
  message('login-status', '正在获取 B 站登录二维码。');
  try {
    const attempt = await json('/api/bili/login/start', {}, request.signal);
    $('qr').src = attempt.image;
    $('qr').hidden = false;
    message('login-status', '等待扫码。');
    while (!request.signal.aborted) {
      await new Promise((resolve) => setTimeout(resolve, 2700));
      if (request.signal.aborted) return;
      const result = await json('/api/bili/login/poll', { id: attempt.id }, request.signal);
      if (result.state === 'waiting') continue;
      if (result.state === 'confirm') message('login-status', '请在手机上确认连接。');
      if (result.state === 'expired') throw new Error('二维码已过期，请重新生成。');
      if (result.state === 'connected') {
        connected(true);
        $('login-dialog').close();
        if (study.video) await openVideo(study.video.url, study.video.part);
        return;
      }
    }
  } catch (error) {
    if (!request.signal.aborted) {
      $('qr').hidden = true;
      message('login-status', error.message, true);
      $('refresh-login').hidden = false;
    }
  }
}

$('source-form').addEventListener('submit', (event) => {
  event.preventDefault();
  if (workspace.view !== 'practice') workspace.navigate('practice');
  openVideo($('video-url').value.trim());
});
$('video-url').addEventListener('paste', (event) => {
  const input = event.clipboardData?.getData('text/plain').trim();
  if (!input) return;
  const standaloneId = /^(?:BV[\da-zA-Z]{10}|av\d+)$/;
  const videoLink = /(?:^|\s|https?:\/\/)(?:(?:(?:www|m)\.)?bilibili\.com\/video\/|b23\.tv\/|bili2233\.cn\/)/i;
  if (!standaloneId.test(input) && !videoLink.test(input)) return;
  event.preventDefault();
  $('video-url').value = input.slice(0, 2500);
  if (workspace.view !== 'practice') workspace.navigate('practice');
  openVideo($('video-url').value);
});
$('video-url').addEventListener('input', () => { $('clear-source').hidden = !$('video-url').value; });
$('clear-source').addEventListener('click', () => {
  setSourceField('');
  $('video-url').focus();
});
$('retry-save').addEventListener('click', async () => {
  if (!unregistered) return journal.flush();
  const pending = unregistered;
  $('retry-save').disabled = true;
  try {
    const progress = await json('/api/lessons/open', pending.dataset);
    if (pending !== unregistered) return;
    study.lessonId = progress.id;
    unregistered = null;
    journal.attach(progress);
    for (const record of progress.records) {
      const entry = { ...record, ...pending.changes.get(record.idx) };
      entry.diff = entry.checked ? compareWords(study.cues[entry.idx].text, entry.answer) : null;
      entry.errors = entry.diff?.distance ?? record.errors;
      study.attempts.set(entry.idx, entry);
    }
    for (const change of pending.changes.values()) saveProgress(change);
    saveProgress(undefined, true);
    $('answer').value = study.attempts.get(study.index)?.answer || '';
    renderReference();
    renderTimeline();
    renderDictation();
  } catch (error) {
    if (pending === unregistered) showSaveError(error.message);
  } finally {
    $('retry-save').disabled = false;
  }
});

$('review-filter').addEventListener('click', (event) => {
  if (!event.target.dataset.filter) return;
  reviewFilter = event.target.dataset.filter;
  renderLibrary();
});
$('shortcuts').addEventListener('click', () => {
  pauseForDialog();
  $('shortcut-dialog').showModal();
});
$('sidebar-settings').addEventListener('click', openSettings);
$('settings-dialog').addEventListener('close', () => {
  for (const field of $('settings-form').querySelectorAll('input[type=password]')) field.value = '';
});

for (const close of document.querySelectorAll('[data-close]')) {
  close.addEventListener('click', () => close.closest('dialog').close());
}
for (const [id, load] of [
  ['try-coast', () => openCourse('cornwall')],
  ['try-demo', () => openCourse('demo')],
  ['try-video', openExampleVideo],
]) {
  $(id).addEventListener('click', () => {
    workspace.navigate('practice');
    load();
  });
}
$('video-part').addEventListener('change', (event) => openVideo(study.video.url, Number(event.target.value)));
$('track').addEventListener('change', (event) => switchTrack(event.target.value));
$('pick-subtitle').addEventListener('click', () => $('subtitle-file').click());
$('caption-import').addEventListener('click', () => $('subtitle-file').click());
$('retry-captions').addEventListener('click', () => generateCaptions(study.video));
$('subtitle-file').addEventListener('change', async (event) => {
  const file = event.target.files[0];
  const source = sourceRequest;
  event.target.value = '';
  if (!file) return;
  try {
    if (file.size > 5 * 1024 * 1024) throw new Error('字幕文件超过 5 MB。');
    const entries = readSubtitleFile(file.name, await file.text());
    if (sourceRequest !== source) return;
    const english = !entries.slice(0, 8).some((entry) => /\p{Script=Han}/u.test(entry.content ?? ''));
    const cues = subtitleSegments(entries, english);
    if (!cues.length) throw new Error('找不到带有效时间的字幕，请检查文件格式。');
    study.imported = { cues, label: file.name, lang: english ? 'en' : 'zh-CN' };
    const track = $('track');
    track.querySelector('[value="local"]')?.remove();
    track.add(new Option(file.name, 'local'));
    track.disabled = false;
    await switchTrack('local');
  } catch (error) {
    captionNotice(error.message, { login: study.video?.captionState === 'login', importFile: true });
  }
});
$('save-cue').addEventListener('click', () => toggleSave(study.index));
$('cue-search').addEventListener('input', () => {
  filterTranscript();
  $('cue-list').scrollTop = 0;
});
$('cue-search').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') $('cue-list').querySelector('li:not([hidden]) .cue-row')?.click();
});
$('toggle-search').addEventListener('click', () => showSearch($('search-bar').hidden));
$('close-search').addEventListener('click', () => showSearch(false));
$('locate-cue').addEventListener('click', goToCurrent);
$('expand-transcript').addEventListener('click', toggleReader);
$('mobile-reader').addEventListener('click', toggleReader);
$('transcript-dialog').addEventListener('close', () => {
  const position = $('cue-list').scrollTop;
  $('workbench').append($('transcript-panel'));
  $('expand-transcript').title = '展开阅读';
  $('expand-transcript').setAttribute('aria-label', '展开阅读');
  $('expand-transcript').setAttribute('aria-expanded', 'false');
  $('cue-list').scrollTop = position;
  markSelected();
  readerTrigger?.focus({ preventScroll: true });
});
$('cue-list').addEventListener('click', (event) => {
  const save = event.target.closest('button[data-save]');
  if (save) return toggleSave(Number(save.dataset.save));
  const row = event.target.closest('button[data-index]');
  if (!row) return;
  selectCue(Number(row.dataset.index));
  if ($('transcript-dialog').open) $('transcript-dialog').close();
  replay();
});
$('show-caption').addEventListener('change', () => {
  try {
    localStorage.setItem(captionPreferenceKey, String(captionOn()));
  } catch {
    // The switch remains usable for the current page.
  }
  if (!captionOn()) showSearch(false);
  renderReference();
  renderTimeline();
  renderDictation();
});
$('previous').addEventListener('click', () => selectCue(study.index - 1));
$('next').addEventListener('click', () => selectCue(study.index + 1));
$('replay').addEventListener('click', replay);
$('repeat').addEventListener('change', (event) => {
  const enabled = event.target.checked;
  player.setRepeat(enabled);
  if (enabled && !media().paused && !player.active) replay();
  updatePlayButton();
});
$('follow').addEventListener('change', () => { if ($('follow').checked) goToCurrent(); });
$('speed').addEventListener('change', (event) => { media().playbackRate = Number(event.target.value); });
$('video').addEventListener('loadeddata', updateVideoCaption);
$('mask').addEventListener('change', () => { $('caption-mask').hidden = !$('mask').checked; });
$('video').addEventListener('error', () => {
  if (study.mode === 'video') message('source-status', '视频播放源暂时不可用，请重新打开这个链接或更换分集。', true);
});
for (const element of [$('video'), $('demo-audio')]) {
  element.addEventListener('timeupdate', followPlayback);
  element.addEventListener('seeked', followPlayback);
  element.addEventListener('play', () => {
    if (micPending || stopMicrophone) return element.pause();
    if (element !== media()) return;
    updatePlayButton();
    $('cue-list').classList.add('playing-list');
    $('take').pause();
    saveProgress();
  });
  element.addEventListener('pause', () => {
    if (element !== media()) return;
    updatePlayButton();
    $('cue-list').classList.remove('playing-list');
  });
}
for (const name of ['pause', 'play', 'loadedmetadata', 'ended']) {
  $('demo-audio').addEventListener(name, updateAudio);
}
$('audio-play').addEventListener('click', async () => {
  const audio = media();
  if (!audio.paused) return player.stop();
  if ($('repeat').checked && currentCue()) return replay();
  player.stop(false);
  try {
    await audio.play();
  } catch {
    message('play-status', '无法开始播放，请重新载入素材。', true);
  }
});
$('audio-mute').addEventListener('click', () => {
  const audio = $('demo-audio');
  audio.muted = !audio.muted;
  $('audio-mute').classList.toggle('muted', audio.muted);
  $('audio-mute').title = audio.muted ? '开启声音' : '静音';
  $('audio-mute').setAttribute('aria-label', $('audio-mute').title);
});
$('audio-range').addEventListener('input', (event) => {
  player.stop(false);
  $('demo-audio').currentTime = Number(event.target.value);
  updateAudio();
});
$('take').addEventListener('play', () => player.stop());
document.addEventListener('visibilitychange', async () => {
  if (document.hidden) return;
  await journal.flush();
  const overview = await json('/api/overview').catch(() => null);
  workspace.updateOverview(overview);
});

const tabs = [...document.querySelectorAll('[role="tab"]')];
function chooseTab(tab) {
  if (tab !== $('voice-tab') && stopMicrophone) finishRecording();
  if (tab !== $('voice-tab')) $('take').pause();
  for (const button of tabs) {
    const active = button === tab;
    button.tabIndex = active ? 0 : -1;
    button.setAttribute('aria-selected', String(active));
    $(button.dataset.tab).hidden = !active;
  }
}
for (const tab of tabs) {
  tab.addEventListener('click', () => chooseTab(tab));
  tab.addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    const delta = event.key === 'ArrowRight' ? 1 : -1;
    const next = tabs[(tabs.indexOf(tab) + delta + tabs.length) % tabs.length];
    chooseTab(next);
    next.focus();
  });
}
$('answer').addEventListener('input', (event) => {
  if (!currentCue()) return;
  if (!player.active) media().pause();
  stopReview();
  const answer = event.target.value;
  Object.assign(attempt(), { answer, diff: null, feedback: '' });
  saveProgress({ idx: study.index, answer, checked: false });
  renderDictation();
});
$('answer').addEventListener('keydown', (event) => {
  if (event.isComposing) return;
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    checkAnswer();
  }
  if (event.altKey && event.code === 'KeyR') {
    event.preventDefault();
    replay();
  }
});
document.addEventListener('keydown', (event) => {
  if (workspace.view !== 'practice') return;
  if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing || event.repeat) return;
  if (event.key === 'Escape' && !$('search-bar').hidden && !document.querySelector('dialog[open]')) {
    showSearch(false);
    return;
  }
  if (document.querySelector('dialog[open]') || event.target.closest('input,textarea,select,video,audio,[contenteditable]')) return;
  if (event.target.closest('button') && (event.code === 'Space' || event.target.closest('[role="tab"]'))) return;
  const action = { ArrowLeft: 'previous', ArrowRight: 'next', Space: 'replay', KeyL: 'repeat', KeyH: 'show-caption', Slash: 'toggle-search' }[event.code];
  if (action) {
    event.preventDefault();
    $(action).click();
  }
});
$('check').addEventListener('click', checkAnswer);
$('dictation-ai').addEventListener('click', requestDictation);
$('record').addEventListener('click', record);
$('local-review').addEventListener('click', () => requestSpeech(true));
$('voice-ai').addEventListener('click', () => requestSpeech(false));
$('explain').addEventListener('click', requestExplanation);
$('settings').addEventListener('click', openSettings);
$('close-settings').addEventListener('click', () => $('settings-dialog').close());
$('settings-form').addEventListener('submit', saveSettings);
$('speech-mode').addEventListener('change', (event) => { $('speech-settings').hidden = event.target.value === 'off'; });
$('login').addEventListener('click', connectBilibili);
$('header-login').addEventListener('click', connectBilibili);
$('refresh-login').addEventListener('click', connectBilibili);
$('close-login').addEventListener('click', () => $('login-dialog').close());
$('login-dialog').addEventListener('close', () => loginRequest?.abort());
$('logout').addEventListener('click', async () => {
  try {
    await json('/api/bili/logout', {});
    connected(false);
    if (study.video) await openVideo(study.video.url, study.video.part);
  } catch (error) {
    message('source-status', error.message, true);
  }
});
window.addEventListener('pagehide', () => {
  player.stop();
  stopReview();
  resetRecording();
  loginRequest?.abort();
});

async function start() {
  syncControls();
  if (!/Mac|iPhone|iPad/.test(navigator.platform)) $('enter-shortcut').textContent = 'Ctrl ↵';
  const entry = new URLSearchParams(location.search);
  const linkedVideo = entry.get('video');
  const auth = json('/api/bili/login').catch(() => null);
  await journal.flush();
  const stats = json('/api/overview').then((data) => {
    workspace.updateOverview(data);
    return data;
  }).catch(() => null);
  if (linkedVideo && /^(?:BV[\da-zA-Z]{10}|av\d+)$/.test(linkedVideo)) {
    setSourceField(linkedVideo);
    await openVideo(linkedVideo, Number(entry.get('p')) || undefined);
  } else if (entry.get('example') === 'video') {
    await openExampleVideo();
  } else if (entry.get('lesson') === 'demo' || entry.get('lesson') === 'cornwall') {
    await openCourse(entry.get('lesson'));
  } else {
    const overview = await stats;
    if (!sourceRequest && overview?.recent.length) await restoreLesson(overview.recent[0].id);
    if (!study.mode && (!$('open-video').disabled || !sourceRequest)) {
      const problem = $('source-status').textContent;
      await openCourse('cornwall');
      if (problem) message('source-status', problem, true);
    }
  }
  if (location.hash) workspace.readHash();
  const status = await auth;
  if (status) connected(status.connected);
  if (entry.get('login') === 'bili' && status && !status.connected && !loginRequest) connectBilibili();
}

start();
