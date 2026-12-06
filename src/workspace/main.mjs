import { recordings, synthesize, framesPerMs } from '../fixtures/catalog.mjs';
import { canonicalRanges, parseRange } from '../consent/ranges.mjs';
import { appendCut, moveCut } from '../edit/cuts.mjs';
import { bookmarkShelf } from '../edit/bookmarks.mjs';
import { compile, coverage, downmix, partition, render, renderStereo, waveform } from '../audio/mix.mjs';
import { normalizePan, panLabel } from '../audio/pan.mjs';
import { Player } from '../playback/player.mjs';
import { downloadRelease, prepareRelease, prepareStereoRelease } from '../release/wav.mjs';
import { restoreDrafts, serializeDrafts, storageKey } from './drafts.mjs';
import { bookmarkDesk } from './bookmark-desk.mjs';
import { copiesDesk } from './copies-desk.mjs';
import { cueDesk } from './cue-desk.mjs';
import { levelsDesk } from './levels-desk.mjs';
import { copyShelf } from './library.mjs';
import { monitorDesk } from './monitor-desk.mjs';
import { setupOffline } from './offline.mjs';
import { releaseDesk } from './release-desk.mjs';
import { spectrumDesk } from './spectrum-desk.mjs';
import { timelineDesk } from './timeline-desk.mjs';
import { waveDesk } from './wave-desk.mjs';
import { wavDesk } from './wav-desk.mjs';

const byId = id => document.getElementById(id);
const seconds = ms => (ms / 1000).toFixed(3);
const rangeLabel = ([start, end]) => seconds(start) + '–' + seconds(end) + ' 秒';
let recording = recordings[0];
let drafts;
let stems;
let pending = 0;
let monitorChannel = 'stereo';
let lastAudition = null;

const player = new Player(
  (elapsed, source) => {
    byId('position').textContent = '播放 ' + seconds(elapsed)
      + ' 秒 · 原带 ' + (source ? seconds(source.sourceMs) + ' 秒' : '—');
  },
  () => stopPlayback('试听结束')
);

function showError(message) {
  byId('error-text').textContent = message;
  byId('error').hidden = !message;
}

function stopPlayback(message = '等待试听') {
  pending += 1;
  player.stop();
  lastAudition = null;
  byId('status').textContent = message;
  byId('position').textContent = '原带 · —';
  byId('stop').disabled = true;
}

function showSelection(start, end) {
  byId('clip-start').value = seconds(start);
  byId('clip-end').value = seconds(end);
}

function currentRange(prefix) {
  return parseRange(byId(prefix + '-start').value, byId(prefix + '-end').value, recording.durationMs);
}

function names(ids) {
  return ids.map(id => recording.tracks.find(track => track.id === id).name).join('、');
}

function drawWave(canvas, tracks) {
  const width = Math.round(canvas.clientWidth * (devicePixelRatio || 1));
  if (width <= 0) return;
  canvas.width = width;
  const context = canvas.getContext('2d');
  const row = canvas.height / tracks.length;
  tracks.forEach(({ samples, color, grants }, index) => {
    const top = row * index;
    const center = top + row / 2;
    context.fillStyle = '#e0ebde';
    for (const [start, end] of grants) {
      const scale = width / (samples.length / framesPerMs);
      context.fillRect(scale * start, top, scale * (end - start), row);
    }
    context.fillStyle = '#d4d0c3';
    context.fillRect(0, center, width, 1);
    context.fillRect(0, top + row - 1, width, 1);
    context.fillStyle = color;
    waveform(samples, Math.min(400, width)).forEach((peak, column, peaks) => {
      const half = Math.min(row * .46, peak * row * 1.4);
      const stride = width / peaks.length;
      context.fillRect(column * stride, center - half, Math.max(1, stride * .7), 2 * half);
    });
  });
}

function paint() {
  if (!drafts || !stems) return;
  const { grants, cuts, pans } = drafts[recording.id];
  const plan = compile(recording, grants, cuts, 'public', pans);
  drawWave(byId('lanes'), recording.tracks.map(track => ({
    samples: stems[track.id], color: track.color, grants: grants[track.id]
  })));
  drawWave(byId('output-wave'), [{ samples: downmix(renderStereo(plan, stems).channels), color: '#245c49', grants: [] }]);
}

