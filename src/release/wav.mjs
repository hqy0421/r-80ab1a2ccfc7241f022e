import { compile, render, renderStereo } from '../audio/mix.mjs';

function writeHeader(view, channels, frames, sampleRate) {
  const dataLength = 2 * channels * frames;
  const tag = (offset, value) => {
    for (let index = 0; index < value.length; index += 1) view.setUint8(offset + index, value.charCodeAt(index));
  };
  tag(0, 'RIFF');
  view.setUint32(4, 36 + dataLength, true);
  tag(8, 'WAVE');
  tag(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2 * channels, true);
  view.setUint16(32, 2 * channels, true);
  view.setUint16(34, 16, true);
  tag(36, 'data');
  view.setUint32(40, dataLength, true);
}

function pcm16(view, offset, value) {
  const limited = Math.min(1, Math.max(-1, value));
  view.setInt16(offset, Math.round(limited * (limited < 0 ? 32768 : 32767)), true);
}

export function encodeWav({ samples, sampleRate }) {
  const bytes = new ArrayBuffer(44 + 2 * samples.length);
  const view = new DataView(bytes);
  writeHeader(view, 1, samples.length, sampleRate);
  for (let index = 0; index < samples.length; index += 1) {
    pcm16(view, 44 + 2 * index, samples[index]);
  }
  return bytes;
}

// 输入是 renderStereo 的结果：左右两轨等长，按 PCM 顺序逐帧交织。
export function encodeStereoWav({ channels, sampleRate }) {
  if (!Array.isArray(channels) || channels.length !== 2) throw new Error('立体声 WAV 需要左右两个声道。');
  const [left, right] = channels;
  if (left.length !== right.length) throw new Error('左右声道长度不一致。');
  const bytes = new ArrayBuffer(44 + 4 * left.length);
  const view = new DataView(bytes);
  writeHeader(view, 2, left.length, sampleRate);
  for (let index = 0; index < left.length; index += 1) {
    const offset = 44 + 4 * index;
    pcm16(view, offset, left[index]);
    pcm16(view, offset + 2, right[index]);
  }
  return bytes;
}

export function prepareRelease(recording, draft, stems) {
  const plan = compile(recording, draft.grants, draft.cuts, 'public', draft.pans);
  if (!plan.durationMs) throw new RangeError('成片里至少需要一个摘录。');
  return { filename: recording.id + '-public.wav', bytes: encodeWav(render(plan, stems)) };
}

// 立体声导出与页面试听共用 renderStereo，保证下载文件和听到的左右位置一致。
export function prepareStereoRelease(recording, draft, stems) {
  const plan = compile(recording, draft.grants, draft.cuts, 'public', draft.pans);
  if (!plan.durationMs) throw new RangeError('成片里至少需要一个摘录。');
  return { filename: recording.id + '-public-stereo.wav', bytes: encodeStereoWav(renderStereo(plan, stems)) };
}

export function downloadRelease(release) {
  const url = URL.createObjectURL(new Blob([release.bytes], { type: 'audio/wav' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = release.filename;
  try {
    anchor.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 15000);
  }
}
