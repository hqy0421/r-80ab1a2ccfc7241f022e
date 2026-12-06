// 等功率声像：pan 取 0（全左）到 1（全右），0.5 为中央。
// 端点处另一声道增益严格为 0，推到一端后该声部不会漏进另一端。
export const panCenter = 0.5;

export function normalizePan(value, fallback = panCenter) {
  if (value === undefined || value === null || value === '') return fallback;
  const pan = Number(value);
  if (!Number.isFinite(pan) || pan < 0 || pan > 1) {
    throw new RangeError('声像位置必须在 0（左）到 1（右）之间。');
  }
  return pan;
}

export function normalizePans(recording, pans) {
  return Object.fromEntries(recording.tracks.map(track => [
    track.id, normalizePan(pans?.[track.id] ?? panCenter)
  ]));
}

export function panGains(pan) {
  const value = normalizePan(pan);
  // 端点精确归零，保证推到一端后该声部绝不会漏进另一端（浮点残差也不保留）。
  if (value === 0) return { left: 1, right: 0 };
  if (value === 1) return { left: 0, right: 1 };
  const angle = value * Math.PI / 2;
  return { left: Math.cos(angle), right: Math.sin(angle) };
}

export function panLabel(pan) {
  const value = normalizePan(pan);
  if (value === 0) return '全左';
  if (value === 1) return '全右';
  if (value === panCenter) return '中央';
  const percent = Math.round((value - panCenter) * 200);
  return (percent < 0 ? '偏左 ' : '偏右 ') + Math.abs(percent) + '%';
}
