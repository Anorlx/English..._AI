import { randomUUID } from 'node:crypto';
import QRCode from 'qrcode';
import { StudyError } from './errors.mjs';

const site = 'https://www.bilibili.com';
const api = 'https://api.bilibili.com';
const passport = 'https://passport.bilibili.com';
const loginOrigins = new Set([passport, 'https://account.bilibili.com']);
const headers = {
  Referer: `${site}/`,
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
};
const siteHosts = new Set(['www.bilibili.com', 'm.bilibili.com', 'bilibili.com']);
const shortHosts = new Set(['b23.tv', 'bili2233.cn']);
const videoPath = /^\/video\/(BV[\da-zA-Z]{10}|av\d+)\/?$/;
const trackHost = /(?:^|\.)hdslb\.com$/i;
const mediaHost = /(?:^|\.)(?:bilivideo\.(?:com|cn)|yirujs\.com)$|^upos-[\w-]+\.akamaized\.net$/i;

function httpsUrl(raw, hostPattern, base) {
  if (!raw) return null;
  try {
    const url = new URL(raw, base ?? site);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !hostPattern.test(url.hostname)) return null;
    url.protocol = 'https:';
    return url;
  } catch {
    return null;
  }
}

async function biliJson(origin, path, params = {}, cookie = '') {
  const url = new URL(path, origin);
  url.search = new URLSearchParams(params);
  let response;
  try {
    response = await fetch(url, {
      headers: cookie ? { ...headers, Cookie: cookie } : headers,
      redirect: 'error',
      signal: AbortSignal.timeout(11000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = await response.json();
    if (payload.code !== 0 || !payload.data) throw new StudyError(`B 站接口返回状态 ${payload.code ?? '未知'}。`, 502);
    return { data: payload.data, cookies: response.headers.getSetCookie() };
  } catch (error) {
    if (error instanceof StudyError) throw error;
    throw new StudyError('暂时连不上 B 站，请检查网络后重试。', 502);
  }
}

async function resolveVideo(input) {
  const text = String(input ?? '').trim();
  const link = text.match(/https?:\/\/[^\s<>]+/i)?.[0].replace(/[。，）】！？]+$/, '');
  let url;
  try {
    if (/^(BV[\da-zA-Z]{10}|av\d+)$/.test(text)) {
      url = new URL(`/video/${text}/`, site);
    } else {
      url = new URL(link ?? `https://${text}`);
    }
  } catch {
    throw new StudyError('请输入 B 站视频网址、b23.tv 分享链接或 BV 号。');
  }

  for (let hop = 0; shortHosts.has(url.hostname) && hop < 4; hop += 1) {
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port) break;
    url.protocol = 'https:';
    try {
      const response = await fetch(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(6500) });
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location || response.status < 300 || response.status >= 400) break;
      url = new URL(location, url);
    } catch {
      throw new StudyError('这个 B 站分享短链暂时无法打开，可以试试视频页的网址。', 502);
    }
  }

  const match = siteHosts.has(url.hostname) && !url.username && !url.password && !url.port
    && ['http:', 'https:'].includes(url.protocol) && url.pathname.match(videoPath);
  if (!match) throw new StudyError('请使用普通 B 站视频链接，例如 bilibili.com/video/BV…');
  const id = match[1];
  const p = Number(url.searchParams.get('p') ?? 1);
  return { ids: id.startsWith('BV') ? { bvid: id } : { aid: id.slice(2) }, part: Number.isSafeInteger(p) && p > 0 ? p : 1 };
}

function mediaUrls(values) {
  return values.flatMap((value) => {
    const url = httpsUrl(value, mediaHost);
    return url ? [url] : [];
  });
}

function readTracks(list) {
  if (!Array.isArray(list)) return [];
  return list.flatMap((item) => {
    const url = httpsUrl(item?.subtitle_url, trackHost);
    if (!url) return [];
    return [{ url, language: String(item.lan ?? ''), label: String(item.lan_doc || item.lan || '字幕') }];
  });
}

async function playerTracks(params, embedded, cookie) {
  for (const path of ['/x/player/wbi/v2', '/x/player/v2']) {
    try {
      const { data } = await biliJson(api, path, params, cookie);
      const tracks = readTracks(data.subtitle?.subtitles);
      if (tracks.length) return { tracks, state: 'ready' };
      if (!cookie && data.need_login_subtitle) {
        return embedded.length ? { tracks: embedded, state: 'ready' } : { tracks: [], state: 'login' };
      }
      if (path.endsWith('/player/v2')) {
        return { tracks: embedded, state: embedded.length ? 'ready' : 'empty' };
      }
    } catch {
      // Some uploads only expose their subtitle list through one player endpoint.
    }
  }
  return { tracks: embedded, state: embedded.length ? 'ready' : 'unavailable' };
}

