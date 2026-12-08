'use strict';
(() => {
  const W = 1280;
  const H = 720;
  const FPS = 30;

  const PAD = Math.round(W * 0.019);
  const GAP = Math.round(W * 0.016);
  const RAD = Math.round(W * 0.0125);
  const STRIP = 0.17;

  const even = (v) => Math.max(2, 2 * Math.floor(v / 2));

  function gridBoxes(n) {
    const cols = Math.ceil(Math.sqrt(n));
    const rows = Math.ceil(n / cols);
    const availW = W - 2 * PAD;
    const availH = H - 2 * PAD;
    const tileW = even(Math.min((availW - (cols - 1) * GAP) / cols, ((availH - (rows - 1) * GAP) / rows) * 16 / 9));
    const tileH = even(tileW * 9 / 16);
    const base = Math.floor(n / rows);
    const extra = n % rows;
    const perRow = Array.from({ length: rows }, (_, r) => base + (r < extra ? 1 : 0));
    const blockH = rows * tileH + (rows - 1) * GAP;
    const y0 = Math.round(PAD + Math.max(0, (availH - blockH) / 2));
    const boxes = [];
    perRow.forEach((size, r) => {
      const rowW = size * tileW + (size - 1) * GAP;
      const x0 = Math.round(PAD + (availW - rowW) / 2);
      for (let c = 0; c < size; c++) {
        boxes.push({ x: x0 + c * (tileW + GAP), y: y0 + r * (tileH + GAP), w: tileW, h: tileH });
      }
    });
    return boxes;
  }

  function spotlightBoxes(n) {
    const availW = W - 2 * PAD;
    const availH = H - 2 * PAD;
    const others = n - 1;
    if (others < 1) return [{ x: PAD, y: PAD, w: even(availW), h: even(availH) }];
    let stripH = even(H * STRIP);
    let tileW = even(stripH * 16 / 9);
    const widest = (availW - (others - 1) * GAP) / others;
    if (tileW > widest) { tileW = even(widest); stripH = even(tileW * 9 / 16); }
    const bigH = even(availH - stripH - GAP);
    const stripY = PAD + bigH + GAP;
    const blockW = others * tileW + (others - 1) * GAP;
    const x0 = Math.round(PAD + Math.max(0, (availW - blockW) / 2));
    const boxes = [{ x: PAD, y: PAD, w: even(availW), h: bigH }];
    for (let i = 0; i < others; i++) boxes.push({ x: Math.round(x0 + i * (tileW + GAP)), y: stripY, w: tileW, h: stripH });
    return boxes;
  }

  function columnBoxes(n) {
    const availW = W - 2 * PAD;
    const h = even(H - 2 * PAD);
    const w = even((availW - (n - 1) * GAP) / n);
    const x0 = Math.round(PAD + (availW - (n * w + (n - 1) * GAP)) / 2);
    return Array.from({ length: n }, (_, i) => ({ x: x0 + i * (w + GAP), y: PAD, w, h }));
  }

  function boxesFor(n, spotIndex, layout) {
    if (n < 1) return [];
    if (layout === 'columns') return columnBoxes(n);
    if (n === 1 || spotIndex < 0 || spotIndex >= n) return gridBoxes(n);
    const boxes = spotlightBoxes(n);
    const out = new Array(n);
    out[spotIndex] = boxes[0];
    let next = 1;
    for (let i = 0; i < n; i++) if (i !== spotIndex) out[i] = boxes[next++];
    return out;
  }

  function shareBoxes(nFaces) {
    const boxes = spotlightBoxes(nFaces + 1);
    return { screen: boxes[0], faces: boxes.slice(1) };
  }

  const roundClip = (x, b) => { x.beginPath(); x.roundRect(b.x, b.y, b.w, b.h, RAD); x.clip(); };
  const ready = (v) => !!v && v.readyState >= 2 && v.videoWidth > 0;

  function drawFit(x, src, sw, sh, b, mode, zoom = 1) {
    if (!sw || !sh) return;
    const z = Math.min(3, Math.max(1, Number(zoom) || 1));
    const scale = (mode === 'fit' ? Math.min(b.w / sw, b.h / sh) : Math.max(b.w / sw, b.h / sh)) * z;
    const w = sw * scale;
    const h = sh * scale;
    if (mode === 'fit') { x.fillStyle = '#000'; x.fillRect(b.x, b.y, b.w, b.h); }
    x.drawImage(src, b.x + (b.w - w) / 2, b.y + (b.h - h) / 2, w, h);
  }


  function stripWidth(layout, n, b) {
    return layout === 'columns' && n > 1 ? (gridBoxes(n)[0] || b).w : b.w;
  }

  function drawNameStrip(x, b, name, accent, tagline, colour, refW = b.w) {
    const text = String(name || '').trim();
    if (!text) return;
    const second = String(tagline || '').trim();
    const s = refW / 1280;
    const size = Math.max(13, Math.round(52 * s));
    const small = Math.round(size * 0.66);
    const padX = Math.round(size * 0.72);
    const padY = Math.round(size * 0.46);
    x.font = `600 ${size}px "Manrope", system-ui, sans-serif`;
    const w1 = x.measureText(text).width;
    x.font = `500 ${small}px "Manrope", system-ui, sans-serif`;
    const w2 = second ? x.measureText(second).width : 0;
    const w = Math.min(b.w * 0.88, Math.max(w1, w2) + padX * 2);
    const lines = size + (second ? Math.round(small * 1.25) : 0);
    const h = lines + padY * 2;
    const bx = b.x + Math.round(size * 0.5);
    const by = b.y + b.h - h - Math.round(size * 0.5);
    x.save();
    x.fillStyle = colour || '#1E2028';
    x.beginPath();
    x.roundRect(bx, by, w, h, Math.round(size * 0.28));
    x.fill();
    x.fillStyle = readable(colour || '#1E2028');
    x.textBaseline = 'top';
    x.font = `600 ${size}px "Manrope", system-ui, sans-serif`;
    x.fillText(text, bx + padX, by + padY - Math.round(size * 0.08), w - padX * 2);
    if (second) {
      x.font = `500 ${small}px "Manrope", system-ui, sans-serif`;
      x.globalAlpha = 0.86;
      x.fillText(second, bx + padX, by + padY + size + Math.round(small * 0.1), w - padX * 2);
    }
    x.restore();
  }

  const FACE_MIN = 14;
  function drawFaceName(x, b, name) {
    const text = String(name || '').trim();
    if (!text) return;
    const room = b.w * 0.84;
    const font = (px) => `700 ${px}px "Manrope", system-ui, sans-serif`;
    let size = Math.max(FACE_MIN, Math.min(56, Math.round(Math.min(b.w * 0.09, b.h * 0.16))));
    x.font = font(size);
    let w = x.measureText(text).width;
    if (w > room) { size = Math.max(FACE_MIN, Math.floor((size * room) / w)); x.font = font(size); w = x.measureText(text).width; }
    let out = text;
    while (w > room && out.length > 1) { out = out.slice(0, -1); w = x.measureText(`${out.trimEnd()}\u2026`).width; }
    if (out !== text) out = `${out.trimEnd()}\u2026`;
    x.save();
    x.fillStyle = 'rgba(255,255,255,.86)';
    x.textAlign = 'center';
    x.textBaseline = 'middle';
    x.fillText(out, b.x + b.w / 2, b.y + b.h / 2);
    x.restore();
  }

  function readable(hex) {
    const n = parseInt(String(hex).slice(1), 16);
    if (!Number.isFinite(n)) return '#fafafa';
    const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
    const l = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
    return (l + 0.05) / 0.05278 > 1.006 / (l + 0.05) ? '#09090b' : '#fafafa';
  }

  function drawTitleBlock(x, t, { logo, name, accent }) {
    if (!t || t.show === false) return null;
    const wantLogo = logo && logo.naturalWidth;
    const wantName = String(name || '').trim();
    if (!wantLogo && !wantName) return null;
    const scale = Math.min(2.5, Math.max(0.5, Number(t.scale) || 1));
    const unit = Math.round(W * 0.055 * scale);
    const size = Math.round(unit * 0.62);
    const padX = Math.round(unit * 0.42);
    const padY = Math.round(unit * 0.3);
    const gap = wantLogo && wantName ? Math.round(unit * 0.34) : 0;
    const place = t.place || 'left';
    const stacked = place === 'top' || place === 'bottom';
    x.save();
    x.font = `700 ${size}px "Manrope", system-ui, sans-serif`;
    const textW = wantName ? Math.min(W * 0.5, x.measureText(name).width) : 0;
    const logoW = wantLogo ? unit : 0;
    const logoH = wantLogo ? Math.round(unit * (logo.naturalHeight / logo.naturalWidth)) : 0;
    const innerW = stacked ? Math.max(textW, logoW) : textW + logoW + gap;
    const innerH = stacked ? (wantLogo ? logoH : 0) + (wantName ? size : 0) + gap : Math.max(logoH, size);
    const bw = innerW + padX * 2;
    const bh = innerH + padY * 2;
    const px = Number(t.pos && t.pos.x);
    const py = Number(t.pos && t.pos.y);
    const bx = Math.round((W - bw) * (Number.isFinite(px) ? Math.min(1, Math.max(0, px)) : 0.5));
    const by = Math.round((H - bh) * (Number.isFinite(py) ? Math.min(1, Math.max(0, py)) : 0.015));
    const own = /^#[0-9a-fA-F]{6}$/.test(String(t.colour || '')) ? t.colour : '#1E2028';
    x.fillStyle = own;
    x.beginPath();
    x.roundRect(bx, by, bw, bh, Math.round(unit * 0.28));
    x.fill();
    const ix = bx + padX;
    const iy = by + padY;
    const put = (what, left, top) => {
      if (what === 'logo') x.drawImage(logo, Math.round(left), Math.round(top), logoW, logoH);
      else {
        x.fillStyle = readable(own);
        const m = x.measureText(name);
        const ink = (m.actualBoundingBoxAscent || size * 0.72) + (m.actualBoundingBoxDescent || 0);
        x.textBaseline = 'alphabetic';
        x.fillText(name, Math.round(left), Math.round(top + size / 2 - ink / 2 + (m.actualBoundingBoxAscent || size * 0.72)), textW);
      }
    };
    if (stacked) {
      const first = place === 'top' ? 'logo' : 'name';
      const firstH = first === 'logo' ? logoH : size;
      const firstW = first === 'logo' ? logoW : textW;
      const secondW = first === 'logo' ? textW : logoW;
      if ((first === 'logo' && wantLogo) || (first === 'name' && wantName)) put(first, ix + (innerW - firstW) / 2, iy);
      const secondTop = iy + ((first === 'logo' && wantLogo) || (first === 'name' && wantName) ? firstH + gap : 0);
      const second = first === 'logo' ? 'name' : 'logo';
      if ((second === 'logo' && wantLogo) || (second === 'name' && wantName)) put(second, ix + (innerW - secondW) / 2, secondTop);
    } else {
      const logoLeft = place === 'left' ? ix : ix + textW + gap;
      const nameLeft = place === 'left' ? ix + logoW + gap : ix;
      if (wantLogo) put('logo', logoLeft, iy + (innerH - logoH) / 2);
      if (wantName) put('name', nameLeft, iy + (innerH - size) / 2);
    }
    x.restore();
    return { x: bx, y: by, w: bw, h: bh };
  }

  function drawSubscribe(x) {
    const em = W * (20.8 / 1280);
    const padX = 1.6 * em, padY = 0.9 * em, gap = 1.4 * em;
    x.save();
    x.font = `800 ${1.25 * em}px "Manrope", sans-serif`;
    const btnText = tmSay('Subscribe');
    const btnW = x.measureText(btnText).width + 2.4 * em, btnH = 1.25 * em + 1.1 * em;
    const bell = 2.1 * em;
    const l2 = tmSay('Subscribe and turn on');
    const l3 = tmSay('Notifications');
    x.font = `700 ${em}px "Manrope", sans-serif`;
    const textW = Math.max(x.measureText(l2).width, x.measureText(l3).width);
    const textH = 0.9 * em * 1.15 * 2;
    const w = padX * 2 + btnW + gap + bell + gap + textW;
    const h = padY * 2 + Math.max(btnH, bell, textH);
    const px = (W - w) / 2, py = H - 20 - h;
    x.fillStyle = 'rgba(17, 19, 24, 0.92)';
    x.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    x.lineWidth = 1;
    x.beginPath(); x.roundRect(px, py, w, h, 1.2 * em); x.fill(); x.stroke();
    let cx = px + padX;
    const cy = py + h / 2;
    const grad = x.createLinearGradient(cx, cy - btnH / 2, cx + btnW, cy + btnH / 2);
    grad.addColorStop(0, '#ff3b30'); grad.addColorStop(1, '#e60023');
    x.fillStyle = grad;
    x.beginPath(); x.roundRect(cx, cy - btnH / 2, btnW, btnH, 999); x.fill();
    x.fillStyle = '#fff';
    x.font = `800 ${1.25 * em}px "Manrope", sans-serif`;
    x.textBaseline = 'middle'; x.textAlign = 'center';
    x.fillText(btnText, cx + btnW / 2, cy + 1);
    cx += btnW + gap;
    x.strokeStyle = '#fbc711'; x.fillStyle = '#fbc711'; x.lineWidth = 0.14 * em;
    x.lineCap = 'round'; x.lineJoin = 'round';
    const bx = cx + bell / 2, by = cy, r = bell * 0.34;
    x.beginPath();
    x.arc(bx, by - r * 0.15, r, Math.PI, 0);
    x.lineTo(bx + r, by + r * 0.55);
    x.lineTo(bx + r * 1.25, by + r * 0.85);
    x.lineTo(bx - r * 1.25, by + r * 0.85);
    x.lineTo(bx - r, by + r * 0.55);
    x.closePath(); x.stroke();
    x.beginPath(); x.arc(bx, by + r * 1.15, r * 0.28, 0, Math.PI * 2); x.fill();
    cx += bell + gap;
    x.fillStyle = '#fff'; x.textAlign = 'left';
    let ty = cy - textH / 2 + em * 0.52;
    x.fillStyle = 'rgba(255,255,255,0.85)';
    x.font = `500 ${0.9 * em}px "Manrope", sans-serif`; x.fillText(l2, cx, ty);
    ty += 0.9 * em * 1.15;
    x.fillStyle = '#fff';
    x.font = `800 ${0.9 * em}px "Manrope", sans-serif`; x.fillText(l3, cx, ty);
    x.restore();
  }

  function drawAd(x, img) {
    if (!img || !img.naturalWidth) return;
    const maxW = W * 0.7, maxH = H * 0.22;
    const k = Math.min(maxW / img.naturalWidth, maxH / img.naturalHeight);
    const w = Math.round(img.naturalWidth * k), h = Math.round(img.naturalHeight * k);
    const px = Math.round((W - w) / 2), py = H - 20 - h;
    x.save();
    x.beginPath(); x.roundRect(px, py, w, h, Math.round(W * 0.01)); x.clip();
    x.drawImage(img, px, py, w, h);
    x.restore();
  }

  function slotImage(st, slot, value) {
    const url = st.pictureUrl(value);
    const c = st[slot];
    if (c.key !== url) {
      c.key = url;
      c.img = null;
      if (url) {
        const img = new Image();
        img.onload = () => { if (c.key === url) c.img = img; };
        img.src = url;
      }
    }
    return c.img;
  }

  function drawBackdrop(x, st, f) {
    x.fillStyle = (f.backdrop && (f.backdrop.kind === 'colour' || f.backdrop.kind === 'pattern') && f.backdrop.value) || '#09090b';
    x.fillRect(0, 0, W, H);
    if (f.backdrop && f.backdrop.kind === 'pattern' && f.logo) {
      const img = slotImage(st, 'mark', f.logo);
      if (img && img.naturalWidth) {
        const size = Math.round(W / 12);
        const h = Math.round(size * (img.naturalHeight / img.naturalWidth));
        const step = size * 2;
        x.save();
        x.globalAlpha = 0.12;
        for (let row = 0, y = -h; y < H + h; row += 1, y += Math.round(h * 2)) {
          for (let px = (row % 2) * size - size; px < W + size; px += step) x.drawImage(img, px, y, size, h);
        }
        x.restore();
      }
    }
    if (f.backdrop && f.backdrop.kind === 'picture' && f.backdrop.value) {
      const img = slotImage(st, 'backdrop', f.backdrop.value);
      if (img) drawFit(x, img, img.naturalWidth, img.naturalHeight, { x: 0, y: 0, w: W, h: H }, 'crop');
    }
  }

  function drawPeople(x, f, accent) {
    const people = f.people || [];
    const sharing = f.share && ready(f.share.video);
    let boxes;
    if (sharing) {
      const sl = shareBoxes(people.length);
      x.save();
      roundClip(x, sl.screen);
      drawFit(x, f.share.video, f.share.video.videoWidth, f.share.video.videoHeight, sl.screen, 'fit');
      x.restore();
      boxes = sl.faces;
    } else {
      const spot = f.layout === 'spotlight' ? people.findIndex((p) => p.id === f.spotlight) : -1;
      boxes = boxesFor(people.length, spot, f.layout);
    }

    people.forEach((p, i) => {
      const b = boxes[i];
      if (!b) return;
      x.save();
      roundClip(x, b);
      if (ready(p.video)) drawFit(x, p.video, p.video.videoWidth, p.video.videoHeight, b, 'crop', p.zoom);
      else { x.fillStyle = '#1e2127'; x.fillRect(b.x, b.y, b.w, b.h); if (f.lowerThirds) drawFaceName(x, b, p.name); }
      if (f.lowerThirds && ready(p.video)) drawNameStrip(x, b, p.name, accent, p.tagline, p.colour, stripWidth(f.layout, people.length, b));
      x.restore();
    });
  }

  function drawClip(x, f) {
    const clipA = f.clip && ready(f.clip.video) ? Math.max(0, Math.min(1, f.clip.alpha ?? 1)) : 0;
    if (clipA > 0) {
      x.save();
      x.globalAlpha = clipA;
      x.fillStyle = '#000';
      x.fillRect(0, 0, W, H);
      drawFit(x, f.clip.video, f.clip.video.videoWidth, f.clip.video.videoHeight, { x: 0, y: 0, w: W, h: H }, 'fit');
      x.restore();
    }
    return clipA;
  }

  function wrapLines(x, text, width, max) {
    const out = [];
    let line = '';
    for (const word of String(text).split(/\s+/)) {
      const next = line ? `${line} ${word}` : word;
      if (x.measureText(next).width <= width || !line) { line = next; continue; }
      out.push(line);
      line = word;
      if (out.length === max) break;
    }
    if (out.length < max && line) out.push(line);
    else if (line && out.length === max) out[max - 1] = `${out[max - 1].replace(/\s+\S*$/, '')}\u2026`;
    return out;
  }

  function drawChatLine(x, line, accent) {
    if (!line || !line.text) return;
    const size = Math.round(H * 0.038);
    const pad = Math.round(size * 0.7);
    const w = Math.round(W * 0.84);
    const bx = Math.round((W - w) / 2);
    x.save();
    x.font = `500 ${size}px "Manrope", system-ui, sans-serif`;
    const lines = wrapLines(x, line.text, w - pad * 2, 2);
    const h = pad * 2 + Math.round(size * 1.15) * (lines.length + 1);
    const by = H - h - Math.round(H * 0.05);
    x.fillStyle = 'rgba(20, 22, 28, 0.92)';
    x.beginPath();
    x.roundRect(bx, by, w, h, Math.round(size * 0.3));
    x.fill();
    x.textBaseline = 'top';
    x.fillStyle = accent;
    x.font = `700 ${size}px "Manrope", system-ui, sans-serif`;
    x.fillText(String(line.name || ''), bx + pad, by + pad, w - pad * 2);
    x.fillStyle = '#FFFFFF';
    x.font = `500 ${size}px "Manrope", system-ui, sans-serif`;
    lines.forEach((l, i) => x.fillText(l, bx + pad, by + pad + Math.round(size * 1.15) * (i + 1), w - pad * 2));
    x.restore();
  }

  function drawOverlays(x, st, f, accent, clipA) {
    st.titleBox = null;
    if (clipA < 1) {
      x.save();
      x.globalAlpha = 1 - clipA;
      const pick = f.title && f.title.image;
      const image = pick === 'logo' ? f.logo : pick && pick !== 'none' ? pick : '';
      st.titleBox = drawTitleBlock(x, f.title, { logo: image ? slotImage(st, 'titleImage', image) : null, name: f.title && f.title.text, accent });
      if (f.overlay === 'subscribe') drawSubscribe(x);
      else if (f.overlay === 'ad' && f.ad) drawAd(x, slotImage(st, 'ad', f.ad));
      drawChatLine(x, f.chatLine, accent);
      x.restore();
    }
  }

  function tick(fn) {
    const ms = Math.round(1000 / FPS);
    try {
      const url = URL.createObjectURL(new Blob([`let out = false; onmessage = () => { out = false; }; setInterval(() => { if (!out) { out = true; postMessage(0); } }, ${ms});`], { type: 'text/javascript' }));
      const worker = new Worker(url);
      URL.revokeObjectURL(url);
      worker.onmessage = () => { try { fn(); } finally { worker.postMessage(0); } };
      return { stop: () => worker.terminate() };
    } catch {
      const id = setInterval(fn, ms);
      return { stop: () => clearInterval(id) };
    }
  }

  function create({ facts, pictureUrl }) {
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const x = canvas.getContext('2d', { alpha: false });
    x.imageSmoothingQuality = 'high';

    let timer = null;
    let captured = null;
    const st = {
      pictureUrl,
      backdrop: { key: '', img: null },
      mark: { key: '', img: null },
      ad: { key: '', img: null },
      titleImage: { key: '', img: null },
      titleBox: null,
    };

    function draw() {
      const f = facts();
      const accent = f.accent || '#FF5721';
      drawBackdrop(x, st, f);
      drawPeople(x, f, accent);
      drawOverlays(x, st, f, accent, drawClip(x, f));
    }

    return {
      canvas,
      get titleBox() { return st.titleBox; },
      get painting() { return !!timer; },
      drawOnce: draw,
      start() {
        if (timer) return;
        draw();
        timer = tick(draw);
      },
      videoTrack() {
        if (!captured) captured = canvas.captureStream(FPS);
        return captured.getVideoTracks()[0];
      },
      stream(audioTracks) {
        return new MediaStream([this.videoTrack(), ...(audioTracks || [])]);
      },
      stop() {
        if (timer) timer.stop();
        timer = null;
        if (captured) { for (const t of captured.getTracks()) t.stop(); captured = null; }
      },
    };
  }

  window.TalkmorphicMixer = { create, W, H, FPS, stripWidth, boxesFor, shareBoxes, gridBoxes, spotlightBoxes, columnBoxes };
})();
