// Turns the game models into the renderer's draw list every frame (D12): ground < markers < shadows < bodies sorted by feet y < flashes <
// plates. Pure of DOM and Pixi: it reads the ViewRegistry, the models and the art stores, and fills a DrawList (render/drawlist.js).
//
// Steady state allocates NOTHING: every item object comes from a pool, views live in arrays, strings (frame ids, names, level and label
// texts) are cached on the view, the body order is one persistent array re-sorted by insertion sort (nearly sorted frame to frame), and the
// per-frame scratch values are fields. Budget: ~300 live models, at most MAX_DRAWN drawn (the farthest from the focus are dropped).
import { Marker } from '../render/drawlist.js';
import { KIND_NPC, KIND_PLAYER, KIND_ITEM, KIND_NODE, KIND_PROJECTILE } from '../model/worldModel.js';
import { INTERACT_NPC, INTERACT_ITEM, INTERACT_RESOURCE } from '../model/targetingState.js';
import { ringRadius, discRingRadius, shadowRadius, footprintShadowRadius } from '../logic/tokenSizing.js';
import { step as fadeStep } from '../logic/plateFade.js';
import { lookupGlyph, tierColor } from '../logic/questIndicatorGlyphs.js';
import { hpColor, HP_COLOR_FULL } from '../logic/hpTier.js';
import { timerProgress } from '../logic/swingMath.js';
import { ratio } from '../logic/fmt.js';
import { iconKey } from '../logic/itemIcons.js';
import { facingLeft } from './worldSpace.js';
import { ActorAnimator, AnimInput } from './actorAnimator.js';
import { darken, playerHue } from './colors.js';
import { cssToRgb } from '../core/color.js';
import { record, describe } from '../perf/errorLog.js';
import { t } from '../i18n/index.js';

export const MAX_DRAWN = 150;
/** Plates and sprites this far (CSS px) outside the screen are skipped (Godot PLATE_CULL_MARGIN_PX). */
export const CULL_MARGIN_PX = 160;
export const SHOT_LIFT_PX = 36;
export const OCCLUSION_PROBE_UP_PX = 16;

// Colours (Godot constants).
export const COLOR_SELECTION = 0xffe066;
export const COLOR_SELF_RING = 0xffffff;
/** A dead NPC's body: multiplied into the sprite (grey), drawn fully opaque (the owner's call: a see-through body reads as a glitch). */
const CORPSE_TINT = 0x8c8c8c;
const CORPSE_ALPHA = 1;
const COLOR_FRIENDLY = 0x3a9451;
const COLOR_NEUTRAL = 0xb8960c;
const COLOR_NEUTRAL_TARGETED = 0xffd23b;
const COLOR_AGGRESSIVE = 0xaa3333;
const COLOR_AGGRESSIVE_TARGETED = 0xff3b3b;
const COLOR_NODE = 0x2e7d32;
const COLOR_NODE_STROKE = 0x1b5e20;
const COLOR_MOVE = 0x00e5ff;
const COLOR_AOE = 0xff5050;
const COLOR_CAST = 0xb98cff;
const COLOR_PK = 0xff3b3b;
const COLOR_FLAGGED = 0xc04cff;
const COLOR_MANA = 0x4d94ff;
const BAR_W = 28;
const BAR_H = 4;
const MOVE_RADIUS = 6;
const STROKE_PX = 2;
const PLAYER_DISC_RADIUS = 10;
const NODE_DISC_RADIUS = 11;

// Plate text styles (one object per look: the renderer caches text textures per style object).
const STYLE_NAME = Object.freeze({ size: 12, color: 0xffffff, bold: true, stroke: 0x000000 });
const STYLE_NAME_PK = Object.freeze({ size: 12, color: COLOR_PK, bold: true, stroke: 0x000000 });
const STYLE_NAME_FLAGGED = Object.freeze({ size: 12, color: COLOR_FLAGGED, bold: true, stroke: 0x000000 });
const STYLE_LEVEL = Object.freeze({ size: 11, color: COLOR_SELECTION, bold: true, stroke: 0x000000 });
const STYLE_LABEL = Object.freeze({ size: 11, color: COLOR_SELECTION, bold: false, stroke: 0x000000 });
const STYLE_GLYPH_GOLD = Object.freeze({ size: 16, color: cssToRgb(tierColor('gold')), bold: true, stroke: 0x000000 });
const STYLE_GLYPH_GRAY = Object.freeze({ size: 16, color: cssToRgb(tierColor('gray')), bold: true, stroke: 0x000000 });