function showDraft() {
  const { grants, cuts, pans } = drafts[recording.id];
  byId('grants').innerHTML = recording.tracks.map(track => {
    const ranges = grants[track.id].map((range, index) =>
      '<button type="button" data-track="' + track.id + '" data-grant="' + index + '" aria-label="移除'
      + track.name + ' ' + rangeLabel(range) + '许可">' + rangeLabel(range) + ' ×</button>');
    const pan = pans[track.id];
    const panControl = '<div class="pan-row"><label for="pan-' + track.id + '">左右位置</label>'
      + '<input type="range" id="pan-' + track.id + '" class="pan-slider" data-pan-track="' + track.id
      + '" min="0" max="1" step="0.01" value="' + pan + '" aria-label="' + track.name + ' 的左右声像">'
      + '<output data-pan-label="' + track.id + '">' + panLabel(pan) + '</output></div>';
    return '<div class="track"><strong style="--voice:' + track.color + '">' + track.name
      + '</strong><small>' + track.role + '</small><div class="ranges">'
      + (ranges.join('') || '<small>未获许可</small>') + '</div>' + panControl + '</div>';
  }).join('');

  byId('regions').innerHTML = partition(recording, grants).map(region => {
    const label = !region.active.length ? '原带静音' : [
      region.kept.length ? '保留 ' + names(region.kept) : '无可发布声部',
      region.blocked.length ? '屏蔽 ' + names(region.blocked) : ''
    ].filter(Boolean).join(' · ');
    return '<li><button type="button" data-start="' + region.start + '" data-end="' + region.end
      + '"><span class="region-time">' + rangeLabel([region.start, region.end])
      + '</span><span class="region-status">' + label + '</span></button></li>';
  }).join('');

  const plan = compile(recording, grants, cuts, 'public', pans);
  const report = coverage(plan);
  byId('coverage').textContent = cuts.length
    ? '时长 ' + seconds(plan.durationMs) + ' 秒 · 有许可声部 ' + seconds(report.withAudio)
      + ' 秒 · 全部发声声部被屏蔽 ' + seconds(report.silenced) + ' 秒'
    : '从原带选择一段并加入成片。';
  byId('cuts').innerHTML = plan.layout.map((cut, index) =>
    '<li><div class="cut-label"><strong>成片 ' + rangeLabel([cut.outputStart, cut.outputEnd])
    + '</strong><span>原带 ' + rangeLabel([cut.start, cut.end]) + '</span></div>'
    + '<div class="cut-actions" data-cut="' + cut.id + '">'
    + '<button type="button" data-move="-1" ' + (index === 0 ? 'disabled' : '') + '>上移</button>'
    + '<button type="button" data-move="1" ' + (index === cuts.length - 1 ? 'disabled' : '') + '>下移</button>'
    + '<button type="button" data-remove>移除</button></div></li>'
  ).join('');
  byId('save-wav').disabled = !cuts.length;
  byId('save-wav-stereo').disabled = !cuts.length;
  byId('play-cut').disabled = !cuts.length;
  paint();
}

function showRecording() {
  stopPlayback();
  byId('recording-title').textContent = recording.title;
  byId('recording-description').textContent = recording.description;
  byId('editor').hidden = !drafts;
  if (!drafts) return;
  byId('grant-track').replaceChildren(...recording.tracks.map(track => new Option(track.name, track.id)));
  byId('grant-form').reset();
  byId('source-end').textContent = seconds(recording.durationMs) + ' 秒';
  showSelection(...recording.defaultCuts[0]);
  stems = synthesize(recording);
  showDraft();
}

function commit(draft) {
  stopPlayback('草稿已更改');
  drafts = { ...drafts, [recording.id]: draft };
  try {
    localStorage.setItem(storageKey, serializeDrafts(drafts));
  } catch {
    showError('浏览器未能保存草稿。更改仍可试听和导出，关闭页面前请保留所需成片。');
  }
  showDraft();
}

