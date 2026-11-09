'use strict';
// World-map page: the grid of squares, the three generation modes (prepare -> send), the selected square's versions and the seams. No dependencies.
let SQUARE_UNITS = 8800;          // overwritten from world.json (squareUnits) on load
const $ = id => document.getElementById(id);
const ratioClass = r => r < 1.5 ? 'ok' : r < 3 ? 'mid' : 'bad';      // seam ratio: about 1 is seamless, above 3 a visible seam
const SEAM_COLOR = { ok: '#5fb760', mid: '#d9a632', bad: '#d9573a' };
const unitsText = (x, y) => `units x ${x * SQUARE_UNITS}..${(x + 1) * SQUARE_UNITS}, y ${y * SQUARE_UNITS}..${(y + 1) * SQUARE_UNITS}`;
const STATE_COLOR = { empty: '#4a4e59', planned: '#4f8fe0', generated: '#5fb760', imported: '#a070d0' };

let worldId = null, world = null, seams = {};
let view = { cx: 0.5, cy: 0.5, s: 56 };
let selected = [], primary = null;
let draft = null, busy = false;
const imgCache = new Map();

async function api(path, body) {
  const opt = body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-WorldMap': '1' }, body: JSON.stringify(body) };
  const r = await fetch(path, opt);
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}
function toast(msg, err) {
  const t = $('toast'); t.textContent = msg; t.className = err ? 'err' : ''; t.hidden = false;
  clearTimeout(toast.h); toast.h = setTimeout(() => { t.hidden = true; }, err ? 9000 : 3000);
}
const guard = fn => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message, true); } };
const key = (x, y) => x + ',' + y;
const fileUrl = (rel) => '/files/' + worldId + '/' + rel;
const layerUrl = (x, y, layer, run) => fileUrl('cells/' + x + '_' + y + '/' + layer + '-' + run + '.png');

function getImg(url) {
  let im = imgCache.get(url);
  if (!im) { im = new Image(); im.onload = () => requestAnimationFrame(draw); im.src = url; imgCache.set(url, im); }
  return im;
}
function cellImage(c, layerPref) {
  if (!c) return null;
  const order = layerPref === 'best' ? ['detail', 'plan'] : [layerPref];
  for (const l of order) if (c[l] && c[l].active) return { l, url: null, run: c[l].active };
  return null;
}

// ---------------------------------------------------------------- world loading
async function loadWorlds(select) {
  const r = await api('/api/worlds');
  $('fakeBadge').hidden = !r.fake;
  const sel = $('worldSel');
  sel.innerHTML = r.worlds.map(w => `<option>${w}</option>`).join('');
  if (select && r.worlds.includes(select)) sel.value = select;
  worldId = sel.value || null;
  if (worldId) await loadWorld(); else { world = null; draw(); }
}
async function loadWorld() {
  world = await api('/api/world?id=' + worldId);
  SQUARE_UNITS = world.squareUnits;
  seams = {};
  if (Object.values(world.cells).some(c => c.state === 'generated' || c.state === 'imported')) seams = await api('/api/seams?id=' + worldId);
  $('spend').textContent = `spent $${world.spentUsd.toFixed(3)} of $${world.settings.budgetUsd.toFixed(2)} cap`;
  $('brief').value = world.brief; $('style').value = world.style;
  $('quality').value = world.settings.quality; $('qualityQuick').value = world.settings.quality; $('size').value = world.settings.size; $('zoneSize').value = world.settings.zoneSize; $('budget').value = world.settings.budgetUsd; $('styleRef').checked = world.settings.useStyleRef; $('useMask').checked = world.settings.useMask; $('zoneRefDir').value = world.settings.zoneRefDir;
  $('runs').innerHTML = world.runs.map(r => `<div>${r.id} ${r.mode} <b>${r.status}</b> ${r.costUsd != null ? '$' + r.costUsd : ''} ` +
    (r.status === 'done' && r.mode !== 'import' ? `<a target="_blank" href="${fileUrl('runs/' + r.id + '/out.png')}">out</a> <a target="_blank" href="${fileUrl('runs/' + r.id + '/ref.png')}">ref</a> ` : '') +
    (r.error ? `<span class="bad">${r.error}</span>` : '') + `</div>`).join('') || 'none yet';
  selOverlay = overlayById(selOverlay) ? selOverlay : null; selToken = tokenById(selToken) ? selToken : null;
  renderCell(); renderObjects(); drawMosaic(); draw();
}