class Pool {
    constructor(make) {
        this.make = make;
        this.items = [];
        this.n = 0;
    }

    reset() { this.n = 0; }

    next() {
        if (this.n === this.items.length) this.items.push(this.make());
        return this.items[this.n++];
    }

    /** Copies the n used items into a draw-list array (index writes, one length assignment only when the count changed). */
    into(list) {
        const n = this.n;
        const items = this.items;
        for (let i = 0; i < n; i++) list[i] = items[i];
        if (list.length !== n) list.length = n;
    }
}

const makeMarker = () => ({ kind: Marker.RING, x: 0, y: 0, radius: 0, width: STROKE_PX, color: 0xffffff, alpha: 1, progress: 0 });
const makeShadow = () => ({ x: 0, y: 0, r: 0, alpha: 1 });
const makeBody = () => ({ frame: '', x: 0, y: 0, scale: 1, flip: false, tint: 0xffffff, alpha: 1 });
const makeFlash = () => ({ x: 0, y: 0, radius: 0, color: 0xffffff, alpha: 1 });
const makePlate = () => ({ x: 0, y: 0, dy: 0, dyBody: 0, ox: 0, text: '', style: null, hp: -1, mp: -1, barW: BAR_W, barH: BAR_H, hpColor: HP_COLOR_FULL, mpColor: COLOR_MANA, alpha: 1 });

export class DrawListBuilder {
    /**
     * @param {object} o
     * @param {import('../model/gameState.js').GameState} o.state
     * @param {import('./views.js').ViewRegistry} o.registry
     * @param {import('./art.js').ArtStore|null} o.art
     * @param {import('./spriteSets.js').SpriteSets|null} o.sets
     * @param {import('./tokenFrames.js').TokenFrames} o.frames
     * @param {import('../gui/render/iconStore.js').IconStore|null} [o.icons] loads the item icon pictures loot tokens are made of
     * @param {() => ({x: number, y: number, radius: number}|null)} [o.aim] the armed ground skill's reticle, if any
     */
    constructor({ state, registry, art = null, sets = null, frames, icons = null, aim = () => null }) {
        this.state = state;
        this.registry = registry;
        this.art = art;
        this.sets = sets;
        this.frames = frames;
        this.icons = icons;
        this.aim = aim;

        this._lists = [registry.npcs, registry.players, registry.items, registry.nodes, registry.shots];
        this.order = []; // drawn views, sorted by feet y (persistent between frames)
        this.drawnNodes = [];
        /** failures: items / stages that threw and were skipped (the frame still builds); lastError: the most recent one. */
        this.stats = { candidates: 0, drawn: 0, plates: 0, failures: 0, lastError: '' };
        /** Test hook (the debug panel's 'break-builder'): the per-view pass throws for every view. */
        this.forceFail = false;

        this._markers = new Pool(makeMarker);
        this._shadows = new Pool(makeShadow);
        this._bodies = new Pool(makeBody);
        this._flashes = new Pool(makeFlash);
        this._plates = new Pool(makePlate);
        this._d2 = new Float64Array(1024);
        this._pos = { x: 0, y: 0 };
        this._in = new AnimInput();
        this._rect = { x: 0, y: 0, w: 0, h: 0 };

        // Effects fed by world events.
        this.indicators = []; // {x, y, radius, expiresAt}
        this.bursts = []; // {x, y, radius, color(int), expiresAt, durationMs}
        this._off = [];
    }

    bind() {
        const { state } = this;
        this._off.push(state.world.on('ground_indicator_added', (d) => this.indicators.push(d)));
        this._off.push(state.world.on('effect_burst_added', (d) => {
            this.bursts.push({ x: d.x, y: d.y, radius: d.radius, color: typeof d.color === 'number' ? d.color : cssToRgb(d.color), expiresAt: d.expiresAt, durationMs: d.durationMs });
        }));
        this._off.push(state.on('reset_done', () => { this.indicators.length = 0; this.bursts.length = 0; }));
    }

    dispose() {
        for (const off of this._off) off();
        this._off.length = 0;
    }

