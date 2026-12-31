export function clockTime(seconds) {
  const value = Math.max(0, Math.floor(seconds));
  const minutes = String(Math.floor(value / 60)).padStart(2, '0');
  return `${minutes}:${String(value % 60).padStart(2, '0')}`;
}

function subtitleText(value) {
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return String(value ?? '')
    .replace(/<[^>\n]*>/g, '')
    .replace(/&(amp|lt|gt|quot|apos|nbsp|#39);/g, (_, name) => entities[name] ?? "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function seconds(value) {
  const fields = value.replace(',', '.').split(':').map(Number);
  return fields.reduce((total, field) => total * 60 + field, 0);
}

export function readSubtitleFile(name, text) {
  if (/\.json$/i.test(name)) {
    const result = JSON.parse(text.replace(/^\uFEFF/, ''));
    if (Array.isArray(result?.body)) return result.body;
    if (Array.isArray(result)) return result;
    throw new Error('这个 JSON 文件没有包含字幕时间和文字。');
  }

  return text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split(/\n[ \t]*\n/g)
    .flatMap((block) => {
      const lines = block.trim().split('\n');
      const timingIndex = lines.findIndex((line) => line.includes('-->'));
      if (timingIndex < 0 || /^(NOTE|STYLE|REGION)\b/.test(lines[0])) return [];
      const match = lines[timingIndex].trim().match(/^(\d{1,4}:\d{2}(?::\d{2})?[.,]\d{1,3})\s+-->\s+(\d{1,4}:\d{2}(?::\d{2})?[.,]\d{1,3})/);
      if (!match) return [];
      return [{ from: seconds(match[1]), to: seconds(match[2]), content: lines.slice(timingIndex + 1).join(' ') }];
    });
}

export function subtitleSegments(entries, mergeEnglish = false) {
  const cues = entries.flatMap((entry) => {
    const start = Number(entry?.from);
    const end = Number(entry?.to);
    const text = subtitleText(entry?.content);
    return Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end > start && text
      ? [{ start, end, text }]
      : [];
  }).sort((a, b) => a.start - b.start);

  const segments = [];
  for (const cue of cues) {
    const previous = segments.at(-1);
    if (previous?.start === cue.start && previous.end === cue.end && previous.text === cue.text) continue;
    const sentenceEnd = previous && /[.!?…]["'”’)]*$/.test(previous.text)
      && !/\b(?:Mr|Mrs|Ms|Dr|St|Prof|vs)\.$/i.test(previous.text);
    if (mergeEnglish && previous && !sentenceEnd && cue.start <= previous.end + 0.7
      && cue.start >= previous.end - 0.3 && cue.end - previous.start <= 15
      && previous.text.length + cue.text.length <= 180) {
      previous.text += ` ${cue.text}`;
      previous.end = Math.max(previous.end, cue.end);
    } else {
      segments.push(cue);
    }
  }
  return segments;
}

function words(sentence) {
  return sentence.match(/[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*/gu) ?? [];
}

function normalizedWord(word) {
  return word.normalize('NFKC').toLowerCase().replaceAll('’', "'");
}

export function compareWords(reference, answer) {
  const expected = words(reference);
  const written = words(answer);
  const target = expected.map(normalizedWord);
  const input = written.map(normalizedWord);
  const costs = Array.from({ length: target.length + 1 }, (_, row) =>
    new Uint16Array(input.length + 1).fill(row));
  for (let col = 0; col <= input.length; col += 1) costs[0][col] = col;
  for (let row = 1; row < costs.length; row += 1) {
    for (let col = 1; col <= input.length; col += 1) {
      const replacement = Number(target[row - 1] !== input[col - 1]);
      costs[row][col] = Math.min(costs[row - 1][col] + 1, costs[row][col - 1] + 1, costs[row - 1][col - 1] + replacement);
    }
  }

  let row = target.length;
  let col = input.length;
  const distance = costs[row][col];
  const edits = [];
  while (row > 0 || col > 0) {
    const different = target[row - 1] !== input[col - 1];
    if (row > 0 && col > 0 && costs[row][col] === costs[row - 1][col - 1] + Number(different)) {
      if (different) edits.push({ kind: 'replace', expected: expected[row - 1], written: written[col - 1] });
      row -= 1;
      col -= 1;
    } else if (row > 0 && costs[row][col] === costs[row - 1][col] + 1) {
      edits.push({ kind: 'missing', expected: expected[row - 1] });
      row -= 1;
    } else {
      edits.push({ kind: 'extra', written: written[col - 1] });
      col -= 1;
    }
  }
  return { distance, edits: edits.reverse() };
}

export function segmentPlayer(media, onChange) {
  let active = null;
  let frame;
  let repeat = false;

  function stop(pause = true) {
    const session = active;
    active = null;
    if (session) {
      cancelAnimationFrame(frame);
      for (const event of ['timeupdate', 'ended', 'pause']) {
        session.element.removeEventListener(event, observe);
      }
      onChange(false);
    }
    if (pause) media()?.pause();
  }

  function observe() {
    if (!active || active.element.seeking) return;
    const { element, start, end } = active;
    const limit = Number.isFinite(element.duration) ? Math.min(end, element.duration) : end;
    if (element.currentTime >= limit || element.ended) {
      if (repeat && limit > start) {
        element.currentTime = start;
        if (element.paused) element.play().catch(() => stop());
      } else {
        stop();
      }
    } else if (element.paused) {
      stop(false);
    }
  }

  function watchFrame() {
    observe();
    if (active) frame = requestAnimationFrame(watchFrame);
  }

  async function play(cue) {
    stop(false);
    const element = media();
    if (!element) throw new Error('请先打开视频或选择示例。');
    const session = { element, start: cue.start, end: cue.end };
    if (Number.isFinite(element.duration) && cue.start >= element.duration) {
      throw new Error('这句字幕的时间超出了视频长度，请检查字幕是否对应当前分集。');
    }
    element.currentTime = cue.start;
    active = session;
    onChange(true);
    try {
      await element.play();
      if (active !== session) return;
      for (const event of ['timeupdate', 'ended', 'pause']) element.addEventListener(event, observe);
      frame = requestAnimationFrame(watchFrame);
    } catch (error) {
      if (active !== session) return;
      stop();
      throw error;
    }
  }

  return {
    play,
    stop,
    get active() { return Boolean(active); },
    setRepeat(value) { repeat = value; },
  };
}
