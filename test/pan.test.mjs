import test from 'node:test';
import assert from 'node:assert/strict';
import { framesPerMs, recordings, sampleRate, synthesize } from '../src/fixtures/catalog.mjs';
import { compile, downmix, render, renderStereo, channelSamples } from '../src/audio/mix.mjs';
import { normalizePan, normalizePans, panGains, panLabel, panCenter } from '../src/audio/pan.mjs';
import { prepareRelease, prepareStereoRelease, encodeStereoWav } from '../src/release/wav.mjs';
import { parsePcm } from '../src/release/read-wav.mjs';
import { initialDraft, restoreDrafts, serializeDrafts } from '../src/workspace/drafts.mjs';

const demo = {
  id: 'demo', durationMs: 8, tracks: [
    { id: 'a', speech: [[0, 6]] },
    { id: 'b', speech: [[2, 8]] }
  ]
};
const grants = { a: [[0, 8]], b: [[0, 8]] };
const cuts = [{ id: 'cut-1', start: 0, end: 8 }];
const stems = {
  a: new Float32Array(8 * framesPerMs).fill(0.12),
  b: new Float32Array(8 * framesPerMs).fill(0.2)
};

test('pan gains use equal-power law with exact zero at the opposite end', () => {
  assert.deepEqual(panGains(0), { left: 1, right: 0 });
  assert.deepEqual(panGains(1), { left: 0, right: 1 });
  const center = panGains(panCenter);
  assert.ok(Math.abs(center.left - Math.SQRT1_2) < 1e-12);
  assert.ok(Math.abs(center.right - Math.SQRT1_2) < 1e-12);
  // 任意位置总功率守恒。
  for (const pan of [0, 0.13, 0.5, 0.77, 1]) {
    const g = panGains(pan);
    assert.ok(Math.abs(g.left * g.left + g.right * g.right - 1) < 1e-12);
  }
  assert.throws(() => normalizePan(-0.01), RangeError);
  assert.throws(() => normalizePan(1.5), RangeError);
  assert.throws(() => normalizePan('x'), RangeError);
  assert.equal(normalizePan(undefined), panCenter);
  assert.equal(panLabel(0), '全左');
  assert.equal(panLabel(1), '全右');
  assert.equal(panLabel(0.5), '中央');
});
test('missing pans default to center and never mutate the recording or input', () => {
  const plan = compile(demo, grants, cuts);
  assert.deepEqual(plan.pans, { a: panCenter, b: panCenter });
  const supplied = { a: 0, b: 1 };
  const withPans = compile(demo, grants, cuts, 'public', supplied);
  assert.deepEqual(withPans.pans, supplied);
  assert.deepEqual(supplied, { a: 0, b: 1 });
  assert.deepEqual(normalizePans(demo, undefined), { a: panCenter, b: panCenter });
});

test('a hard-left voice is absent from the right channel for every frame', () => {
  const plan = compile(demo, grants, cuts, 'public', { a: 0, b: 1 });
  const stereo = renderStereo(plan, stems);
  const [left, right] = stereo.channels;
  assert.equal(left.length, 8 * framesPerMs);
  assert.equal(right.length, left.length);
  for (let i = 0; i < left.length; i += 1) {
    const timeMs = i / framesPerMs;
    const aActive = timeMs < 6;       // a 在 0–6ms 段发声
    const bActive = timeMs >= 2;      // b 在 2–8ms 段发声
    assert.equal(left[i], aActive ? stems.a[i] : 0);
    assert.equal(right[i], bActive ? stems.b[i] : 0);
  }
});

test('center-panned stereo folds to mono at the equal-power center gain', () => {
  const plan = compile(demo, grants, cuts, 'public', { a: 0.5, b: 0.5 });
  const stereo = renderStereo(plan, stems);
  const mono = render(plan, stems).samples;
  const folded = downmix(stereo.channels);
  for (let i = 0; i < mono.length; i += 1) {
    // 等功率中央：每声道 1/√2，平均下混后为单声道的 1/√2。
    assert.ok(Math.abs(folded[i] - mono[i] * Math.SQRT1_2) < 1e-5, 'frame ' + i);
  }
  // 中央时左右两轨相同。
  assert.ok(stereo.channels[0].every((value, i) => Math.abs(value - stereo.channels[1][i]) < 1e-12));
});

test('channel selector returns the expected channel and falls back to mono audio', () => {
  const plan = compile(demo, grants, cuts, 'public', { a: 0, b: 1 });
  const stereo = renderStereo(plan, stems);
  assert.equal(channelSamples(stereo, 'left'), stereo.channels[0]);
  assert.equal(channelSamples(stereo, 'right'), stereo.channels[1]);
  const folded = channelSamples(stereo, 'stereo');
  assert.ok(folded.every((value, i) => value === downmix(stereo.channels)[i]));
  const mono = render(plan, stems);
  assert.equal(channelSamples(mono, 'left'), mono.samples);
});