    /**
     * Fills `dl` for this frame.
     * @param {import('../render/drawlist.js').DrawList} dl
     * @param {import('./worldSpace.js').WorldView} view the camera view (focus, zoom, uiScale, size)
     * @param {number} serverNow server-clock ms
     * @param {number} dtSec seconds since the previous frame
     */
    build(dl, view, serverNow, dtSec) {
        const reg = this.registry;
        const tgt = this.state.targeting;
        if (this.art) this.art.beginFrame();
        this._markers.reset();
        this._shadows.reset();
        this._bodies.reset();
        this._flashes.reset();
        this._plates.reset();

        // 1. kinematics + culling
        const vr = view.visibleRect(this._rect);
        const margin = CULL_MARGIN_PX / view.s;
        let candidates = 0;
        candidates = this._cullList(reg.npcs, vr, margin, view, serverNow, candidates);
        candidates = this._cullList(reg.players, vr, margin, view, serverNow, candidates);
        candidates = this._cullList(reg.items, vr, margin, view, serverNow, candidates);
        candidates = this._cullList(reg.nodes, vr, margin, view, serverNow, candidates);
        candidates = this._cullList(reg.shots, vr, margin, view, serverNow, candidates);
        this.stats.candidates = candidates;
        if (candidates > MAX_DRAWN) this._capDrawn(candidates, view);

        // 2. order: drop what is not drawn, append what is new, insertion sort by feet y (stable)
        this._maintainOrder();

        // 3. art, pick rects, rings, shadows for the drawn views
        this.drawnNodes.length = 0;
        const order = this.order;
        for (let i = 0; i < order.length; i++) {
            const v = order[i];
            try {
                if (this.forceFail) throw new Error('forced failure in the per-view pass');
                switch (v.kind) {
                    case KIND_NPC: this._npcBody(v, tgt, serverNow, dtSec); break;
                    case KIND_PLAYER: this._playerBody(v, tgt, serverNow, dtSec); break;
                    case KIND_ITEM: this._itemBody(v, tgt); break;
                    case KIND_NODE: this._nodeBody(v, tgt); this.drawnNodes.push(v); break;
                    default: this._shotBody(v); break;
                }
            } catch (e) {
                this._viewFailed(v, e);
            }
        }

        // 4. plate fade (a unit covered by a tree), 5. emit: each stage is its own failure domain
        this._stage('fades', this._updateFades, dtSec);
        this._stage('markers', this._emitMarkers, view, serverNow);
        this._stage('bodies', this._emitBodiesAndShadows);
        this._stage('flashes', this._emitFlashes, serverNow);
        this._stage('plates', this._emitPlates, view, serverNow);

        this._markers.into(dl.markers);
        this._shadows.into(dl.shadows);
        this._bodies.into(dl.bodies);
        this._flashes.into(dl.flashes);
        this._plates.into(dl.plates);
        this.stats.drawn = order.length;
        this.stats.plates = this._plates.n;
        return dl;
    }

    // ---- failure isolation -------------------------------------------------------------------------------------------------------------

    /** One whole stage threw: it is skipped for this frame, the others still run. */
    _stage(name, fn, a, b) {
        try {
            fn.call(this, a, b);
        } catch (e) {
            this._note(`stage ${name}`, e);
        }
    }

    _note(what, e) {
        this.stats.failures++;
        this.stats.lastError = `${what}: ${describe(e)}`;
        record('error', `draw list ${this.stats.lastError}`);
    }

    // A view whose art / halo / frame building threw: draw it as a magenta disc (visible, so the failure is noticed) and carry on.
    _viewFailed(v, e) {
        this._note(`view kind ${v.kind}`, e);
        try {
            this._setDisc(v, 9, 0xff00ff, 0x000000);
            v.showRing = false;
        } catch {
            v.frame = '';
            v.shadowR = 0;
            v.showRing = false;
        }
    }

    // ---- kinematics / culling -------------------------------------------------------------------------------------------------------