// ---------------------------------------------------------------- map canvas
const canvas = $('map'), ctx = canvas.getContext('2d');
function resize() { const r = canvas.getBoundingClientRect(); canvas.width = r.width; canvas.height = r.height; draw(); }
const toScreen = (gx, gy) => [canvas.width / 2 + (gx - view.cx) * view.s, canvas.height / 2 + (gy - view.cy) * view.s];
const toCell = (px, py) => [view.cx + (px - canvas.width / 2) / view.s, view.cy + (py - canvas.height / 2) / view.s];

function windowFor(mode) {
  if (mode === 'plan') return { x0: -4, y0: -4, n: 9 };
  if (!primary) return null;
  return mode === 'extend' ? { x0: primary[0] - 4, y0: primary[1] - 4, n: 9 } : { x0: primary[0] - 0.5, y0: primary[1] - 0.5, n: 2 };
}
// pasted pictures (overlays) and tokens live in world units (1 unit = 1 px of the game's ground); k = screen px per world unit
let editImages = false, selOverlay = null, selToken = null, artNames = [], playerAnchor = [64, 104];
const kScale = () => view.s / SQUARE_UNITS;
const wToScreen = (X, Y) => toScreen(X / SQUARE_UNITS, Y / SQUARE_UNITS);
const wFromScreen = (px, py) => { const [fx, fy] = toCell(px, py); return [fx * SQUARE_UNITS, fy * SQUARE_UNITS]; };
const overlayById = id => world && world.overlays.find(o => o.id === id);
const tokenById = id => world && world.tokens.find(t => t.id === id);
const overlayH = o => o.w * o.nh / o.nw;
const tokenUrl = t => t.kind === 'player' ? '/token/player.png' : '/token/art/' + encodeURIComponent(t.name);

function drawOverlay(o) {
  const im = getImg(fileUrl(o.file)); if (!(im.complete && im.naturalWidth)) return;
  const k = kScale(), [cx, cy] = wToScreen(o.x, o.y);
  ctx.save(); ctx.translate(cx, cy); ctx.rotate(o.rot * Math.PI / 180);
  ctx.drawImage(im, -o.w * k / 2, -overlayH(o) * k / 2, o.w * k, overlayH(o) * k);
  if (o.id === selOverlay) {
    ctx.strokeStyle = '#4fd0e0'; ctx.lineWidth = 2; ctx.strokeRect(-o.w * k / 2, -overlayH(o) * k / 2, o.w * k, overlayH(o) * k);
  }
  ctx.restore();
}
// screen position of a point given in the picture's own frame (screen px from its centre, before rotation)
function overlayPoint(o, a, b) {
  const [cx, cy] = wToScreen(o.x, o.y), r = o.rot * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
  return [cx + a * c - b * s, cy + a * s + b * c];
}
function overlayHandles(o) {
  const k = kScale(), hw = o.w * k / 2, hh = overlayH(o) * k / 2;
  return { corners: [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]].map(([a, b]) => overlayPoint(o, a, b)), rot: overlayPoint(o, 0, -hh - 30), top: overlayPoint(o, 0, -hh) };
}
function drawHandles(o) {
  const h = overlayHandles(o);
  ctx.fillStyle = '#4fd0e0'; ctx.strokeStyle = '#4fd0e0'; ctx.lineWidth = 2;
  for (const [x, y] of h.corners) ctx.fillRect(x - 5, y - 5, 10, 10);
  ctx.beginPath(); ctx.moveTo(h.top[0], h.top[1]); ctx.lineTo(h.rot[0], h.rot[1]); ctx.stroke();
  ctx.beginPath(); ctx.arc(h.rot[0], h.rot[1], 6, 0, 7); ctx.fill();
}
function overlayHit(o, px, py) {
  const k = kScale(), [cx, cy] = wToScreen(o.x, o.y), r = -o.rot * Math.PI / 180, dx = px - cx, dy = py - cy;
  const a = dx * Math.cos(r) - dy * Math.sin(r), b = dx * Math.sin(r) + dy * Math.cos(r);
  return Math.abs(a) <= o.w * k / 2 && Math.abs(b) <= overlayH(o) * k / 2;
}
// a token's screen rect: sprite px at the game's scale, feet (the anchor) on its position
function tokenRect(t) {
  const im = getImg(tokenUrl(t)), k = kScale(); if (!(im.complete && im.naturalWidth)) return null;
  const [ax, ay] = t.kind === 'player' ? playerAnchor : [im.naturalWidth / 2, im.naturalHeight], [sx, sy] = wToScreen(t.x, t.y);
  return { im, x: sx - ax * k, y: sy - ay * k, w: im.naturalWidth * k, h: im.naturalHeight * k, fx: sx, fy: sy };
}
function drawToken(t) {
  const r = tokenRect(t); if (!r) return;
  if (r.h >= 6) ctx.drawImage(r.im, r.x, r.y, r.w, r.h);
  else { ctx.fillStyle = '#ff5050'; ctx.beginPath(); ctx.arc(r.fx, r.fy - 3, 3.5, 0, 7); ctx.fill(); }      // too small to see: a red dot at its feet
  if (t.id === selToken) { ctx.strokeStyle = '#ffd24a'; ctx.lineWidth = 2; ctx.strokeRect(Math.min(r.x, r.fx - 8), Math.min(r.y, r.fy - 14), Math.max(r.w, 16), Math.max(r.h, 16)); }
}
function tokenHit(px, py) {
  for (const t of [...world.tokens].reverse()) {
    const r = tokenRect(t); if (!r) continue;
    const x0 = Math.min(r.x, r.fx - 8), y0 = Math.min(r.y, r.fy - 14), w = Math.max(r.w, 16), h = Math.max(r.h, 16);
    if (px >= x0 && px <= x0 + w && py >= y0 && py <= y0 + h) return t;
  }
  return null;
}

