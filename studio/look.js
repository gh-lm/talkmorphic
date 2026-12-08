'use strict';

const LAYOUTS = [['grid', 'Everybody the same size'], ['spotlight', 'One person large'], ['columns', 'Side by side, full height']];
const LAYOUT_IDS = new Set(LAYOUTS.map(([id]) => id));

const LOGO_PLACES = [['left', 'Left of the name'], ['right', 'Right of the name'], ['top', 'Above the name'], ['bottom', 'Below the name']];

const DARK = '#14161a';

const TITLE_COLOUR = '#1E2028';
const PALETTE = [TITLE_COLOUR, '#F34236', '#FE9700', '#FFEA3A', '#4BAE4F', '#019587', '#03A8F3', '#3D51B4', '#9B26AE', '#E8207E', '#795649', '#607C8B'];

const TITLE_TEXT_MAX = 60;

function titleDefaults() {
  return { show: false, colour: TITLE_COLOUR, image: 'none', text: '', place: 'left', pos: { x: 0.5, y: 0.015 }, scale: 1 };
}

function defaults() {
  return { layout: 'grid', spotlight: null, backdrop: { kind: 'colour', value: DARK }, lowerThirds: true, video: true, title: titleDefaults() };
}

function lookOf(session) {
  const saved = (session && session.studio) || {};
  const out = { ...defaults(), ...saved };
  const b = saved.backdrop && ['colour', 'picture', 'pattern'].includes(saved.backdrop.kind) ? saved.backdrop : null;
  out.backdrop = b ? { kind: b.kind, value: String(b.value || '').slice(0, 200) } : { kind: 'colour', value: DARK };
  out.layout = LAYOUT_IDS.has(out.layout) ? out.layout : 'grid';
  out.lowerThirds = out.lowerThirds !== false;
  out.video = out.video !== false;
  out.title = cleanTitle(saved.title);
  out.ad = typeof saved.ad === 'string' ? saved.ad.slice(0, 80) : '';
  out.spotlight = null;
  return out;
}

function clean(patch = {}, current = defaults()) {
  const out = { ...current };
  if (patch.layout !== undefined) out.layout = LAYOUT_IDS.has(patch.layout) ? patch.layout : 'grid';
  if (patch.lowerThirds !== undefined) out.lowerThirds = Boolean(patch.lowerThirds);
  if (patch.video !== undefined) out.video = Boolean(patch.video);
  if (patch.title !== undefined) out.title = cleanTitle({ ...(current.title || titleDefaults()), ...patch.title });
  if (patch.backdropPicture !== undefined || patch.backdropColour !== undefined) {
    const picture = String(patch.backdropPicture || '');
    const colour = /^#[0-9a-fA-F]{6}$/.test(String(patch.backdropColour || '')) ? String(patch.backdropColour) : (current.backdrop && current.backdrop.value) || '#09090b';
    out.backdrop = picture ? { kind: 'picture', value: picture } : { kind: 'colour', value: colour };
  }
  if (patch.adPicture !== undefined) out.ad = String(patch.adPicture || '').slice(0, 80);
  out.spotlight = null;
  return out;
}

function cleanTitle(t) {
  const d = titleDefaults();
  const it = t && typeof t === 'object' ? t : {};
  const num = (v, low, high, fallback) => (Number.isFinite(Number(v)) ? Math.min(high, Math.max(low, Number(v))) : fallback);
  return {
    show: it.show === true,
    image: /^[\w-]{1,80}$/.test(String(it.image || '')) ? String(it.image) : 'none',
    text: String(it.text || '').replace(/\s+/g, ' ').trim().slice(0, TITLE_TEXT_MAX),
    place: LOGO_PLACES.some(([k]) => k === it.place) ? it.place : d.place,
    pos: { x: num(it.pos && it.pos.x, 0, 1, d.pos.x), y: num(it.pos && it.pos.y, 0, 1, d.pos.y) },
    scale: num(it.scale, 0.5, 2.5, 1),
    colour: /^#[0-9a-fA-F]{6}$/.test(String(it.colour || '')) ? String(it.colour) : TITLE_COLOUR,
  };
}

module.exports = { TITLE_TEXT_MAX, TITLE_COLOUR, PALETTE, LAYOUTS, LOGO_PLACES, defaults, titleDefaults, cleanTitle, lookOf, clean };