    _cullList(list, vr, margin, view, serverNow, candidates) {
        const pos = this._pos;
        for (let i = 0; i < list.length; i++) {
            const v = list[i];
            const m = v.model;
            switch (v.kind) {
                case KIND_NPC:
                case KIND_PLAYER:
                    m.positionAt(serverNow, pos);
                    v.x = pos.x;
                    v.y = pos.y;
                    break;
                case KIND_ITEM:
                case KIND_NODE:
                    v.x = m.pos.x;
                    v.y = m.pos.y;
                    break;
                default:
                    if (!this._shotPosition(v, serverNow)) { v.drawn = false; continue; }
            }
            const reach = Math.max(v.pickH, v.pickW) + 24;
            const dx = v.x - view.focusX;
            const dy = v.y - view.focusY;
            const visible = v.isSelf
                || (v.x >= vr.x - margin - reach && v.x <= vr.x + vr.w + margin + reach
                    && v.y >= vr.y - margin && v.y <= vr.y + vr.h + margin + reach);
            v.drawn = visible;
            v.d2 = dx * dx + dy * dy;
            if (visible) candidates++;
        }
        return candidates;
    }

    // A shot's ground point; false when it cannot be placed (a projectile whose target left keeps its origin, like Godot).
    _shotPosition(v, serverNow) {
        const m = v.model;
        const pos = this._pos;
        if (v.kind === KIND_PROJECTILE) {
            const target = this.state.resolveEntity(m.targetId);
            if (target) target.positionAt(serverNow, pos);
            else { pos.x = m.origin.x; pos.y = m.origin.y; }
            m.positionAt(pos, serverNow, pos);
        } else {
            m.positionAt(serverNow, pos);
        }
        v.x = pos.x;
        v.y = pos.y;
        return true;
    }

    // Keeps the MAX_DRAWN views closest to the focus (the local player always stays).
    _capDrawn(candidates, view) {
        if (this._d2.length < candidates) this._d2 = new Float64Array(candidates * 2);
        let n = 0;
        const d2 = this._d2;
        const lists = this._lists;
        for (let l = 0; l < lists.length; l++) {
            const list = lists[l];
            for (let i = 0; i < list.length; i++) if (list[i].drawn && !list[i].isSelf) d2[n++] = list[i].d2;
        }
        if (n === 0) return;
        const keep = MAX_DRAWN - 1;
        const sub = d2.subarray(0, n);
        sub.sort();
        const threshold = sub[Math.min(keep, n) - 1];
        for (let l = 0; l < lists.length; l++) {
            const list = lists[l];
            for (let i = 0; i < list.length; i++) if (list[i].drawn && !list[i].isSelf && list[i].d2 > threshold) list[i].drawn = false;
        }
    }

    _maintainOrder() {
        const order = this.order;
        let w = 0;
        for (let i = 0; i < order.length; i++) {
            const v = order[i];
            if (v.drawn) order[w++] = v;
            else v.inOrder = false;
        }
        order.length = w;
        const lists = this._lists;
        for (let l = 0; l < lists.length; l++) {
            const list = lists[l];
            for (let i = 0; i < list.length; i++) {
                const v = list[i];
                if (v.drawn && !v.inOrder) { v.inOrder = true; order.push(v); }
            }
        }
        // Insertion sort by feet y ascending; equal keys keep their relative order (a bigger y is drawn later = on top).
        for (let i = 1; i < order.length; i++) {
            const v = order[i];
            let j = i - 1;
            while (j >= 0 && order[j].y > v.y) { order[j + 1] = order[j]; j--; }
            order[j + 1] = v;
        }
    }

    // ---- bodies ---------------------------------------------------------------------------------------------------------------------

    _hostilityColor(npc, targeted) {
        if (npc.kind !== 'Monster') return COLOR_FRIENDLY;
        if (!npc.canAggro) return targeted ? COLOR_NEUTRAL_TARGETED : COLOR_NEUTRAL;
        return targeted ? COLOR_AGGRESSIVE_TARGETED : COLOR_AGGRESSIVE;
    }

    _setDisc(v, radius, fill, stroke) {
        const d = this.frames.disc(radius, fill, stroke);
        v.frame = d.id;
        v.pickX = -d.w / 2;
        v.pickW = d.w;
        v.pickH = d.h;
        v.flip = false;
        v.bob = 0;
        v.scale = 1;
        v.ringR = discRingRadius(radius);
        v.shadowR = shadowRadius(d.w);
        v.plateHeight = 72;
    }