// the level-designer's map of a square, from the game's own bake tiles (lod0 = 1 px per world unit): the level is picked by zoom like the client does, tiles are
// clipped to the square. Falls back to the stored picture when a design has no tiles.
const LOD_OVERSAMPLE = 4;
function drawDesign(c, gx, gy, sx, sy, s, alpha) {
  ctx.globalAlpha = alpha;
  const T = c.designTiles, k = view.s / SQUARE_UNITS;            // screen px per world unit
  if (T) {
    // the coarser levels only when zoomed far out: a level must have at least LOD_OVERSAMPLE times the screen's pixels per unit (lod0 stays until about 1 px per 4 units)
    const lod = [...T.lods].sort((a, b) => a.ppu - b.ppu).find(l => l.ppu >= k * LOD_OVERSAMPLE) || T.lods.reduce((a, b) => (a.ppu > b.ppu ? a : b));
    const span = T.tile / lod.ppu;
    ctx.save(); ctx.beginPath(); ctx.rect(sx, sy, s, s); ctx.clip();
    for (let col = lod.c0; col <= lod.c1; col++) for (let row = lod.r0; row <= lod.r1; row++) {
      const [tx, ty] = wToScreen(lod.origin[0] + col * span, lod.origin[1] + row * span), ts = span * k;
      if (tx > canvas.width || ty > canvas.height || tx + ts < 0 || ty + ts < 0) continue;
      const im = getImg(fileUrl('designs/' + gx + '_' + gy + '/' + c.design.active + '/tiles/lod' + lod.index + '/t_' + col + '_' + row + '.webp'));
      if (im.complete && im.naturalWidth) ctx.drawImage(im, tx, ty, ts + 0.5, ts + 0.5);
    }
    ctx.restore();
  } else {
    const im = getImg(layerUrl(gx, gy, 'design', c.design.active));
    if (im.complete && im.naturalWidth) ctx.drawImage(im, sx, sy, s, s);
  }
  ctx.globalAlpha = 1;
}
function draw() {
  ctx.fillStyle = '#101114'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (!world) return;
  const layerPref = $('layerSel').value;
  const [ax, ay] = toCell(0, 0), [bx, by] = toCell(canvas.width, canvas.height);
  if (!editImages) world.overlays.forEach(drawOverlay);           // under the tiles, like in the reference
  for (let gy = Math.floor(ay); gy <= Math.floor(by); gy++) for (let gx = Math.floor(ax); gx <= Math.floor(bx); gx++) {
    const [sx, sy] = toScreen(gx, gy), s = view.s, c = world.cells[key(gx, gy)];
    const pick = cellImage(c, layerPref);
    if (pick && pick.l === 'design') drawDesign(c, gx, gy, sx, sy, s, 1);
    else if (pick) {
      const im = getImg(layerUrl(gx, gy, pick.l, pick.run));
      if (im.complete && im.naturalWidth) ctx.drawImage(im, sx, sy, s, s);
      else { ctx.fillStyle = '#2a2d35'; ctx.fillRect(sx, sy, s, s); }
    } else if (!world.overlays.length) { ctx.fillStyle = '#1a1c21'; ctx.fillRect(sx, sy, s, s); }
    if (c && c.design && c.design.active && $('designOver').checked && layerPref !== 'design') {        // the level-designer's map over the picture, with the slider's opacity
      drawDesign(c, gx, gy, sx, sy, s, $('designOpacity').value / 100);
    }
    const st = c ? c.state : 'empty';
    ctx.lineWidth = st === 'empty' ? 1 : 2; ctx.strokeStyle = STATE_COLOR[st];
    ctx.setLineDash(c && c.stale ? [5, 3] : []);
    if (c && c.stale) ctx.strokeStyle = '#d9a632';
    ctx.strokeRect(sx + 1, sy + 1, s - 2, s - 2); ctx.setLineDash([]);
    if (c && (c.designed || c.designPending)) {          // a filled dot = a level-designer's map exists, a ring = a design is in progress
      ctx.strokeStyle = '#e0a040'; ctx.fillStyle = '#e0a040'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(sx + s - 10, sy + 10, 5, 0, 7);
      if (c.designed) ctx.fill(); else ctx.stroke();
    }
    if (s > 34) { ctx.fillStyle = '#ffffffb0'; ctx.font = '11px system-ui'; ctx.fillText(gx + ',' + gy, sx + 4, sy + 13); }
  }
  if (editImages) world.overlays.forEach(drawOverlay);
  const picked = overlayById(selOverlay); if (picked) drawHandles(picked);
  if ($('seamsOn').checked) for (const [k, v] of Object.entries(seams)) {
    const [x, y, axis] = k.split(','); const [sx, sy] = toScreen(+x, +y), s = view.s;
    ctx.strokeStyle = SEAM_COLOR[ratioClass(v.ratio)]; ctx.lineWidth = 6;
    ctx.beginPath();
    if (axis === 'E') { ctx.moveTo(sx + s, sy + 4); ctx.lineTo(sx + s, sy + s - 4); } else { ctx.moveTo(sx + 4, sy + s); ctx.lineTo(sx + s - 4, sy + s); }
    ctx.stroke();
  }
  for (const [gx, gy] of selected) { const [sx, sy] = toScreen(gx, gy); ctx.strokeStyle = '#fff'; ctx.lineWidth = 3; ctx.strokeRect(sx + 2, sy + 2, view.s - 4, view.s - 4); }
  const w = windowFor(document.querySelector('input[name=mode]:checked').value);
  if (w) { const [sx, sy] = toScreen(w.x0, w.y0); ctx.strokeStyle = '#e0a040'; ctx.lineWidth = 3; ctx.setLineDash([10, 6]); ctx.strokeRect(sx, sy, w.n * view.s, w.n * view.s); ctx.setLineDash([]); }
  world.tokens.forEach(drawToken);
}

