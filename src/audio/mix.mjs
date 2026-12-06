import { framesPerMs, sampleRate } from '../fixtures/catalog.mjs';
import { covers } from '../consent/ranges.mjs';
import { layoutCuts } from '../edit/cuts.mjs';
import { normalizePans, panCenter, panGains } from './pan.mjs';

export function partition(recording, grants, start = 0, end = recording.durationMs) {
  const boundaries = new Set([start, end]);
  for (const track of recording.tracks) {
    for (const [first, last] of [...track.speech, ...grants[track.id]]) {
      if (start < first && first < end) boundaries.add(first);
      if (start < last && last < end) boundaries.add(last);
    }
  }

  const times = [...boundaries].sort((a, b) => a - b);
  return times.slice(0, -1).map((first, index) => {
    const active = recording.tracks.filter(track => covers(track.speech, first));
    const kept = active.filter(track => covers(grants[track.id], first)).map(track => track.id);
    return {
      start: first, end: times[index + 1],
      active: active.map(track => track.id), kept,
      blocked: active.filter(track => !kept.includes(track.id)).map(track => track.id)
    };
  });
}

export function compile(recording, grants, cuts, mode = 'public', pans) {
  if (mode !== 'public' && mode !== 'original') throw new RangeError('试听模式无效。');
  const layout = layoutCuts(cuts);
  const placement = normalizePans(recording, pans);
  const regions = layout.flatMap(cut => partition(recording, grants, cut.start, cut.end).map(region => ({
    ...region,
    cutId: cut.id,
    outputStart: cut.outputStart + region.start - cut.start,
    outputEnd: cut.outputStart + region.end - cut.start,
    voices: mode === 'original' ? region.active : region.kept
  })));
  return { mode, layout, regions, pans: placement, durationMs: layout.at(-1)?.outputEnd ?? 0 };
}

export function render(plan, stems) {
  const samples = new Float32Array(plan.durationMs * framesPerMs);
  for (const region of plan.regions) {
    const from = region.start * framesPerMs;
    const until = region.end * framesPerMs;
    const output = region.outputStart * framesPerMs;
    for (const id of region.voices) {
      const stem = stems[id];
      if (!(stem instanceof Float32Array) || stem.length < until) {
        throw new Error('无法读取摘录需要的完整声部。');
      }
      for (let i = from; i < until; i += 1) samples[output + i - from] += stem[i];
    }
  }
  return { sampleRate, samples, layout: plan.layout, durationMs: plan.durationMs };
}

// 与 render 使用同一份计划与同样的许可判定，只额外按各声部声像分到左右声道。
export function renderStereo(plan, stems) {
  const frames = plan.durationMs * framesPerMs;
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  const channels = [left, right];
  for (const region of plan.regions) {
    const from = region.start * framesPerMs;
    const until = region.end * framesPerMs;
    const output = region.outputStart * framesPerMs;
    for (const id of region.voices) {
      const stem = stems[id];
      if (!(stem instanceof Float32Array) || stem.length < until) {
        throw new Error('无法读取摘录需要的完整声部。');
      }
      const { left: gainL, right: gainR } = panGains(plan.pans?.[id] ?? panCenter);
      for (let i = from; i < until; i += 1) {
        const target = output + i - from;
        left[target] += stem[i] * gainL;
        right[target] += stem[i] * gainR;
      }
    }
  }
  return {
    sampleRate, channels, layout: plan.layout, durationMs: plan.durationMs
  };
}

// 等功率下 L+R 并非恒等于单声道，这里用标准下混（两路平均），仅供只接受单声道的检查面板与波形使用。
export function downmix(channels) {
  const [left, right] = channels;
  const mono = new Float32Array(left.length);
  for (let i = 0; i < left.length; i += 1) mono[i] = (left[i] + right[i]) / 2;
  return mono;
}

export function channelSamples(audio, channel) {
  if (audio.channels) {
    if (channel === 'stereo') return downmix(audio.channels);
    const index = channel === 'left' ? 0 : 1;
    return audio.channels[index];
  }
  return audio.samples;
}

export function coverage(plan) {
  const result = { withAudio: 0, silenced: 0, withBlocked: 0 };
  for (const region of plan.regions) {
    const duration = region.end - region.start;
    if (region.kept.length) result.withAudio += duration;
    if (region.blocked.length) result.withBlocked += duration;
    if (region.active.length && !region.kept.length) result.silenced += duration;
  }
  return result;
}

export function waveform(samples, count) {
  return Array.from({ length: count }, (_, column) => {
    const start = Math.floor(samples.length * column / count);
    const end = Math.floor(samples.length * (column + 1) / count);
    let peak = 0;
    for (let i = start; i < end; i += 1) peak = Math.max(peak, Math.abs(samples[i]));
    return peak;
  });
}