    _setSprite(v, id, w, h) {
        v.frame = id;
        v.pickX = -w / 2;
        v.pickW = w;
        v.pickH = h;
        v.bob = 0;
        v.scale = 1;
        v.ringR = ringRadius(w);
        v.shadowR = shadowRadius(w);
        v.plateHeight = 72;
    }

    // Animated set: picks the cell for this frame; the pick rect, the ring and the shadow come from the set (constant while the frames switch).
    // `look` (SpriteLook, or null) scales the whole figure around the feet: the picture, the clickable rect, the ring, the shadow and the plate height.
    _setAnimated(v, rt, model, serverNow, dtSec, look = null) {
        const def = rt.def;
        const k = look ? look.scale : 1;
        let a = v.animator;
        if (!a) a = v.animator = new ActorAnimator();
        if (v.setRt !== rt) { a.reset(); v.setRt = rt; }
        const inp = this._in;
        // A corpse stands still on its idle frame, whatever it was doing when it fell (a knockback still slides it, see the model's move).
        const corpse = model.isCorpse === true;
        if (corpse) dtSec = 0;
        inp.actorId = model.id;
        inp.nowMs = serverNow;
        inp.headingX = model.facingDir.x;
        inp.headingY = model.facingDir.y;
        inp.isMoving = model.isMoving && !corpse;
        inp.destX = model.moveDest.x;
        inp.destY = model.moveDest.y;
        inp.finalDestX = model.moveFinalDest.x;
        inp.finalDestY = model.moveFinalDest.y;
        inp.arrivalMs = model.moveArrivalTime;
        inp.speedPxS = model.legSpeedPxS();
        inp.castProgress = corpse ? -1 : timerProgress(model.castStart, model.castEnd, serverNow);
        inp.castEndMs = corpse ? -1 : model.castEnd;
        inp.castSkillId = corpse ? '' : model.castSkillId;
        inp.castClass = corpse ? '' : model.castClass;
        inp.castDash = corpse ? false : model.castDash;
        inp.channelProgress = corpse ? -1 : timerProgress(model.channelStart, model.channelEnd, serverNow);
        inp.lastHitMs = corpse ? -1 : model.lastHitMs;
        a.update(def, inp, dtSec);
        v.frame = rt.frameId(a.sheet, a.column, a.row);
        v.flip = a.mirrored;
        v.bob = a.bobPx;
        v.scale = def.scale * k;
        v.pickX = def.pick.x * k;
        v.pickW = def.pick.w * k;
        v.pickH = def.pick.h * k;
        v.ringR = def.footprintPx(ringRadius) * k;
        v.shadowR = footprintShadowRadius(v.ringR);
        v.plateHeight = def.plateHeight * k;
    }

    _npcBody(v, tgt, serverNow, dtSec) {
        const npc = v.model;
        const corpse = npc.isCorpse;
        const targeted = !corpse && tgt.targetId === npc.id;
        const color = this._hostilityColor(npc, targeted);
        v.showRing = targeted || (!corpse && tgt.interactKind === INTERACT_NPC && tgt.interactId === npc.id);
        v.ringColor = COLOR_SELECTION;
        // A corpse lies there greyed and see-through; it cannot be clicked (loot next to it can).
        v.tint = corpse ? CORPSE_TINT : 0xffffff;
        v.alpha = corpse ? CORPSE_ALPHA : 1;
        v.pickable = !corpse;
        const link = npc.imageLink;
        if (link !== v.artLink) {
            v.artLink = link;
            v.artRec = null;
            v.haloColor = -1;
            v.setRt = null;
        }
        if (link !== '' && this.art) v.artRec = this.art.get(link, npc.blobLink);
        // The set the server named (NpcSpawn `sprite`) wins; else the one the sprite index publishes for the art link.
        const named = npc.spriteSetId !== '' && this.sets !== null;
        const rt = named ? this.sets.forId(npc.spriteSetId, npc.spriteLook) : link !== '' && this.sets ? this.sets.forLink(link) : null;
        if (rt && rt.ready) {
            this._setAnimated(v, rt, npc, serverNow, dtSec, named ? npc.spriteLook : null);
            return;
        }
        const rec = v.artRec;
        if (rec && rec.ready) {
            if (v.haloColor !== color) {
                v.haloFrame = this.art.haloFrame(rec, color);
                v.haloColor = v.haloFrame === rec.sprite.id ? -1 : color;
            }
            this._setSprite(v, v.haloFrame || rec.sprite.id, rec.w, rec.h);
            v.flip = facingLeft(npc.facingDir.x, npc.facingDir.y, v.flip);
            return;
        }
        const r = Math.min(22, 8 + Math.sqrt(npc.maxHp) / 2);
        this._setDisc(v, r, color, darken(color, 0.35));
        v.flip = false;
    }