// drag = what the mouse is doing: pan, a token, a picture (move / scale / rotate)
let drag = null;
function startDrag(e) {
  const px = e.offsetX, py = e.offsetY, base = { x: px, y: py, moved: false };
  const t = world && tokenHit(px, py);
  if (t) { selToken = t.id; selOverlay = null; renderObjects(); draw(); return { ...base, kind: 'token', id: t.id, dx: 0, dy: 0 }; }
  if (world) {
    const sel = overlayById(selOverlay);
    if (sel) {          // the selected picture's handles work without Shift
      const h = overlayHandles(sel), near = ([x, y]) => Math.hypot(px - x, py - y) < 10;
      if (near(h.rot)) return { ...base, kind: 'rotate', id: sel.id };
      if (h.corners.some(near)) { const [cx, cy] = wToScreen(sel.x, sel.y); return { ...base, kind: 'scale', id: sel.id, w0: sel.w, d0: Math.hypot(px - cx, py - cy) }; }
    }
    if (e.shiftKey) {   // Shift picks a picture (topmost first) and drags it; without Shift a click picks a square
      const hit = [...world.overlays].reverse().find(o => overlayHit(o, px, py));
      if (hit) { selOverlay = hit.id; selToken = null; renderObjects(); draw(); const [wx, wy] = wFromScreen(px, py); return { ...base, kind: 'move', id: hit.id, gx: wx - hit.x, gy: wy - hit.y }; }
    }
  }
  return { ...base, kind: 'pan', cx: view.cx, cy: view.cy };
}
canvas.addEventListener('mousedown', e => { if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur(); drag = startDrag(e); canvas.style.cursor = 'grabbing'; });
canvas.addEventListener('mousemove', e => {
  if (drag) {
    const px = e.offsetX, py = e.offsetY;
    if (Math.abs(px - drag.x) + Math.abs(py - drag.y) > 4) drag.moved = true;
    if (drag.moved) {
      if (drag.kind === 'pan') { view.cx = drag.cx - (px - drag.x) / view.s; view.cy = drag.cy - (py - drag.y) / view.s; }
      else if (drag.kind === 'token') { const t = tokenById(drag.id), [wx, wy] = wFromScreen(px, py); t.x = wx; t.y = wy; }
      else {
        const o = overlayById(drag.id), [cx, cy] = wToScreen(o.x, o.y);
        if (drag.kind === 'move') { const [wx, wy] = wFromScreen(px, py); o.x = wx - drag.gx; o.y = wy - drag.gy; }
        else if (drag.kind === 'scale') o.w = Math.max(10, drag.w0 * Math.hypot(px - cx, py - cy) / drag.d0);
        else { let r = Math.atan2(py - cy, px - cx) * 180 / Math.PI + 90; if (e.shiftKey) r = Math.round(r / 15) * 15; o.rot = ((r % 360) + 360) % 360; }
      }
      draw();
    }
  }
  const [fx, fy] = toCell(e.offsetX, e.offsetY), gx = Math.floor(fx), gy = Math.floor(fy);
  $('hover').textContent = `square ${gx},${gy}   ` + unitsText(gx, gy) + `   at ${Math.round(fx * SQUARE_UNITS)}, ${Math.round(fy * SQUARE_UNITS)}`;
});
window.addEventListener('mouseup', guard(async e => {
  canvas.style.cursor = 'grab';
  const d = drag; drag = null; if (!d) return;
  if (!d.moved) { if (d.kind === 'pan' && e.target === canvas) clickAt(e.offsetX, e.offsetY, e.ctrlKey || e.metaKey); return; }
  if (d.kind === 'token') { const t = tokenById(d.id); await edit('/api/token_update', { tid: t.id, x: t.x, y: t.y }); }
  else if (d.kind !== 'pan') { const o = overlayById(d.id); await edit('/api/overlay_update', { oid: o.id, fields: { x: o.x, y: o.y, w: o.w, rot: o.rot } }); }
}));
canvas.addEventListener('wheel', e => {
  e.preventDefault();
  const [fx, fy] = toCell(e.offsetX, e.offsetY), k = e.deltaY < 0 ? 1.15 : 1 / 1.15;
  view.s = Math.max(8, Math.min(120000, view.s * k));
  view.cx = fx - (e.offsetX - canvas.width / 2) / view.s; view.cy = fy - (e.offsetY - canvas.height / 2) / view.s; draw();
}, { passive: false });
function clickAt(px, py, shift) {
  const [fx, fy] = toCell(px, py), c = [Math.floor(fx), Math.floor(fy)];
  if (shift) { const i = selected.findIndex(s => s[0] === c[0] && s[1] === c[1]); if (i >= 0) selected.splice(i, 1); else selected.push(c); }
  else selected = [c];
  selOverlay = null; selToken = null;
  primary = c; renderCell(); renderObjects(); drawMosaic(); draw();
}

