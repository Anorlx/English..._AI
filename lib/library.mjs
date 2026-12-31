import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { compareWords } from '../public/practice.mjs';
import { StudyError } from './errors.mjs';

const courseTitles = {
  cornwall: 'A Morning in Cornwall',
  demo: 'Small Steps, Better English',
};

const calendar = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' });

function validateCue(cue) {
  if (!cue || !Number.isFinite(cue.start) || !Number.isFinite(cue.end)
      || cue.start < 0 || cue.end <= cue.start || typeof cue.text !== 'string'
      || !cue.text.trim() || cue.text.length > 20000) {
    throw new StudyError('字幕缺少有效的时间或文字。');
  }
  return { start: cue.start, end: cue.end, text: cue.text };
}

function validateIndex(value, size) {
  if (!Number.isInteger(value) || value < 0 || value >= size) {
    throw new StudyError('这条练习没有对应的句子。');
  }
}

export function createLibrary() {
  const folder = process.env.BILI_ENGLISH_DATA_DIR || fileURLToPath(new URL('../.data/', import.meta.url));
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const filename = join(folder, 'study.sqlite');
  const db = new DatabaseSync(filename);
  chmodSync(filename, 0o600);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS lessons (
      id TEXT PRIMARY KEY, source TEXT NOT NULL, title TEXT NOT NULL, part INTEGER NOT NULL,
      track TEXT NOT NULL, label TEXT NOT NULL, lang TEXT NOT NULL, cues TEXT NOT NULL,
      total INTEGER NOT NULL, position INTEGER NOT NULL DEFAULT 0, touched INTEGER
    );
    CREATE TABLE IF NOT EXISTS practice (
      lesson TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
      idx INTEGER NOT NULL, answer TEXT NOT NULL DEFAULT '', checked INTEGER NOT NULL DEFAULT 0,
      errors INTEGER NOT NULL DEFAULT 0, saved INTEGER NOT NULL DEFAULT 0,
      spoken INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL,
      PRIMARY KEY (lesson,idx)
    );
    CREATE INDEX IF NOT EXISTS recent_lessons ON lessons(touched DESC);
    CREATE TABLE IF NOT EXISTS study_days (
      day TEXT NOT NULL, lesson TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
      idx INTEGER NOT NULL, written INTEGER NOT NULL, spoken INTEGER NOT NULL,
      PRIMARY KEY (day, lesson, idx)
    );
    CREATE TABLE IF NOT EXISTS preferences (
      key TEXT PRIMARY KEY, value INTEGER NOT NULL
    );
  `);

  const upsert = db.prepare(`INSERT INTO lessons
      (id,source,title,part,track,label,lang,cues,total) VALUES (?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET title = excluded.title, label = excluded.label`);
  const getLesson = db.prepare('SELECT * FROM lessons WHERE id=?');
  const records = db.prepare('SELECT idx, answer, checked, errors, saved, spoken FROM practice WHERE lesson=?');
  const setPosition = db.prepare('UPDATE lessons SET position=?, touched=? WHERE id=?');
  const markDay = db.prepare(`INSERT INTO study_days(day,lesson,idx,written,spoken)
    VALUES(?,?,?,?,?) ON CONFLICT(day,lesson,idx) DO UPDATE SET
    written=max(written,excluded.written), spoken=max(spoken,excluded.spoken)`);
  const dailyTotals = db.prepare(`SELECT COUNT(*) AS done,
    COALESCE(SUM(written),0) AS written, COALESCE(SUM(spoken),0) AS spoken
    FROM study_days WHERE day=?`);
  const dailyGoal = db.prepare("SELECT value FROM preferences WHERE key='dailyGoal'");
  const latest = db.prepare(`SELECT id,source,title,position,total,part,label
    FROM lessons WHERE touched IS NOT NULL ORDER BY touched DESC, rowid DESC LIMIT 3`);
  const reviewCount = db.prepare('SELECT COUNT(*) AS count FROM practice WHERE saved OR errors>0');
  const lessonSize = db.prepare('SELECT total FROM lessons WHERE id=?');
  const setSaved = db.prepare(`INSERT INTO practice(lesson,idx,updated,saved) VALUES(?,?,?,?)
    ON CONFLICT(lesson,idx) DO UPDATE SET saved=excluded.saved, updated=excluded.updated`);
  const setSpoken = db.prepare(`INSERT INTO practice(lesson,idx,updated,spoken) VALUES(?,?,?,1)
    ON CONFLICT(lesson,idx) DO UPDATE SET spoken=1, updated=excluded.updated`);
  const setAnswer = db.prepare(`INSERT INTO practice(lesson,idx,updated,answer,checked,errors) VALUES(?,?,?,?,?,?)
    ON CONFLICT(lesson,idx) DO UPDATE SET answer=excluded.answer, checked=excluded.checked,
      errors=CASE WHEN excluded.checked=1 THEN excluded.errors ELSE practice.errors END, updated=excluded.updated`);

  function lookup(id) {
    const row = typeof id === 'string' && getLesson.get(id);
    if (!row) throw new StudyError('本机找不到这份学习记录。', 404);
    return row;
  }

  function register(body, session) {
    const source = session ? session.params.bvid : body.course;
    if (!session && (typeof source !== 'string' || !Object.hasOwn(courseTitles, source))) {
      throw new StudyError('找不到练习素材。');
    }
    const title = session ? session.title : courseTitles[source];
    const part = session?.part || 1;
    if (!Array.isArray(body.cues) || !body.cues.length || body.cues.length > 30000) {
      throw new StudyError('请提供有效的练习字幕。');
    }
    const cues = JSON.stringify(body.cues.map(validateCue));
    const track = String(body.track || 'original');
    if (!/^(original|local|audio|excerpt|\d{1,5})$/.test(track)) throw new StudyError('字幕来源无效。');
    const label = String(body.label || '英文原文').slice(0, 150);
    const lang = String(body.lang || 'en').slice(0, 24);
    const id = createHash('sha256').update(JSON.stringify([source, part, session?.params.cid, track, lang]))
      .update(cues).digest('hex').slice(0, 32);
    upsert.run(id, source, title, part, track, label, lang, cues, body.cues.length);
    return { id, position: lookup(id).position, records: records.all(id) };
  }

  function restore(id) {
    const lesson = lookup(id);
    return { ...lesson, cues: JSON.parse(lesson.cues), records: records.all(id) };
  }

  function save({ id, position, updates = [] }) {
    const lesson = typeof id === 'string' && lessonSize.get(id);
    if (!lesson) throw new StudyError('本机找不到这份学习记录。', 404);
    validateIndex(position, lesson.total);
    if (!Array.isArray(updates) || updates.length > 3000) throw new StudyError('进度格式错误。');
    const now = Date.now();
    const day = calendar.format(now);
    let cues;
    db.exec('BEGIN IMMEDIATE');
    try {
      setPosition.run(position, now, id);
      for (const change of updates) {
        validateIndex(change?.idx, lesson.total);
        const args = [id, change.idx, now];
        if (typeof change.saved === 'boolean') setSaved.run(...args, Number(change.saved));
        const spoken = change.spoken === true;
        const checked = change.checked === true && typeof change.answer === 'string' && Boolean(change.answer.trim());
        if (spoken) setSpoken.run(...args);
        if (change.answer !== undefined) {
          if (typeof change.answer !== 'string' || change.answer.length > 2400) {
            throw new StudyError('听写答案过长。');
          }
          let distance = 0;
          if (checked) {
            cues ??= JSON.parse(lookup(id).cues);
            const reference = cues[change.idx].text;
            if (reference.length > 2500) throw new StudyError('本句过长，请换一份分段较短的字幕。');
            distance = compareWords(reference, change.answer).distance;
          }
          setAnswer.run(...args, change.answer, Number(checked), distance);
        }
        if (checked || spoken) markDay.run(day, id, change.idx, Number(checked), Number(spoken));
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    return { saved: true, overview: overview() };
  }

  function overview() {
    const day = calendar.format(Date.now());
    return {
      day,
      ...dailyTotals.get(day),
      goal: dailyGoal.get()?.value ?? 10,
      reviewCount: reviewCount.get().count,
      recent: latest.all(),
    };
  }

  function setGoal(goal) {
    if (![5, 10, 15, 20, 30].includes(goal)) throw new StudyError('请选择每天要练习的句数。');
    db.prepare(`INSERT INTO preferences(key,value) VALUES('dailyGoal',?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(goal);
    return overview();
  }

  function summary() {
    const lessons = db.prepare(`
      SELECT l.id, l.source, l.title, l.part, l.label, l.touched, l.total, l.position,
        COUNT(CASE WHEN p.checked OR p.spoken THEN 1 END) AS practised,
        COUNT(CASE WHEN p.errors > 0 THEN 1 END) AS mistakes
      FROM lessons l LEFT JOIN practice p ON l.id=p.lesson
      WHERE l.touched IS NOT NULL GROUP BY l.id ORDER BY l.touched DESC
    `).all();
    const review = db.prepare(`
      SELECT p.lesson, p.idx, p.saved, p.errors, l.title, l.part, l.source,
        json_extract(l.cues, '$[' || p.idx || '].text') AS text,
        json_extract(l.cues, '$[' || p.idx || '].start') AS start
      FROM practice p JOIN lessons l ON l.id=p.lesson
      WHERE p.saved OR p.errors>0 ORDER BY p.updated DESC
    `).all();
    return { lessons, review, overview: overview() };
  }
  return { register, restore, save, summary, overview, setGoal };
}