    _playerBody(v, tgt, serverNow, dtSec) {
        const p = v.model;
        v.showRing = v.isSelf || tgt.targetId === p.id;
        v.ringColor = v.isSelf ? COLOR_SELF_RING : COLOR_SELECTION;
        v.tint = 0xffffff;
        const rt = this.sets ? this.sets.player : null;
        if (rt && rt.ready) {
            this._setAnimated(v, rt, p, serverNow, dtSec);
            return;
        }
        if (v.hue < 0) v.hue = playerHue(p.id);
        this._setDisc(v, PLAYER_DISC_RADIUS, v.hue, darken(v.hue, 0.35));
    }

    _itemBody(v, tgt) {
        const it = v.model;
        v.showRing = tgt.interactKind === INTERACT_ITEM && tgt.interactId === it.id;
        v.ringColor = COLOR_SELECTION;
        v.tint = 0xffffff;
        // The token is the item's icon picture once it has loaded (asking for it starts the load), a letter tile until then.
        const key = iconKey(it);
        if (key && this.icons) this.icons.frameFor(key);
        const bitmap = key && this.icons ? this.icons.bitmap(key) : null;
        if (!v.glyph || v.glyphPicture !== Boolean(bitmap)) {
            v.glyph = this.frames.loot(it, bitmap);
            v.glyphPicture = Boolean(bitmap);
        }
        v.frame = v.glyph.id;
        v.pickX = -v.glyph.w / 2;
        v.pickW = v.glyph.w;
        v.pickH = v.glyph.h;
        v.flip = false;
        v.bob = 0;
        v.scale = 1;
        v.ringR = ringRadius(v.glyph.w);
        v.shadowR = shadowRadius(v.glyph.w);
        v.plateHeight = v.glyph.h;
    }

    _nodeBody(v, tgt) {
        const node = v.model;
        v.showRing = tgt.interactKind === INTERACT_RESOURCE && tgt.interactId === node.id;
        v.ringColor = COLOR_SELECTION;
        v.tint = 0xffffff;
        if (!node.available) {
            const s = this.frames.stump();
            this._setSprite(v, s.id, s.w, s.h);
            v.shadowR = 0;
            v.flip = false;
            return;
        }
        const link = node.imageLink;
        if (link !== v.artLink) { v.artLink = link; v.artRec = null; v.haloColor = -1; }
        if (link !== '' && this.art) v.artRec = this.art.get(link, node.blobLink);
        const rec = v.artRec;
        if (rec && rec.ready) {
            if (v.haloColor !== COLOR_NODE) {
                v.haloFrame = this.art.haloFrame(rec, COLOR_NODE);
                v.haloColor = v.haloFrame === rec.sprite.id ? -1 : COLOR_NODE;
            }
            this._setSprite(v, v.haloFrame || rec.sprite.id, rec.w, rec.h);
            v.flip = false;
            return;
        }
        this._setDisc(v, NODE_DISC_RADIUS, COLOR_NODE, COLOR_NODE_STROKE);
    }

    _shotBody(v) {
        const m = v.model;
        if (!v.shot) v.shot = this.frames.shot(m.radius, cssToRgb(m.color), m.hasOutline ? cssToRgb(m.outlineColor) : -1);
        v.frame = v.shot.id;
        v.pickX = -v.shot.w / 2;
        v.pickW = v.shot.w;
        v.pickH = v.shot.h;
        v.flip = false;
        v.bob = 0;
        v.scale = 1;
        v.shadowR = Math.max(m.radius, 4);
        v.showRing = false;
    }

    // ---- plate fade -----------------------------------------------------------------------------------------------------------------