// ---------------------------------------------------------------- pasted pictures, tokens, Delete
// a text / number box or the prompt has the keyboard: Delete and paste belong to it (a select, a checkbox or a button must not swallow them)
function typingInField() {
  const a = document.activeElement || {};
  return a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && !['checkbox', 'radio', 'button'].includes(a.type));
}
// every change of an object goes to the server, which answers with the world as the page needs it
async function edit(path, body) {
  const keepO = selOverlay, keepT = selToken;
  world = await api(path, { id: worldId, ...body });
  selOverlay = overlayById(keepO) ? keepO : null; selToken = tokenById(keepT) ? keepT : null;
  renderObjects(); draw();
}
function setEditImages(on) { editImages = on; $('editImages').checked = on; draw(); }
function viewCentre() { return [Math.round(view.cx * SQUARE_UNITS), Math.round(view.cy * SQUARE_UNITS)]; }
document.addEventListener('paste', guard(async e => {
  if (!world || typingInField()) return;
  const item = [...(e.clipboardData ? e.clipboardData.items : [])].find(i => i.type.startsWith('image/'));
  if (!item) return;
  e.preventDefault();
  const data = await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1]); r.onerror = no; r.readAsDataURL(item.getAsFile()); });
  const [x, y] = viewCentre();
  await edit('/api/overlay_add', { data, x, y });
  selOverlay = world.overlays[world.overlays.length - 1].id; selToken = null; renderObjects(); draw();
  toast('picture pasted and selected: Shift+drag moves it, corners scale, the round handle rotates, Del removes');
}));
document.addEventListener('keydown', guard(async e => {
  if (e.key !== 'Delete' || !world || typingInField()) return;
  if (selToken) await edit('/api/token_delete', { tid: selToken });
  else if (selOverlay) await edit('/api/overlay_delete', { oid: selOverlay });
  else if (selected.length) { await api('/api/clear', { id: worldId, cells: selected, layer: 'auto' }); await loadWorld(); }
}));
function renderObjects() {
  const o = overlayById(selOverlay), t = tokenById(selToken);
  $('objInfo').innerHTML = o ? `Picture ${o.id} (${world.overlays.indexOf(o) + 1} of ${world.overlays.length}, drawn ${world.overlays.indexOf(o) === 0 ? 'lowest' : 'above the earlier ones'})` :
    t ? `Token ${t.id} (${t.kind === 'player' ? 'player' : t.name}) at ${Math.round(t.x)}, ${Math.round(t.y)}; Del removes it` :
      world ? `${world.overlays.length} pasted picture(s), ${world.tokens.length} token(s)` : '';
  $('ovFields').hidden = !o;
  if (o) for (const f of ['x', 'y', 'w', 'rot']) { const el = $('ov_' + f); if (document.activeElement !== el) el.value = Math.round(o[f] * 10) / 10; }
}
for (const f of ['x', 'y', 'w', 'rot']) $('ov_' + f).onchange = guard(async () => edit('/api/overlay_update', { oid: selOverlay, fields: { [f]: parseFloat($('ov_' + f).value) } }));
$('ovDelete').onclick = guard(async () => edit('/api/overlay_delete', { oid: selOverlay }));
$('ovUp').onclick = guard(async () => edit('/api/overlay_move', { oid: selOverlay, step: 1 }));
$('ovDown').onclick = guard(async () => edit('/api/overlay_move', { oid: selOverlay, step: -1 }));
$('editImages').onchange = () => setEditImages($('editImages').checked);
async function addToken(kind, name) {
  const [x, y] = viewCentre();
  await edit('/api/token_add', { kind, name, x, y });
  selToken = world.tokens[world.tokens.length - 1].id; selOverlay = null; renderObjects(); draw();
}
$('addPlayer').onclick = guard(() => addToken('player'));
function zoomGame() {           // 1 world unit = 1 screen px: the token is as big as on the game's screen at zoom 1
  const t = tokenById(selToken) || (world.tokens.length ? world.tokens[world.tokens.length - 1] : null);
  view.s = SQUARE_UNITS;
  if (t) { view.cx = t.x / SQUARE_UNITS; view.cy = (t.y - 40) / SQUARE_UNITS; }
  draw();
}
$('zoomGame').onclick = zoomGame;
$('zoomFit').onclick = () => { view = { cx: 0.5, cy: 0.5, s: Math.min(canvas.width, canvas.height) / 9 }; draw(); };
$('artDetails').addEventListener('toggle', guard(async () => {
  if (!$('artDetails').open || artNames.length) return;
  const r = await api('/api/art_tokens'); artNames = r.names; playerAnchor = r.player.anchor;
  $('artList').innerHTML = artNames.map(n => `<img loading="lazy" title="${n}" data-n="${n}" src="/token/art/${encodeURIComponent(n)}">`).join('');
  $('artList').onclick = guard(async e => { if (e.target.dataset.n) await addToken('art', e.target.dataset.n); });
}));