export function createBilibili() {
  const videos = new Map();
  let cookie = '';
  let qr = null;

  async function open(input, part) {
    const target = await resolveVideo(input);
    const { data } = await biliJson(api, '/x/web-interface/view', target.ids, cookie);
    const p = part ?? target.part;
    const page = data.pages?.find((item) => item.page === p);
    if (!page) throw new StudyError('找不到这一分集，请核对链接里的分集号。');
    const params = { bvid: data.bvid, cid: page.cid };
    const embedded = page.page === 1 ? readTracks(data.subtitle?.list) : [];
    const [play, caption] = await Promise.all([
      biliJson(api, '/x/player/playurl', { ...params, qn: 64, fnver: 0, fnval: 1, platform: 'html5', high_quality: 1 }, cookie),
      playerTracks(params, embedded, cookie),
    ]);
    const file = play.data.durl?.length === 1 ? play.data.durl[0] : null;
    const sources = mediaUrls([file?.url, ...(file?.backup_url ?? [])]);
    if (!play.data.format?.startsWith('mp4') || !sources.length) {
      throw new StudyError('这个视频暂未返回可在网页里逐句定位的播放源，请尝试另一条普通 B 站视频。', 422);
    }

    const id = randomUUID();
    for (const [key, session] of videos) {
      if (session.expires < Date.now()) videos.delete(key);
    }
    if (videos.size >= 32) videos.delete(videos.keys().next().value);
    const preview = Boolean(play.data.is_preview);
    videos.set(id, {
      sources, params, preview, title: data.title, part: page.page,
      tracks: caption.tracks, expires: Date.now() + 45 * 60 * 1000,
    });
    const url = new URL(`/video/${data.bvid}/`, site);
    if (page.page > 1) url.searchParams.set('p', page.page);
    return {
      id,
      url: url.href,
      title: data.title,
      part: page.page,
      parts: data.pages.map((item) => ({ page: item.page, title: item.part })),
      preview,
      captionState: caption.state,
      tracks: caption.tracks.map(({ language, label }, index) => ({ index, language, label })),
    };
  }

  function video(id) {
    const session = videos.get(id);
    if (!session || session.expires < Date.now()) throw new StudyError('视频连接已过期，请重新打开这个链接。', 404);
    return session;
  }

  async function audio(session, signal) {
    signal.throwIfAborted();
    if (!session.preview) {
      try {
        const { data } = await biliJson(api, '/x/player/playurl', { ...session.params, fnval: 16, fnver: 0, qn: 16 }, cookie);
        signal.throwIfAborted();
        const tracks = (data.dash?.audio ?? []).slice().sort((a, b) => a.bandwidth - b.bandwidth);
        const sources = mediaUrls(tracks.flatMap((track) => [track.baseUrl ?? track.base_url, ...(track.backupUrl ?? track.backup_url ?? [])]));
        sources.sort((a, b) => Number(b.hostname.startsWith('upos-')) - Number(a.hostname.startsWith('upos-')));
        if (sources.length) return await mediaResponse({ sources }, undefined, signal);
      } catch {
        signal.throwIfAborted();
      }
    }
    return mediaResponse(session, 'bytes=0-', signal);
  }

  async function subtitle(id, index) {
    const track = video(id).tracks[index];
    if (!track) throw new StudyError('找不到所选的字幕轨。', 404);
    try {
      const result = await fetch(track.url, { headers, redirect: 'error', signal: AbortSignal.timeout(11000) });
      if (!result.ok) throw new Error(`HTTP ${result.status}`);
      const payload = await result.json();
      if (!Array.isArray(payload.body)) throw new Error('Invalid captions');
      return payload.body.map(({ from, to, content }) => ({ from, to, content }));
    } catch {
      throw new StudyError('字幕轨暂时读不到，可以切换字幕轨、重新载入视频或导入字幕文件。', 502);
    }
  }

  async function startLogin() {
    const { data } = await biliJson(passport, '/x/passport-login/web/qrcode/generate');
    const url = new URL(data.url);
    if (!loginOrigins.has(url.origin) || !data.qrcode_key) throw new StudyError('B 站没有返回有效的登录二维码。', 502);
    const attempt = { id: randomUUID(), key: data.qrcode_key, expires: Date.now() + 175000 };
    qr = attempt;
    return { id: attempt.id, image: await QRCode.toDataURL(url.href, { width: 260, margin: 2 }) };
  }

  async function pollLogin(id) {
    const attempt = qr;
    if (!attempt || id !== attempt.id || attempt.expires < Date.now()) return { state: 'expired' };
    const { data, cookies } = await biliJson(passport, '/x/passport-login/web/qrcode/poll', { qrcode_key: attempt.key });
    if (qr !== attempt) return { state: 'expired' };
    if (data.code === 86101) return { state: 'waiting' };
    if (data.code === 86090) return { state: 'confirm' };
    qr = null;
    if (data.code === 0) {
      const values = cookies.map((line) => line.split(';', 1)[0]);
      cookie = values.find((line) => line.startsWith('SESSDATA=')) ?? '';
      if (!cookie) throw new StudyError('扫码完成后没有取得登录会话，请重新扫码。', 502);
      return { state: 'connected' };
    }
    return { state: 'expired' };
  }

  return {
    open, video, audio, subtitle, startLogin, pollLogin,
    get connected() { return Boolean(cookie); },
    logout() { cookie = ''; qr = null; videos.clear(); },
  };
}

export async function mediaResponse(session, range, signal) {
  for (const source of session.sources) {
    let url = source;
    for (let hop = 0; url && hop < 3; hop += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      let response;
      try {
        response = await fetch(url, {
          headers: range ? { ...headers, Range: range } : headers,
          redirect: 'manual',
          signal: AbortSignal.any([signal, controller.signal]),
        });
      } catch {
        if (signal.aborted) throw signal.reason;
        break;
      } finally {
        clearTimeout(timer);
      }
      if ((response.status === 200 || response.status === 206) && !response.headers.get('content-type')?.includes('text/html')) {
        const needsPartial = range && range !== 'bytes=0-';
        if (!needsPartial || response.status === 206) return response;
      }
      const location = response.headers.get('location');
      await response.body?.cancel();
      url = location && response.status >= 300 && response.status < 400 ? httpsUrl(location, mediaHost, url) : null;
    }
  }
  throw new StudyError('B 站的视频流暂时无法播放，请重新加载链接。', 502);
}