    // A unit hidden behind a tree should not keep its name and bars floating in the open: covered = the probe point (16 px above the feet)
    // lies in the pick rect of a drawn resource node whose feet are further down (so it is drawn over the unit).
    _updateFades(dtSec) {
        const order = this.order;
        const nodes = this.drawnNodes;
        for (let i = 0; i < order.length; i++) {
            const v = order[i];
            if (v.kind !== KIND_NPC && v.kind !== KIND_PLAYER && v.kind !== KIND_ITEM) continue;
            let covered = false;
            const px = v.x;
            const py = v.y - OCCLUSION_PROBE_UP_PX;
            for (let n = 0; n < nodes.length; n++) {
                const t = nodes[n];
                if (t.y <= v.y) continue;
                const relX = px - t.x;
                const up = t.y - py;
                if (relX >= t.pickX && relX <= t.pickX + t.pickW && up >= 0 && up <= t.pickH) { covered = true; break; }
            }
            v.plateAlpha = fadeStep(v.plateAlpha, covered, dtSec);
        }
    }

    // ---- emit -----------------------------------------------------------------------------------------------------------------------

    _marker(kind, x, y, radius, color, alpha, width = STROKE_PX, progress = 0) {
        const m = this._markers.next();
        m.kind = kind;
        m.x = x;
        m.y = y;
        m.radius = radius;
        m.width = width;
        m.color = color;
        m.alpha = alpha;
        m.progress = progress;
        return m;
    }

    _emitMarkers(view, serverNow) {
        const st = this.state;
        // Server-confirmed AoE decals until they expire.
        const ind = this.indicators;
        for (let i = ind.length - 1; i >= 0; i--) {
            if (serverNow >= ind[i].expiresAt) { ind[i] = ind[ind.length - 1]; ind.pop(); }
        }
        for (let i = 0; i < ind.length; i++) {
            this._marker(Marker.DISC, ind[i].x, ind[i].y, ind[i].radius, COLOR_AOE, 0.15);
        }
        for (let i = 0; i < ind.length; i++) {
            this._marker(Marker.RING, ind[i].x, ind[i].y, ind[i].radius, COLOR_AOE, 0.85);
        }
        // The aim reticle of an armed ground skill (Godot draws it dashed; the renderer has solid rings only).
        const aim = this.aim();
        if (aim && aim.radius > 0) this._marker(Marker.RING, aim.x, aim.y, aim.radius, COLOR_MOVE, 0.9);
        // The move marker: the local player's walk, unless a target/interact/stick is driving.
        const me = st.selfPlayer;
        if (me && me.isMoving && !st.targeting.hasTarget() && !st.targeting.hasInteract() && !st.stickDriving) {
            this._marker(Marker.RING, me.moveFinalDest.x, me.moveFinalDest.y, MOVE_RADIUS, COLOR_MOVE, 1);
        }
        // Selection rings under the drawn views.
        const order = this.order;
        for (let i = 0; i < order.length; i++) {
            const v = order[i];
            if (v.showRing) this._marker(Marker.RING, v.x, v.y, v.ringR, v.ringColor, 1);
        }
    }

    _emitBodiesAndShadows() {
        const order = this.order;
        for (let i = 0; i < order.length; i++) {
            const v = order[i];
            if (v.shadowR > 0) {
                const s = this._shadows.next();
                s.x = v.x;
                s.y = v.y;
                s.r = v.shadowR;
                s.alpha = v.alpha;
            }
        }
        for (let i = 0; i < order.length; i++) {
            const v = order[i];
            if (v.frame === '') continue;
            const b = this._bodies.next();
            b.frame = v.frame;
            b.x = v.x;
            b.y = v.isShot ? v.y - SHOT_LIFT_PX : v.y - v.bob;
            b.scale = v.scale;
            b.flip = v.flip;
            b.tint = v.tint;
            b.alpha = v.alpha;
        }
    }

    _emitFlashes(serverNow) {
        const bursts = this.bursts;
        for (let i = bursts.length - 1; i >= 0; i--) {
            if (serverNow >= bursts[i].expiresAt) { bursts[i] = bursts[bursts.length - 1]; bursts.pop(); }
        }
        for (let i = 0; i < bursts.length; i++) {
            const b = bursts[i];
            const total = Math.max(1, b.durationMs);
            const t = Math.min(1, Math.max(0, 1 - (b.expiresAt - serverNow) / total));
            const f = this._flashes.next();
            f.x = b.x;
            f.y = b.y;
            f.radius = b.radius * (0.4 + 0.6 * t);
            f.color = b.color;
            f.alpha = 0.8 * (1 - t);
        }
    }

