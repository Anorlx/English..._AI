import { execFile } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { access, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createInterface } from 'node:readline';
import { readSubtitleFile } from '../public/practice.mjs';
import { StudyError } from './errors.mjs';
import { recordingBytes } from './models.mjs';

const run = promisify(execFile);
const runtime = fileURLToPath(new URL('../.runtime/', import.meta.url));
const cachedCaptions = fileURLToPath(new URL('../.cache/subtitles/', import.meta.url));
const engine = process.env.BILI_ENGLISH_WHISPER_BIN || join(runtime, 'whisper.cpp/build/bin/whisper-cli');
const model = process.env.BILI_ENGLISH_WHISPER_MODEL || join(runtime, 'models/ggml-base.en-q5_1.bin');

async function convertAudio(input, output, signal) {
  if (process.platform === 'darwin') {
    await run('/usr/bin/afconvert', ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', input, output], { signal });
    return;
  }
  await run('ffmpeg', ['-nostdin', '-v', 'error', '-i', input, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', output], { signal });
}

async function downloadAudio(fetchAudio, video, destination, signal, report) {
  const controller = new AbortController();
  const downloadSignal = AbortSignal.any([signal, controller.signal]);
  let timer;
  function resetTimer() {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), 20000);
  }
  let received = 0;
  let expected = 0;
  let lastPercent = -1;
  const monitor = new Transform({
    transform(chunk, encoding, callback) {
      resetTimer();
      received += chunk.length;
      if (expected > 0) {
        const percent = Math.min(100, Math.floor(received / expected * 100));
        if (percent !== lastPercent) report('download', percent);
        lastPercent = percent;
      }
      callback(null, chunk);
    },
  });
  resetTimer();
  try {
    const response = await fetchAudio(video, downloadSignal);
    expected = Number(response.headers.get('content-length'));
    await pipeline(Readable.fromWeb(response.body), monitor, createWriteStream(destination), { signal: downloadSignal });
  } finally {
    clearTimeout(timer);
  }
}

async function runWhisper(wave, prefix, signal, report) {
  const job = run(engine, [
    '--model', model, '--file', wave, '--language', 'en',
    '--output-srt', '--output-file', prefix,
    '--max-len', '110', '--split-on-word', '--no-prints', '--threads', '6',
    ...(report ? ['--print-progress'] : []),
  ], { signal, maxBuffer: 4 * 1024 * 1024 });
  if (report) {
    const lines = createInterface({ input: job.child.stderr });
    lines.on('line', (line) => {
      const match = line.match(/progress\s*=\s*(\d+)%/);
      if (match) report('recognize', Number(match[1]));
    });
  }
  await job;
  const entries = readSubtitleFile(prefix + '.srt', await readFile(prefix + '.srt', 'utf8'))
    .filter((entry) => entry.to > entry.from && /[A-Za-z]/.test(entry.content)
      && !/^\s*(?:\[[^\]]+\]|\([^()]+\))\s*$/.test(entry.content));
  return entries;
}

export async function recognizeTake(encoded, signal) {
  const wav = recordingBytes(encoded);
  const work = await mkdtemp(join(tmpdir(), 'bili-english-take-'));
  try {
    const file = join(work, 'take.wav');
    await writeFile(file, wav, { mode: 0o600 });
    const rows = await runWhisper(file, join(work, 'take'), signal);
    if (!rows.length) throw new StudyError('没有识别出英文，请再读一遍。', 422);
    return { transcript: rows.map(({ content }) => content.trim()).join(' ') };
  } catch (error) {
    if (error instanceof StudyError) throw error;
    throw new StudyError('本机暂时无法识别这段录音，请检查语音引擎后重试。', 503);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

async function cachedEntries(path) {
  try {
    const entries = JSON.parse(await readFile(path, 'utf8'));
    return Array.isArray(entries) && entries.length ? entries : null;
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
}

export function createTranscriber(fetchAudio) {
  let queue = Promise.resolve();

  return async (video, signal, report = () => {}) => {
    const id = String(video.params.cid);
    if (!/^\d+$/.test(id)) throw new StudyError('找不到这一分集的音频。');
    const cache = join(cachedCaptions, id + (video.preview ? '.preview.en.json' : '.en.json'));
    // Already-transcribed lessons can start even when another video is processing.
    const cached = await cachedEntries(cache);
    if (cached) return cached;
    report('queued');
    const task = queue.then(async () => {
      signal.throwIfAborted();
      const previous = await cachedEntries(cache);
      if (previous) return previous;

      try {
        await Promise.all([access(engine), access(model)]);
      } catch {
        throw new StudyError('本机语音转写引擎尚未就绪。可以先播放视频。', 503);
      }

      await mkdir(cachedCaptions, { recursive: true, mode: 0o700 });
      const work = await mkdtemp(join(cachedCaptions, '.transcribe-'));
      try {
        const source = join(work, 'audio.m4a');
        const wave = join(work, 'audio.wav');
        const prefix = join(work, 'captions');
        report('download');
        await downloadAudio(fetchAudio, video, source, signal, report);
        report('convert');
        await convertAudio(source, wave, signal);
        report('recognize');
        const entries = await runWhisper(wave, prefix, signal, report);
        if (!entries.length) throw new StudyError('这段视频没有识别到可用于练习的英文语音。', 422);

        const result = join(work, 'captions.json');
        await writeFile(result, JSON.stringify(entries), { mode: 0o600 });
        await rename(result, cache);
        return entries;
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof StudyError) throw error;
        throw new StudyError('本机语音转写没有完成，请重新打开视频再试。', 502);
      } finally {
        await rm(work, { recursive: true, force: true });
      }
    });
    queue = task.catch(() => {});
    return task;
  };
}