function attempt(action) {
  return event => {
    event.preventDefault();
    try {
      showError('');
      action(event);
    } catch (error) {
      showError(error.message);
    }
  };
}

async function listen(cuts, mode, label) {
  stopPlayback(label + ' · 准备播放');
  const epoch = pending;
  byId('stop').disabled = false;
  try {
    const draft = drafts[recording.id];
    const audio = renderStereo(compile(recording, draft.grants, cuts, mode, draft.pans));
    lastAudition = { cuts, mode, label, audio };
    const started = await player.play(audio, monitorChannel);
    if (epoch !== pending) return;
    if (started) byId('status').textContent = label + ' · 播放中 · ' + channelCaption(monitorChannel);
    else stopPlayback();
  } catch {
    if (epoch === pending) {
      stopPlayback('试听未启动');
      showError('浏览器未能启动声音。请保持此页面在前台并再次点击试听。');
    }
  }
}

function channelCaption(channel) {
  return channel === 'stereo' ? '立体声' : channel === 'left' ? '左声道' : '右声道';
}

// 校对时在立体声/左/右之间切换：若正在播放，从成片同一时刻继续。
async function switchMonitorChannel(channel) {
  monitorChannel = channel;
  if (!player.isPlaying || !lastAudition) return;
  const resumeAt = player.positionMs;
  const { audio, label } = lastAudition;
  const epoch = pending;
  try {
    const started = await player.play(audio, channel, resumeAt);
    if (epoch !== pending || !started) return;
    byId('status').textContent = label + ' · 播放中 · ' + channelCaption(channel);
  } catch {
    if (epoch === pending) stopPlayback('试听未启动');
  }
}

byId('recording').replaceChildren(...recordings.map(item => new Option(item.title, item.id)));
byId('recording').addEventListener('change', () => {
  recording = recordings.find(item => item.id === byId('recording').value);
  showRecording();
});
byId('grant-form').addEventListener('submit', attempt(() => {
  const draft = drafts[recording.id];
  const track = byId('grant-track').value;
  const range = currentRange('grant');
  const ranges = canonicalRanges([...draft.grants[track], range], recording.durationMs);
  commit({ ...draft, grants: { ...draft.grants, [track]: ranges } });
}));
byId('grants').addEventListener('click', attempt(event => {
  const button = event.target.closest('[data-grant]');
  if (!button) return;
  const draft = drafts[recording.id];
  const { track, grant } = button.dataset;
  const ranges = draft.grants[track].filter((_, index) => index !== Number(grant));
  commit({ ...draft, grants: { ...draft.grants, [track]: ranges } });
}));
byId('grants').addEventListener('input', event => {
  const slider = event.target.closest('[data-pan-track]');
  if (!slider) return;
  const draft = drafts[recording.id];
  const track = slider.dataset.panTrack;
  const pan = normalizePan(slider.value);
  const output = byId('grants').querySelector('[data-pan-label="' + track + '"]');
  if (output) output.textContent = panLabel(pan);
  // 拖动过程中只更新内存里的声像，避免重绘打断滑杆；松手时由 change 持久化。
  drafts = { ...drafts, [recording.id]: { ...draft, pans: { ...draft.pans, [track]: pan } } };
});
byId('grants').addEventListener('change', attempt(event => {
  const slider = event.target.closest('[data-pan-track]');
  if (!slider) return;
  const draft = drafts[recording.id];
  const pan = normalizePan(slider.value);
  commit({ ...draft, pans: { ...draft.pans, [track]: pan } });
}));
byId('regions').addEventListener('click', event => {
  const button = event.target.closest('[data-start]');
  if (button) showSelection(Number(button.dataset.start), Number(button.dataset.end));
});
byId('source-form').addEventListener('submit', attempt(() => {
  const draft = drafts[recording.id];
  const cuts = appendCut(draft.cuts, currentRange('clip'), recording.durationMs);
  commit({ ...draft, cuts });
}));
for (const [id, mode, label] of [
  ['listen-original', 'original', '内部原声'],
  ['listen-public', 'public', '发布试听']
]) {
  byId(id).addEventListener('click', attempt(() => {
    const [start, end] = currentRange('clip');
    listen([{ id: 'preview', start, end }], mode, label);
  }));
}
byId('cuts').addEventListener('click', attempt(event => {
  const button = event.target.closest('button');
  if (!button) return;
  const { cut } = button.parentElement.dataset;
  const draft = drafts[recording.id];
  const cuts = button.hasAttribute('data-remove')
    ? draft.cuts.filter(item => item.id !== cut) : moveCut(draft.cuts, cut, Number(button.dataset.move));
  commit({ ...draft, cuts });
}));
byId('stop').addEventListener('click', () => stopPlayback('试听已停止'));
byId('play-cut').addEventListener('click', attempt(() => listen(drafts[recording.id].cuts, 'public', '成片试听')));
byId('save-wav').addEventListener('click', attempt(() => {
  downloadRelease(prepareRelease(recording, drafts[recording.id], stems));
}));
byId('save-wav-stereo').addEventListener('click', attempt(() => {
  downloadRelease(prepareStereoRelease(recording, drafts[recording.id], stems));
}));
byId('monitor-channel').addEventListener('change', attempt(event => {
  switchMonitorChannel(event.target.value);
}));
byId('reset').addEventListener('click', attempt(() => {
  const defaults = restoreDrafts(recordings, null);
  localStorage.setItem(storageKey, serializeDrafts(defaults));
  drafts = defaults;
  byId('reset').hidden = true;
  showRecording();
}));

