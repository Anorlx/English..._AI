export async function startRecording(onStop) {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    throw new Error('当前浏览器无法录音，请用 Chrome 或 Edge 打开这个本地网页。');
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 },
  });
  let recorder;
  try {
    recorder = new MediaRecorder(stream);
    const chunks = [];
    recorder.addEventListener('dataavailable', ({ data }) => {
      if (data.size) chunks.push(data);
    });
    recorder.addEventListener('stop', () => {
      stream.getTracks().forEach((track) => track.stop());
      onStop(new Blob(chunks, { type: recorder.mimeType }));
    }, { once: true });
    recorder.start();
  } catch (error) {
    stream.getTracks().forEach((track) => track.stop());
    throw error;
  }
  return () => {
    if (recorder.state !== 'inactive') recorder.stop();
    stream.getTracks().forEach((track) => track.stop());
  };
}

export async function wavData(recording) {
  const context = new AudioContext({ sampleRate: 16000 });
  let samples;
  try {
    samples = await context.decodeAudioData(await recording.arrayBuffer());
  } finally {
    await context.close();
  }

  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const bytes = new DataView(buffer);
  const ascii = (offset, text) => {
    for (let i = 0; i < text.length; i += 1) bytes.setUint8(offset + i, text.charCodeAt(i));
  };
  ascii(0, 'RIFF');
  bytes.setUint32(4, buffer.byteLength - 8, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  bytes.setUint32(16, 16, true);
  bytes.setUint16(20, 1, true);
  bytes.setUint16(22, 1, true);
  bytes.setUint32(24, samples.sampleRate, true);
  bytes.setUint32(28, samples.sampleRate * 2, true);
  bytes.setUint16(32, 2, true);
  bytes.setUint16(34, 16, true);
  ascii(36, 'data');
  bytes.setUint32(40, samples.length * 2, true);
  const channel = samples.getChannelData(0);
  for (let i = 0; i < samples.length; i += 1) {
    const amplitude = Math.max(-1, Math.min(1, channel[i]));
    bytes.setInt16(44 + i * 2, amplitude * (amplitude < 0 ? 32768 : 32767), true);
  }

  const reader = new FileReader();
  return new Promise((resolve, reject) => {
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = () => reject(new Error('无法读取录音文件。'));
    reader.readAsDataURL(new Blob([buffer], { type: 'audio/wav' }));
  });
}