// ---------------------------------------------------------------- selected square
function renderCell() {
  const box = $('cellInfo');
  if (!world || !primary) { box.textContent = 'Nothing selected.'; $('selName').textContent = ''; renderDesign(); return; }
  const [x, y] = primary, c = world.cells[key(x, y)];
  $('selName').textContent = `${x},${y}`;
  let h = `<div class="small">state <b>${c ? c.state : 'empty'}</b>${c && c.stale ? ' (plan changed after the detail was drawn)' : ''}; ${unitsText(x, y)}; ${selected.length} selected</div>`;
  for (const layer of ['plan', 'detail', 'design']) {
    const L = c && c[layer];
    h += `<div class="layer"><b>${layer}</b> `;
    if (!L || !L.versions.length) { h += '<span class="small">none</span></div>'; continue; }
    h += `<span class="small">active ${L.active || '(cleared)'}</span> <button data-clear="${layer}">clear</button><div class="thumbs">` +
      L.versions.map(r => `<img data-layer="${layer}" data-run="${r}" class="${r === L.active ? 'active' : ''}" title="${r}" src="${layerUrl(x, y, layer, r)}">`).join('') + '</div></div>';
  }
  const mine = Object.entries(seams).filter(([k]) => { const [sx, sy, ax] = k.split(','); return (+sx === x && +sy === y) || (ax === 'E' && +sx === x - 1 && +sy === y) || (ax === 'S' && +sx === x && +sy === y - 1); });
  $('seamList').innerHTML = mine.length ? 'Seams (border step / step inside the squares = ratio; about 1 is seamless, above 3 is a visible seam):<br>' + mine.map(([k, v]) => {
    const [sx, sy, ax] = k.split(','); const cls = ratioClass(v.ratio);
    return `<span class="${cls}">${sx},${sy} ${ax === 'E' ? '→' : '↓'} ratio ${v.ratio}</span> (${v.edge} / ${v.inner})`;
  }).join('<br>') : 'No seam data: two neighbouring squares both need a detail picture.';
  box.innerHTML = h;
  renderDesign();
  box.querySelectorAll('img[data-run]').forEach(im => im.onclick = guard(async () => { world = await api('/api/activate', { id: worldId, x, y, layer: im.dataset.layer, run: im.dataset.run }); await loadWorld(); }));
  box.querySelectorAll('button[data-clear]').forEach(b => b.onclick = guard(async () => { await api('/api/clear', { id: worldId, cells: selected, layer: b.dataset.clear }); await loadWorld(); }));
}
function drawMosaic() {
  const m = $('mosaic'), g = m.getContext('2d'), gap = $('gapOn').checked ? 6 : 0, cell = (m.width - 2 * gap) / 3;
  g.fillStyle = '#101114'; g.fillRect(0, 0, m.width, m.height);
  if (!world || !primary) return;
  for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) {
    const gx = primary[0] + i - 1, gy = primary[1] + j - 1, pick = cellImage(world.cells[key(gx, gy)], 'best');
    const x = i * (cell + gap), y = j * (cell + gap);
    if (pick) { const im = getImg(layerUrl(gx, gy, pick.l, pick.run)); if (im.complete && im.naturalWidth) g.drawImage(im, x, y, cell, cell); }
    else { g.fillStyle = '#1a1c21'; g.fillRect(x, y, cell, cell); }
    if (i === 1 && j === 1) { g.strokeStyle = '#e0a040'; g.lineWidth = 2; g.strokeRect(x + 1, y + 1, cell - 2, cell - 2); }
  }
}