function goToSelection(start, end) {
  showSelection(start, end);
  byId('source').scrollIntoView({ block: 'start' });
  byId('clip-start').focus({ preventScroll: true });
}

function cutContext() {
  try {
    return currentRange('clip');
  } catch {
    return recording.defaultCuts[0];
  }
}

const desk = byId('workshop');
const notebooks = () => bookmarkShelf(localStorage, recordings);
function currentDraft() {
  return drafts[recording.id];
}
const workbenches = {
  'tool-bookmarks': () => bookmarkDesk(desk, recording, notebooks(), cutContext(), goToSelection),
  'tool-copies': () => copiesDesk(desk, recording, currentDraft(), copyShelf(localStorage, recordings), commit),
  'tool-cues': () => cueDesk(desk, recording, currentDraft(), cutContext(), goToSelection),
  'tool-levels': () => levelsDesk(desk, recording, currentDraft(), stems),
  'tool-release': () => releaseDesk(desk, recording, currentDraft(), notebooks(), goToSelection),
  'tool-wave': () => waveDesk(desk, recording, currentDraft(), stems, cutContext(), goToSelection, (start, end, mode) => {
    listen([{ id: 'zoom-preview', start, end }], mode, mode === 'original' ? '内部原声' : '发布试听');
  }),
  'tool-monitor': () => monitorDesk(desk),
  'tool-wav': () => wavDesk(desk),
  'tool-spectrum': () => spectrumDesk(desk, recording, currentDraft(), stems, cutContext()),
  'tool-timeline': () => timelineDesk(desk, recording, currentDraft(), goToSelection),
};
for (const [id, action] of Object.entries(workbenches)) {
  byId(id).addEventListener('click', attempt(() => {
    if (!drafts || desk.open) return;
    stopPlayback();
    action();
    desk.showModal();
  }));
}
window.addEventListener('resize', paint);

try {
  drafts = restoreDrafts(recordings, localStorage.getItem(storageKey));
} catch {
  showError('草稿无法读取。可用合成示例重新开始，原浏览器草稿会被覆盖。');
  byId('reset').hidden = false;
}
showRecording();
setupOffline(byId('offline-status'), byId('offline-update'), () => {
  try {
    if (!drafts) return false;
    localStorage.setItem(storageKey, serializeDrafts(drafts));
    return true;
  } catch {
    showError('草稿保存失败。请保留所需的剪辑副本后再更新。');
    return false;
  }
});
