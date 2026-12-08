'use strict';

function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function rgbToHex([r, g, b]) {
  return '#' + [r, g, b].map((c) => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, '0')).join('');
}
function mix(a, b, t) { return a.map((c, i) => c + (b[i] - c) * t); }
function luminance([r, g, b]) {
  const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
const PAIRS = [
  ['#f34236', '#00bcd3', '#019587'], ['#e8207e', '#019587', '#4bae4f'], ['#9b26ae', '#4bae4f', '#ffea3a'],
  ['#6639ab', '#ffea3a', '#fe9700'], ['#3d51b4', '#ffea3a', '#fe9700'], ['#2295f1', '#fe9700', '#f34236'],
  ['#03a8f3', '#f34236', '#e8207e'], ['#00bcd3', '#f34236', '#e8207e'], ['#019587', '#f34236', '#e8207e'],
  ['#4bae4f', '#9b26ae', '#6639ab'], ['#8ac248', '#9b26ae', '#2295f1'], ['#cbdc38', '#3d51b4', '#2295f1'],
  ['#ffea3a', '#2295f1', '#00bcd3'], ['#ffc006', '#2295f1', '#00bcd3'], ['#fe9700', '#2295f1', '#00bcd3'],
  ['#ff5721', '#00bcd3', '#019587'], ['#795649', '#2295f1', '#fe9700'], ['#9e9d9e', '#2295f1', '#fe9700'],
  ['#607c8b', '#2295f1', '#fe9700'],
];
function picturePair(rgb) {
  const d = (h) => hexToRgb(h).reduce((sum, c, i) => sum + (c - rgb[i]) ** 2, 0);
  return PAIRS.reduce((best, row) => (d(row[0]) < d(best[0]) ? row : best)).slice(1);
}
function accentVars(hex) {
  const rgb = hexToRgb(hex);
  if (!rgb) return '';
  const white = [255, 255, 255], black = [0, 0, 0];
  const onAccent = luminance(rgb) > 0.36 ? rgbToHex(mix(rgb, black, 0.72)) : '#ffffff';
  const [pic1, pic2] = picturePair(rgb);
  return `--accent:${rgbToHex(rgb)};--accent-hover:${rgbToHex(mix(rgb, white, 0.12))};` +
    `--accent-container:${rgbToHex(mix(rgb, black, 0.7))};--on-accent-container:${rgbToHex(mix(rgb, white, 0.6))};` +
    `--on-accent:${onAccent};--pic-1:${pic1};--pic-2:${pic2}`;
}

module.exports = { accentVars, hexToRgb };
