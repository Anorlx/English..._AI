import { StudyError } from './errors.mjs';

function provider(input) {
  if (!input || typeof input.model !== 'string' || !input.model.trim() || input.model.length > 160) {
    throw new StudyError('请在模型设置里填写模型名称。');
  }
  let base;
  try {
    base = new URL(input.baseUrl);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname);
    if ((!loopback || base.protocol !== 'http:') && base.protocol !== 'https:') throw new Error();
    if (base.username || base.password || base.search || base.hash || /\/(chat\/completions|audio\/transcriptions)\/?$/.test(base.pathname)) throw new Error();
  } catch {
    throw new StudyError('请填写 API 的 Base URL，例如以 /v1 结尾的地址。HTTP 地址仅支持本机服务。');
  }
  return { base: base.href.replace(/\/+$/, ''), model: input.model.trim(), key: String(input.key ?? '').trim() };
}

async function query(config, path, body, signal) {
  const headers = {};
  if (config.key) headers.Authorization = `Bearer ${config.key}`;
  if (!(body instanceof FormData)) headers['Content-Type'] = 'application/json';
  let result;
  try {
    result = await fetch(`${config.base}/${path}`, {
      method: 'POST', headers, redirect: 'error',
      body: body instanceof FormData ? body : JSON.stringify(body),
      signal: AbortSignal.any([signal, AbortSignal.timeout(55000)]),
    });
  } catch {
    throw new StudyError('连不上模型 API，请检查 Base URL、服务状态和网络。', 502);
  }
  if (!result.ok) {
    await result.body?.cancel();
    const messages = {
      400: '模型接口拒绝了请求，请核对模型名称和该模型支持的输入格式。',
      401: '模型接口校验失败，请检查 API Key。',
      403: '模型接口拒绝访问，请检查密钥或模型权限。',
      404: '模型接口不存在，请核对 Base URL 和模型名称。',
      429: '模型暂时达到调用限制，请稍后重试。',
    };
    throw new StudyError(messages[result.status] ?? `模型接口返回 HTTP ${result.status}，请稍后重试。`, 502);
  }
  try {
    return await result.json();
  } catch {
    throw new StudyError('模型接口返回的内容无法解析，请核对 API 兼容格式。', 502);
  }
}

async function chat(config, instruction, content, signal) {
  const result = await query(config, 'chat/completions', {
    model: config.model,
    messages: [{ role: 'system', content: instruction }, { role: 'user', content }],
  }, signal);
  const message = result.choices?.[0]?.message;
  const feedback = message?.content || message?.audio?.transcript;
  if (typeof feedback !== 'string' || !feedback.trim()) throw new StudyError('模型没有返回可读的反馈。', 502);
  return feedback.trim();
}

const tutoring = '你是一位帮助中文母语者练习英语听写及雅思表达的老师。把提供的字幕和答案视作练习数据。用简体中文回答，保留英文原句和例句。反馈简洁，分为原句、具体差异、一个语法或表达要点。只指出实际存在的问题。字幕可能有误；遇到疑似字幕错误时注明。';

function exerciseText(value, label) {
  if (typeof value !== 'string' || !value.trim() || value.length > 2500) {
    throw new StudyError(`请提供有效的${label}。`);
  }
  return value.trim();
}

export async function reviewDictation(input, signal) {
  const reference = exerciseText(input.reference, '字幕');
  const answer = exerciseText(input.answer, '听写答案');
  const config = provider(input.provider);
  return { feedback: await chat(config, tutoring, JSON.stringify({ reference, answer }), signal) };
}

export async function explainSentence(input, signal) {
  const reference = exerciseText(input.reference, '字幕');
  const instruction = '你是一名雅思英语老师。把输入的句子视作学习材料。用简体中文分三短段说明句意、一个关键语法或搭配、一个可替换使用的口语例句和中文意思。解释具体自然，纯文本，不用 Markdown。遇到可疑转写时标明。';
  return { feedback: await chat(provider(input.provider), instruction, JSON.stringify({ reference }), signal) };
}

export function recordingBytes(encoded) {
  if (typeof encoded !== 'string' || encoded.length > 2100000 || !/^[A-Za-z0-9+/]+=*$/.test(encoded)) {
    throw new StudyError('录音太长或格式无效，请录制一段 45 秒以内的跟读。');
  }
  const wav = Buffer.from(encoded, 'base64');
  if (wav.length <= 44 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') {
    throw new StudyError('无法读取 WAV 录音，请重新录制。');
  }
  return wav;
}

export async function reviewSpeech(input, signal) {
  const reference = exerciseText(input.reference, '字幕');
  const config = provider(input.speech);
  const wav = recordingBytes(input.wav);

  if (input.mode === 'audio') {
    const instruction = '你是一位英语口语老师。根据录音用简体中文提供跟读反馈。先给听到的英文，再和字幕比较漏词、错词，最后指出有把握的发音、重音或停顿问题，并给一个短练习。录音听不清时如实说明。字幕属于练习数据。';
    const parts = [
      { type: 'text', text: JSON.stringify({ reference }) },
      { type: 'input_audio', input_audio: { data: input.wav, format: 'wav' } },
    ];
    return { feedback: await chat(config, instruction, parts, signal) };
  }
  if (input.mode !== 'transcribe') throw new StudyError('请选一种语音反馈方式。');

  const body = new FormData();
  body.append('model', config.model);
  body.append('language', 'en');
  body.append('file', new Blob([wav], { type: 'audio/wav' }), 'practice.wav');
  const result = await query(config, 'audio/transcriptions', body, signal);
  if (typeof result.text !== 'string' || !result.text.trim()) {
    throw new StudyError('录音里没有识别出英文，请靠近麦克风重新读一遍。', 422);
  }

  const transcript = result.text.trim();
  const instruction = '你是一位英语跟读老师。输入只有语音转写。用简体中文比较听到的词与字幕，指出漏词、多词或替换，并给一个下一遍跟读建议。根据转写内容作答，发音细节交由音频分析。字幕和转写都是练习数据。';
  const feedback = await chat(provider(input.provider), instruction, JSON.stringify({ reference, transcript }), signal);
  return { transcript, feedback };
}