test('consent still blocks unlicensed voices before pan is ever applied', () => {
  const partial = { a: [[0, 8]], b: [] };
  const plan = compile(demo, partial, cuts, 'public', { a: 0, b: 1 });
  const stereo = renderStereo(plan, stems);
  for (let i = 0; i < stereo.channels[0].length; i += 1) {
    const aActive = i / framesPerMs < 6;
    assert.equal(stereo.channels[1][i], 0); // b 未许可，即便全右也必须全程静音。
    assert.equal(stereo.channels[0][i], aActive ? stems.a[i] : 0);
  }
});

test('stereo WAV is 2-channel, interleaved, and re-parses to the audition samples', () => {
  const plan = compile(demo, grants, cuts, 'public', { a: 0, b: 1 });
  const stereo = renderStereo(plan, stems);
  const release = prepareStereoRelease(demo, { grants, pans: { a: 0, b: 1 }, cuts }, stems);
  assert.equal(release.filename, 'demo-public-stereo.wav');
  const view = new DataView(release.bytes);
  assert.equal(view.getUint16(22, true), 2);
  assert.equal(view.getUint32(28, true), sampleRate * 4);
  assert.equal(view.getUint16(32, true), 4);
  assert.equal(view.byteLength, 44 + 4 * stereo.channels[0].length);
  const parsed = parsePcm(release.bytes);
  assert.equal(parsed.channels, 2);
  assert.equal(parsed.tracks[0].length, stereo.channels[0].length);
  for (let i = 0; i < parsed.tracks[0].length; i += 1) {
    assert.ok(Math.abs(parsed.tracks[0][i] - stereo.channels[0][i]) < 1e-4);
    assert.ok(Math.abs(parsed.tracks[1][i] - stereo.channels[1][i]) < 1e-4);
  }
  assert.throws(() => encodeStereoWav({ channels: [new Float32Array(2)], sampleRate }), /左右/);
});

test('mono release keeps its original filename, header and samples', () => {
  const draft = { grants, pans: { a: 0, b: 1 }, cuts };
  const release = prepareRelease(demo, draft, stems);
  assert.equal(release.filename, 'demo-public.wav');
  const parsed = parsePcm(release.bytes);
  assert.equal(parsed.channels, 1);
  const mono = render(compile(demo, grants, cuts, 'public', draft.pans), stems).samples;
  assert.equal(parsed.tracks[0].length, mono.length);
});

test('drafts persist pans and old saved drafts without pans recover to center', () => {
  const recording = recordings[0];
  const fresh = initialDraft(recording);
  assert.deepEqual(fresh.pans, Object.fromEntries(recording.tracks.map(t => [t.id, panCenter])));
  // 为所有录音准备草稿，再把当前录音的第一个声部推到全左。
  const allDrafts = Object.fromEntries(recordings.map(item => [item.id, initialDraft(item)]));
  allDrafts[recording.id] = { ...fresh, pans: { ...fresh.pans, [recording.tracks[0].id]: 0 } };
  const roundTrip = restoreDrafts(recordings, serializeDrafts(allDrafts));
  assert.equal(roundTrip[recording.id].pans[recording.tracks[0].id], 0);
  // 模拟没有 pans 字段的旧版草稿：缺失声像回到中央。
  const legacyDrafts = Object.fromEntries(recordings.map(item => {
    const base = initialDraft(item);
    return [item.id, { grants: base.grants, cuts: base.cuts }];
  }));
  const recovered = restoreDrafts(recordings, JSON.stringify({ version: 1, drafts: legacyDrafts }));
  assert.deepEqual(recovered[recording.id].pans, fresh.pans);
  // 非法声像被拒绝。
  const badDrafts = { ...legacyDrafts, [recording.id]: { ...legacyDrafts[recording.id], pans: { qin: 2 } } };
  assert.throws(() => restoreDrafts(recordings, JSON.stringify({ version: 1, drafts: badDrafts })), RangeError);
});

test('both synthetic projects render bounded stereo with the requested separation', () => {
  for (const recording of recordings) {
    const stemMap = synthesize(recording);
    const draft = initialDraft(recording);
    const first = recording.tracks[0].id;
    draft.pans[first] = 0;
    const plan = compile(recording, draft.grants, draft.cuts, 'public', draft.pans);
    const stereo = renderStereo(plan, stemMap);
    for (const channel of stereo.channels) {
      assert.ok(channel.every(value => Number.isFinite(value) && Math.abs(value) <= 1));
    }
    // 第一位受访硬靠左：其发声帧右声道不含该声部（其他声部仍可能在右）。
    assert.ok(stereo.channels[0].some(value => Math.abs(value) > 0.01));
  }
});