// ---------------------------------------------------------------- generation
const modeOf = () => document.querySelector('input[name=mode]:checked').value;
$('prepare').onclick = guard(async () => {
  if (!world) throw new Error('create a world first');
  const mode = modeOf();
  if (mode !== 'plan' && !primary) throw new Error('select a square first');
  const redo = $('redoSel').checked ? selected : [];
  const p = primary || [0, 0];
  draft = await api('/api/prepare', { id: worldId, mode, x: p[0], y: p[1], redo, extra: $('extra').value });
  $('draft').hidden = false; $('result').hidden = true;
  $('draftRef').src = fileUrl('runs/_draft/ref.png') + '?t=' + Date.now();
  $('prompt').value = draft.prompt;
  const e = draft.estimate, s = world.settings;
  $('draftInfo').innerHTML = `${draft.mode === 'zone' ? 'The square and half of each neighbour' : 'Window ' + draft.window.n + 'x' + draft.window.n + ' from ' + draft.window.x0 + ',' + draft.window.y0}${draft.overlays ? ' (with ' + draft.overlays + ' pasted picture(s) under the tiles)' : ''}: ${draft.known.length} known square(s) in the picture, ${draft.mode === 'zone' ? '1 detail square to paint' : draft.unknown.length + ' to fill'}.<br>` +
    `Sends <b>${1 + draft.refs.length} image${1 + draft.refs.length > 1 ? 's' : ''}${draft.refs.length ? ' (collage + ' + draft.refs.join(', ') + ')' : ''}${draft.mask ? ' + a mask (only the new squares are repainted)' : ''}</b> + the prompt below to <b>${s.model}</b>, ${s.quality}, ${draft.size}. Estimated cost <b>$${draft.fake ? '0 (fake)' : e.usd.toFixed(3)}</b>; the real cost is read from the answer.`;
});
$('qualityQuick').onchange = guard(async () => {         // the quality is a world setting: save it, and the old estimate no longer holds
  world = await api('/api/settings', { id: worldId, settings: { quality: $('qualityQuick').value } });
  $('draft').hidden = true; draft = null; await loadWorld(); toast('quality: ' + world.settings.quality + ' (press Prepare again)');
});
$('cancelDraft').onclick = () => { $('draft').hidden = true; draft = null; };
$('send').onclick = guard(async () => {
  if (!draft || busy) return;
  busy = true; $('send').disabled = true; $('sendState').textContent = 'waiting for the model (usually 30-120 s)…';
  try {
    const r = await api('/api/send', { id: worldId, prompt: $('prompt').value });
    $('draft').hidden = true; draft = null;
    const [x, y] = r.cells[0] || [0, 0];
    $('result').hidden = false;
    $('result').innerHTML = `Run ${r.id} done: ${r.cells.length} square(s) written to the ${r.layer} layer, cost $${(r.costUsd || 0).toFixed(3)}. <a target="_blank" href="${fileUrl('runs/' + r.id + '/out.png')}">full picture</a>` +
      `<img src="${fileUrl('runs/' + r.id + '/out.png')}" style="width:100%">`;
    if (r.layer === 'detail') $('layerSel').value = 'best';
    await loadWorld();
  } finally { busy = false; $('send').disabled = false; $('sendState').textContent = ''; }
});

