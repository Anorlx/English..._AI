import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createBilibili, mediaResponse } from './lib/bilibili.mjs';
import { StudyError } from './lib/errors.mjs';
import { reviewDictation, reviewSpeech, explainSentence } from './lib/models.mjs';
import { createTranscriber, recognizeTake } from './lib/transcription.mjs';
import { createLibrary } from './lib/library.mjs';
import { servePage } from './lib/page.mjs';

const host = '127.0.0.1';
const port = Number(process.env.PORT ?? 47321);
const bili = createBilibili();
const transcribe = createTranscriber(bili.audio);
const library = createLibrary();
const assets = new Map([
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/app.mjs', ['app.mjs', 'text/javascript; charset=utf-8']],
  ['/journal.mjs', ['journal.mjs', 'text/javascript; charset=utf-8']],
  ['/workspace.mjs', ['workspace.mjs', 'text/javascript; charset=utf-8']],
  ['/icons.svg', ['icons.svg', 'image/svg+xml']],
  ['/sans.woff2', ['sans.woff2', 'font/woff2']],
  ['/serif.woff2', ['serif.woff2', 'font/woff2']],
  ['/italic.woff2', ['italic.woff2', 'font/woff2']],
  ['/font-licenses.txt', ['font-licenses.txt', 'text/plain; charset=utf-8']],
  ['/cornwall.png', ['cornwall.png', 'image/png']],
  ['/cornwall.json', ['cornwall.json', 'application/json; charset=utf-8']],
  ['/cornwall.m4a', ['cornwall.m4a', 'audio/mp4']],
  ['/practice.mjs', ['practice.mjs', 'text/javascript; charset=utf-8']],
  ['/recording.mjs', ['recording.mjs', 'text/javascript; charset=utf-8']],
  ['/demo.json', ['demo.json', 'application/json; charset=utf-8']],
  ['/demo.m4a', ['demo.m4a', 'audio/mp4']],
  ['/icon.png', ['icon.png', 'image/png']],
]);

function json(response, body, status = 200) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(body));
}

async function readJson(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] ?? '')) {
    throw new StudyError('请求必须使用 JSON。', 415);
  }
  const limit = request.url === '/api/lessons/open' ? 10 * 1024 * 1024 : 2250000;
  if (Number(request.headers['content-length']) > limit) throw new StudyError('请求内容太大。', 413);
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size <= limit) chunks.push(chunk);
  }
  if (size > limit) throw new StudyError('请求内容太大。', 413);
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (body === null || Array.isArray(body) || typeof body !== 'object') throw new Error();
    return body;
  } catch {
    throw new StudyError('请求里缺少有效的 JSON 数据。');
  }
}

async function staticFile(request, response, [file, type]) {
  const path = new URL(`./public/${file}`, import.meta.url);
  const { size } = await stat(path);
  let start = 0;
  let end = size - 1;
  let status = 200;
  const headers = { 'Content-Type': type, 'Cache-Control': 'no-cache', 'Accept-Ranges': 'bytes' };
  if (request.headers.range) {
    const range = request.headers.range.match(/^bytes=(\d*)-(\d*)$/);
    if (range && (range[1] || range[2])) {
      start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
      end = range[1] && range[2] ? Math.min(end, Number(range[2])) : end;
    }
    if (!range || !(range[1] || range[2]) || start >= size || end < start) {
      response.writeHead(416, { ...headers, 'Content-Range': `bytes */${size}` }).end();
      return;
    }
    status = 206;
    headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  }
  response.writeHead(status, { ...headers, 'Content-Length': end - start + 1 });
  if (request.method === 'HEAD') response.end();
  else await pipeline(createReadStream(path, { start, end }), response);
}