    _plate(v, dx, dy, text, style, alpha) {
        const p = this._plates.next();
        p.x = v.x + dx;
        p.y = v.y;
        p.dy = dy;
        p.dyBody = 0;
        p.ox = 0;
        p.text = text;
        p.style = style;
        p.hp = -1;
        p.mp = -1;
        p.alpha = alpha;
        p.barW = BAR_W;
        p.barH = BAR_H;
        return p;
    }

    _emitPlates(view, serverNow) {
        const order = this.order;
        const zoom = view.zoom;
        for (let i = 0; i < order.length; i++) {
            const v = order[i];
            const a = v.plateAlpha;
            if (a <= 0) continue;
            if (v.kind === KIND_NPC && v.model.isCorpse) continue; // no name or bars over a body
            switch (v.kind) {
                case KIND_NPC:
                case KIND_PLAYER: this._actorPlate(v, zoom, a, serverNow); break;
                case KIND_ITEM: {
                    const it = v.model;
                    if (it.name === '') break;
                    if (v.labelCount !== it.count) {
                        v.labelCount = it.count;
                        v.labelText = it.stackable && it.count > 1 ? t('item.stack', { name: it.name, count: it.count }) : it.name;
                    }
                    this._plate(v, 0, 15, v.labelText, STYLE_LABEL, a);
                    break;
                }
                case KIND_NODE:
                    if (v.model.name !== '') this._plate(v, 0, 13, v.model.name, STYLE_LABEL, a);
                    break;
                default: break;
            }
        }
    }

    // Name + HP bar (+ mana for the local player), level beside the bar, quest glyph above the name, cast / channel bar below the bars.
    // Offsets are UI px above the feet: the head is plateHeight * zoom up (at least 2 * 8), the bar sits 10 above it, the name just over the bar.
    _actorPlate(v, zoom, a, serverNow) {
        const m = v.model;
        const nominalHalf = v.plateHeight * 0.5;
        const half = Math.max(nominalHalf * zoom, Math.min(8, nominalHalf));
        // The way up to the head follows the body (world scale, `dyBody`); the plate itself (gap, bars, text) is gui-sized.
        const bodyUp = -2 * half;
        const barTop = -10;
        let style = STYLE_NAME;
        if (v.kind === KIND_PLAYER) style = m.isPk ? STYLE_NAME_PK : m.isFlagged ? STYLE_NAME_FLAGGED : STYLE_NAME;
        const p = this._plate(v, 0, barTop, m.name, style, a);
        p.dyBody = bodyUp;
        const r = ratio(m.hp, m.maxHp);
        p.hp = r;
        p.hpColor = hpColor(r);
        if (v.isSelf && m.hasMana && m.maxMp > 0) {
            p.mp = ratio(m.mp, m.maxMp);
            p.mpColor = COLOR_MANA;
        }
        if (v.levelNum !== m.level) { v.levelNum = m.level; v.levelText = String(m.level); }
        // The level label is right-aligned just left of the bar (centred a little further out here: the renderer centres text).
        const lv = this._plate(v, 0, barTop + 7, v.levelText, STYLE_LEVEL, a);
        lv.dyBody = bodyUp;
        lv.ox = -(BAR_W * 0.5 + 8 + 3 * v.levelText.length);
        if (v.kind === KIND_NPC && m.questIndicator !== '') {
            const spec = lookupGlyph(m.questIndicator);
            if (spec) this._plate(v, 0, barTop - 22, spec.glyph, spec.tier === 'gold' ? STYLE_GLYPH_GOLD : STYLE_GLYPH_GRAY, a).dyBody = bodyUp;
        }
        const cast = timerProgress(m.castStart, m.castEnd, serverNow);
        const chan = timerProgress(m.channelStart, m.channelEnd, serverNow);
        if (cast >= 0 || chan >= 0) {
            const q = this._plate(v, 0, barTop + (p.mp >= 0 ? 9 : 6), '', null, a);
            q.dyBody = bodyUp;
            q.hp = cast >= 0 ? cast : chan;
            q.hpColor = cast >= 0 ? COLOR_CAST : 0xffffff;
            q.barH = 3;
        }
    }
}