// ---------------------------------------------------------------- settings, worlds, wiring
$('saveSettings').onclick = guard(async () => {
  world = await api('/api/settings', { id: worldId, brief: $('brief').value, style: $('style').value,
    settings: { quality: $('quality').value, size: $('size').value, zoneSize: $('zoneSize').value, budgetUsd: parseFloat($('budget').value), useStyleRef: $('styleRef').checked, useMask: $('useMask').checked, zoneRefDir: $('zoneRefDir').value } });
  await loadWorld(); toast('saved');
});
$('newWorld').onclick = guard(async () => {
  const id = prompt('World id (lowercase letters, digits, - or _):', 'world1');
  if (!id) return;
  await api('/api/create', { id });
  await loadWorlds(id);
});
$('worldSel').onchange = guard(async () => { worldId = $('worldSel').value; selected = []; primary = null; await loadWorld(); });
['layerSel', 'seamsOn', 'designOver'].forEach(id => $(id).onchange = draw);
$('designOpacity').oninput = draw;
$('gapOn').onchange = drawMosaic;
document.querySelectorAll('input[name=mode]').forEach(r => r.onchange = draw);
window.addEventListener('resize', resize);
resize();
loadWorlds().catch(e => toast(e.message, true));


// ---------------------------------------------------------------- level design of a square
// Send = build the 3x3 context map + brief for the level-designer (nothing is spent, nobody is started); Collect = validate, compile, bake, cut the middle (minutes)
function neighbourWord(x, y) {
  const c = world.cells[key(x, y)];
  return c && c.designReplayable ? 'design' : c && c.state !== 'empty' ? 'picture' : 'empty';
}
function renderDesign() {
  const box = $('designInfo');
  if (!world || !primary) { box.textContent = 'Select a square.'; return; }
  const [x, y] = primary, c = world.cells[key(x, y)] || {};
  const rows = [];
  for (let dy = -1; dy <= 1; dy++) { const r = []; for (let dx = -1; dx <= 1; dx++) r.push(dx || dy ? neighbourWord(x + dx, y + dy) : '<b>this</b>'); rows.push(r.join(' | ')); }
  let h = `<div class="small">Neighbours (design = its batch is replayed into the 3x3 map; picture = only a reference picture; empty):<br>${rows.join('<br>')}</div>`;
  if (c.designPending) {
    const p = c.designPendingRun || {};
    h += `<div class="info"><b>Design ${c.designPending} is waiting for the level-designer.</b> Brief: <code>${p.brief || ''}</code><br>Start it with (paste into a Claude session):<br><textarea id="designStart" rows="3" readonly>${p.start || ''}</textarea>` +
      `<button id="copyStart">Copy</button>${(p.warnings || []).map(w => `<div class="bad">${w}</div>`).join('')}</div>`;
  }
  box.innerHTML = h;
  const cp = $('copyStart'); if (cp) cp.onclick = () => { $('designStart').select(); document.execCommand('copy'); toast('copied'); };
  $('designPrepare').textContent = c.designPending ? 'Prepare a new package (a new map; the old one stays)' : 'Send to level designer (prepare the package)';
}
$('designPrepare').onclick = guard(async () => {
  if (!primary) throw new Error('select a square first');
  const r = await api('/api/design_prepare', { id: worldId, x: primary[0], y: primary[1], extra: $('designExtra').value });
  await loadWorld();
  toast('package ready in ' + r.package + (r.warnings.length ? ' (' + r.warnings.length + ' warning(s))' : ''));
});
$('designRevise').onclick = guard(async () => {
  if (!primary) throw new Error('select a square first');
  await api('/api/design_revise', { id: worldId, x: primary[0], y: primary[1] }); await loadWorld();
  toast('a new version is ready to collect from the same map: press Collect result');
});
let designPoll = null;
$('designCollect').onclick = guard(async () => {
  if (!primary) throw new Error('select a square first');
  await api('/api/design_finish', { id: worldId, x: primary[0], y: primary[1] });
  $('designCollect').disabled = true; clearInterval(designPoll);
  designPoll = setInterval(guard(async () => {
    const s = await api('/api/design_status?id=' + worldId);
    $('designStatus').textContent = s.state + (s.log && s.log.length ? ': ' + s.log[s.log.length - 1] : '') + (s.error ? ' - ' + s.error : '');
    if (s.state !== 'running') {
      clearInterval(designPoll); $('designCollect').disabled = false;
      if (s.state === 'done') { $('layerSel').value = 'design'; await loadWorld(); toast('design collected: the "design" layer shows it'); } else toast(s.error || 'failed', true);
    }
  }), 3000);
});