async function serveMedia(request, response, id, signal) {
  const range = request.headers.range;
  if (range && !/^bytes=(?:\d+-\d*|-\d+)$/.test(range)) throw new StudyError('无效的视频区间。', 416);
  const upstream = await mediaResponse(bili.video(id), range, signal);
  const headers = { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
  for (const key of ['content-range', 'content-length']) {
    if (upstream.headers.has(key)) headers[key] = upstream.headers.get(key);
  }
  response.writeHead(upstream.status, headers);
  await pipeline(Readable.fromWeb(upstream.body), response);
}

async function sendTranscript(response, video, signal) {
  response.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' });
  const report = (phase, percent) => {
    if (!signal.aborted) response.write(JSON.stringify({ phase, percent }) + '\n');
  };
  try {
    const entries = await transcribe(video, signal, report);
    if (!signal.aborted) response.end(JSON.stringify({ entries }) + '\n');
  } catch (error) {
    if (signal.aborted) return;
    const detail = error instanceof StudyError ? error.message : '生成字幕失败，请重试。';
    response.end(JSON.stringify({ error: detail }) + '\n');
  }
}

const server = createServer(async (request, response) => {
  const allowedHosts = [`${host}:${server.address().port}`, `localhost:${server.address().port}`];
  const origin = `http://${request.headers.host}`;
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  response.setHeader('Permissions-Policy', 'camera=(), microphone=(self)');
  response.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; media-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
  if (!allowedHosts.includes(request.headers.host)) return json(response, { error: '请通过本机网址访问。' }, 403);

  const controller = new AbortController();
  response.on('close', () => { if (!response.writableFinished) controller.abort(); });
  try {
    const { pathname } = new URL(request.url, origin);
    if (request.method === 'GET' || request.method === 'HEAD') {
      if (pathname === '/') return servePage(request, response);
      const asset = assets.get(pathname);
      if (asset) return await staticFile(request, response, asset);
    }
    if (request.method === 'GET') {
      if (pathname === '/api/bili/login') return json(response, { connected: bili.connected });
      if (pathname === '/api/library') return json(response, library.summary());
      if (pathname === '/api/overview') return json(response, library.overview());
      const lesson = pathname.match(/^\/api\/lessons\/([a-f0-9]{32})$/);
      if (lesson) return json(response, library.restore(lesson[1]));
      const video = pathname.match(/^\/api\/video\/([\da-f-]{36})\/(media|subtitle\/(\d+))$/);
      if (video?.[2] === 'media') return await serveMedia(request, response, video[1], controller.signal);
      if (video) return json(response, await bili.subtitle(video[1], Number(video[3])));
    }
    if (request.method === 'POST') {
      if ((request.headers.origin && request.headers.origin !== origin) || request.headers['sec-fetch-site'] === 'cross-site') {
        throw new StudyError('请求来源与此网页不一致。', 403);
      }
      const body = await readJson(request);
      if (pathname === '/api/goal') return json(response, library.setGoal(body.goal));
      if (pathname === '/api/lessons/open') {
        return json(response, library.register(body, body.video ? bili.video(body.video) : null));
      }
      if (pathname === '/api/lessons/save') return json(response, library.save(body));
      if (pathname === '/api/explain') return json(response, await explainSentence(body, controller.signal));
      if (pathname === '/api/recognize') return json(response, await recognizeTake(body.wav, controller.signal));
      if (pathname === '/api/video') {
        if (typeof body.url !== 'string' || body.url.length > 2500 || (body.part !== undefined && !Number.isSafeInteger(body.part))) {
          throw new StudyError('请检查视频链接和分集号。');
        }
        return json(response, await bili.open(body.url, body.part));
      }
      const transcript = pathname.match(/^\/api\/video\/([\da-f-]{36})\/transcript$/);
      if (transcript) {
        const session = bili.video(transcript[1]);
        if (request.headers.accept === 'application/x-ndjson') {
          return await sendTranscript(response, session, controller.signal);
        }
        return json(response, await transcribe(session, controller.signal));
      }
      if (pathname === '/api/dictation') return json(response, await reviewDictation(body, controller.signal));
      if (pathname === '/api/speech') return json(response, await reviewSpeech(body, controller.signal));
      if (pathname === '/api/bili/login/start') return json(response, await bili.startLogin());
      if (pathname === '/api/bili/login/poll') return json(response, await bili.pollLogin(body.id));
      if (pathname === '/api/bili/logout') {
        bili.logout();
        return json(response, { connected: false });
      }
    }
    json(response, { error: '找不到请求的内容。' }, 404);
  } catch (error) {
    if (response.destroyed) return;
    if (response.headersSent) return response.destroy();
    if (error instanceof StudyError) return json(response, { error: error.message }, error.status);
    json(response, { error: '本机服务暂时无法完成这个请求，请重试。' }, 500);
  }
});

server.listen(port, host, () => {
  console.log(`逐句英语已启动 http://${host}:${server.address().port}/`);
});
