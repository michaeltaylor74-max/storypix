// Global app state, undo/redo, selection and common project operations.
import { defaultProject, normalizeProject, uid, layoutById, layoutRects, newTile, newSlide, STYLE_PRESETS, setDesignSize, formatById, showWhole } from "./model.js";
import { api } from "./backend.js";
import { assets } from "./assets.js";
import { bestLayout } from "./layoutfit.js";

// Network shares (\\server\share) the user has approved, remembered on this PC.
const hostOf = (p) => (/^(\\\\|\/\/)/.test(p || "") ? p.replace(/^[\\/]+/, "").split(/[\\/]/)[0].toLowerCase() : null);
export const netHosts = {
  host: hostOf,
  list() { try { return JSON.parse(localStorage.getItem("ps.trustedHosts") || "[]"); } catch { return []; } },
  trust(hosts) { try { localStorage.setItem("ps.trustedHosts", JSON.stringify([...new Set([...this.list(), ...hosts.filter(Boolean)])])); } catch {} },
  trusted(p) { const h = hostOf(p); return !h || this.list().includes(h); },
};

export const app = {
  project: defaultProject(),
  filePath: null,
  dirty: false,
  autosaveDirty: false,
  mediaById: new Map(),
  sel: { slides: new Set(), current: null, tile: null, tile2: null, text: null },
  panMode: false,
  playing: false,
  playhead: 0,
  libSel: new Set(),
};

const listeners = {};
export const on = (evt, fn) => (listeners[evt] ||= []).push(fn);
export const emit = (evt, data) => (listeners[evt] || []).forEach((f) => f(data));

const undoStack = [], redoStack = [];
const MAX_UNDO = 100;

export function reindex() {
  app.mediaById = new Map(app.project.media.map((m) => [m.id, m]));
}
export function snapshot() {
  undoStack.push(JSON.stringify(app.project));
  if (undoStack.length > MAX_UNDO) undoStack.shift();
  redoStack.length = 0;
}
export function markDirty() {
  app.dirty = true;
  app.autosaveDirty = true;
  emit("dirty");
}
/** Apply a change to the project with undo support. */
export function change(fn, { undo = true } = {}) {
  if (undo) snapshot();
  fn(app.project);
  syncDesign();
  reindex();
  markDirty();
  fixSelection();
  emit("change");
}
let gestureOpen = false;
export function beginGesture() { if (!gestureOpen) { snapshot(); gestureOpen = true; } }
export function gestureUpdate() { markDirty(); emit("change", { light: true }); }
/** keepProps: finish the step without rebuilding the settings panel (so an open colour picker stays open). */
export function endGesture({ keepProps = false } = {}) { if (gestureOpen) { gestureOpen = false; emit("change", keepProps ? { keepProps: true } : undefined); } }

// ---------- the show's shape (landscape, tall, …)
let designKey = "";
/** Lay everything out for the open show's shape; tells the screen ("format") when the shape changed. */
function syncDesign() {
  const st = app.project.settings;
  setDesignSize(st.width, st.height);
  const key = `${st.width}x${st.height}`;
  if (key !== designKey) { designKey = key; emit("format"); }
}
// Is this slide still in its layout's standard arrangement (not rearranged by hand)? Checked by box centres.
function inStandardLayout(s) {
  const layout = layoutById(s.layoutId);
  if (!layout || layout.n !== s.tiles.length) return false;
  const rects = layoutRects(layout);
  return s.tiles.every((t, i) => Math.abs(t.rect.x + t.rect.w / 2 - (rects[i].x + rects[i].w / 2)) < 0.012 && Math.abs(t.rect.y + t.rect.h / 2 - (rects[i].y + rects[i].h / 2)) < 0.012);
}
/** Is the show set to always show photos whole (never trim them to fill a box)? */
export const wholeMode = () => app.project.settings.photoFit === "whole";
/** (Inside a change) a photo or video has just been put into this box: show it whole if the show is set that way. */
export function fitNewMedia(t) { if (wholeMode() && t.fit !== "stretch") { t.fit = "fit"; t.focusX = t.focusY = 0.5; t.zoom = 1; } }
/**
 * (Inside a change) show every photo and video in the show whole ("fit") or filling its box ("fill"),
 * and remember the choice for photos added later. Stretched photos are left alone. Returns how many changed.
 */
export function setFitEverywhere(p, fit) {
  let n = 0;
  for (const s of p.slides) for (const t of s.tiles) {
    if (!t.mediaId || t.fit === "stretch" || t.fit === fit) continue;
    t.fit = fit; n++;
    if (fit === "fit") {
      t.focusX = t.focusY = 0.5; t.zoom = 1;
      if (/^pan/.test(t.motion)) t.motion = "zoomIn"; // a pan only works on a photo that overfills its box
    }
  }
  p.settings.photoFit = fit === "fit" ? "whole" : "auto";
  return n;
}
// Re-fit a standard slide to the (new) shape: pick the layout whose boxes best suit its photos.
function reflowSlide(s) {
  let layout = layoutById(s.layoutId), tiles = s.tiles;
  const medias = tiles.map((t) => t.mediaId && app.mediaById.get(t.mediaId));
  if (tiles.length > 1 && medias.every(Boolean)) {
    const best = bestLayout(medias, null, () => 0.5);
    layout = best.layout; tiles = best.order.map((i) => s.tiles[i]);
  }
  const rects = layoutRects(layout);
  const shrink = tiles.length > 1 && STYLE_PRESETS[s.stylePreset]?.tilt ? 0.9 : 1; // tilted "polaroid" boxes sit a little smaller
  s.tiles = tiles.map((t, i) => {
    const r = rects[i], cx = r.x + r.w / 2, cy = r.y + r.h / 2;
    return { ...t, rect: { x: cx - (r.w * shrink) / 2, y: cy - (r.h * shrink) / 2, w: r.w * shrink, h: r.h * shrink } };
  });
  s.layoutId = layout.id;
  if (s.tiles.length === 1 && !layout.margin) {
    const t = s.tiles[0], m = medias[0];
    if (m) t.fit = t.fit === "stretch" ? "stretch" : wholeMode() || showWhole(m, m.kind === "video") ? "fit" : "fill";
  }
}
/** (Inside a change) give the show a new shape and rearrange its slides to suit. Hand-placed boxes and text keep their relative positions. */
export function applyFormat(p, id) {
  const f = formatById(id);
  if (!f) return;
  const standard = p.slides.filter(inStandardLayout); // judged in the old shape
  p.settings.format = f.id; p.settings.width = f.w; p.settings.height = f.h;
  setDesignSize(f.w, f.h);
  for (const s of standard) reflowSlide(s);
}
/** Change the show's shape (landscape, tall, …). One undo step. */
export function setShowFormat(id) {
  if (!formatById(id) || app.project.settings.format === id) return false;
  change((p) => applyFormat(p, id));
  return true;
}

export function undo() {
  if (!undoStack.length) return;
  redoStack.push(JSON.stringify(app.project));
  app.project = JSON.parse(undoStack.pop());
  syncDesign();
  reindex(); markDirty(); fixSelection(); emit("change");
}
export function redo() {
  if (!redoStack.length) return;
  undoStack.push(JSON.stringify(app.project));
  app.project = JSON.parse(redoStack.pop());
  syncDesign();
  reindex(); markDirty(); fixSelection(); emit("change");
}
export const canUndo = () => undoStack.length > 0;
export const canRedo = () => redoStack.length > 0;

export function setProject(p, filePath = null) {
  app.project = normalizeProject(p);
  app.filePath = filePath;
  undoStack.length = 0; redoStack.length = 0;
  syncDesign();
  reindex();
  // Never trust preview paths stored in a show file; they are regenerated from the cache.
  for (const m of app.project.media) { m.thumb = null; m.proxy = null; delete m.missing; delete m.error; }
  app.sel = { slides: new Set(), current: app.project.slides[0]?.id || null, tile: null, tile2: null, text: null };
  if (app.sel.current) app.sel.slides.add(app.sel.current);
  app.libSel.clear();
  app.dirty = false;
  app.playhead = 0;
  emit("change");
  emit("select");
  emit("dirty");
}

function fixSelection() {
  const ids = new Set(app.project.slides.map((s) => s.id));
  for (const id of [...app.sel.slides]) if (!ids.has(id)) app.sel.slides.delete(id);
  if (!ids.has(app.sel.current)) {
    app.sel.current = [...app.sel.slides][0] || app.project.slides[0]?.id || null;
    app.sel.tile = app.sel.tile2 = app.sel.text = null;
  }
  const s = currentSlide();
  if (s) {
    if (app.sel.tile && !s.tiles.some((t) => t.id === app.sel.tile)) app.sel.tile = null;
    if (app.sel.tile2 && (!app.sel.tile || !s.tiles.some((t) => t.id === app.sel.tile2))) app.sel.tile2 = null;
    if (app.sel.text && !s.texts.some((t) => t.id === app.sel.text)) app.sel.text = null;
    if (!app.sel.slides.size) app.sel.slides.add(s.id);
  }
  for (const id of [...app.libSel]) if (!app.mediaById.has(id)) app.libSel.delete(id);
}

export const currentSlide = () => app.project.slides.find((s) => s.id === app.sel.current) || null;
export const currentIndex = () => app.project.slides.findIndex((s) => s.id === app.sel.current);
export const currentTile = () => currentSlide()?.tiles.find((t) => t.id === app.sel.tile) || null;
export const currentText = () => currentSlide()?.texts.find((t) => t.id === app.sel.text) || null;
export const selectedSlides = () => app.project.slides.filter((s) => app.sel.slides.has(s.id));

export function selectSlide(id, mode = "single") {
  const sl = app.project.slides;
  if (mode === "toggle") {
    if (app.sel.slides.has(id) && app.sel.slides.size > 1) app.sel.slides.delete(id);
    else app.sel.slides.add(id);
  } else if (mode === "range" && app.sel.current) {
    const a = sl.findIndex((s) => s.id === app.sel.current), b = sl.findIndex((s) => s.id === id);
    app.sel.slides = new Set(sl.slice(Math.min(a, b), Math.max(a, b) + 1).map((s) => s.id));
  } else app.sel.slides = new Set([id]);
  if (mode !== "range") app.sel.current = id;
  else if (!app.sel.slides.has(app.sel.current)) app.sel.current = id;
  app.sel.tile = app.sel.tile2 = app.sel.text = null;
  app.panMode = false;
  app.swapPick = false;
  emit("select");
}
export function selectItem(kind, id) {
  app.sel.tile = kind === "tile" ? id : null;
  app.sel.tile2 = null;
  app.sel.text = kind === "text" ? id : null;
  app.swapPick = false;
  if (kind !== "tile") app.panMode = false;
  emit("select");
}
/** Pick (or un-pick) a second photo box on the current slide, ready to swap with the selected one. */
export function selectSecondTile(id) {
  if (!app.sel.tile || app.sel.tile === id) return;
  app.sel.tile2 = app.sel.tile2 === id ? null : id;
  app.panMode = false;
  emit("select");
}
// What belongs to the photo (and so moves with it in a swap); the box keeps its place, size and tilt.
const TILE_CONTENT = ["mediaId", "fit", "focusX", "focusY", "zoom", "motion", "motionAmount", "trimStart", "trimEnd", "muted", "volume", "kb", "grade"];
/** Swap the photos / videos of two boxes on a slide. The boxes themselves stay where they are. */
export function swapTiles(slideId, idA, idB) {
  let done = false;
  change((p) => {
    const s = p.slides.find((x) => x.id === slideId);
    const a = s?.tiles.find((t) => t.id === idA), b = s?.tiles.find((t) => t.id === idB);
    if (!a || !b || a === b) return;
    for (const k of TILE_CONTENT) { const v = a[k]; a[k] = b[k]; b[k] = v; }
    done = true;
  });
  app.swapPick = false;
  app.sel.tile2 = null;
  emit("select");
  return done;
}

export function slideDefaults() {
  const s = app.project.settings;
  return { duration: s.defaultDuration, transition: s.defaultTransition, transitionDuration: s.defaultTransitionDuration };
}

// ---------- media
export async function addMediaItems(items) {
  const byPath = new Map(app.project.media.map((m) => [m.path, m]));
  netHosts.trust(items.map((it) => hostOf(it.path))); // the user picked these files themselves
  const added = [], all = [];
  for (const it of items) {
    const ex = byPath.get(it.path);
    if (ex) { all.push(ex); continue; }
    const m = { ...it, id: uid("m") };
    byPath.set(m.path, m);
    added.push(m);
    all.push(m);
  }
  if (added.length) {
    change((p) => p.media.push(...added), { undo: false });
    api.requestProxies(added).catch(() => {});
  }
  return all;
}
export function mediaUsage() {
  const u = new Map();
  for (const s of app.project.slides) for (const t of s.tiles) if (t.mediaId) u.set(t.mediaId, (u.get(t.mediaId) || 0) + 1);
  for (const t of app.project.music) u.set(t.mediaId, (u.get(t.mediaId) || 0) + 1);
  return u;
}

// ---------- slide building helpers
export function applyStylePreset(slide, key) {
  const pr = STYLE_PRESETS[key];
  if (!pr) return;
  slide.style = { ...pr.style };
  slide.stylePreset = key;
  const multi = slide.tiles.length > 1;
  const layout = layoutById(slide.layoutId);
  if (layout && !layout.full) {
    const rects = layoutRects(layout);
    slide.tiles.forEach((t, i) => { if (rects[i]) t.rect = { ...rects[i] }; t.rotation = 0; });
  }
  if (pr.tilt && multi) {
    for (const t of slide.tiles) {
      const sh = 0.9;
      const cx = t.rect.x + t.rect.w / 2, cy = t.rect.y + t.rect.h / 2;
      t.rect = { x: cx - (t.rect.w * sh) / 2, y: cy - (t.rect.h * sh) / 2, w: t.rect.w * sh, h: t.rect.h * sh };
      t.rotation = Math.round((Math.random() * 8 - 4) * 10) / 10;
    }
  }
}

/** Change a slide's layout, keeping media in order. Returns number of media dropped. */
export function applyLayout(slide, layoutId) {
  const layout = layoutById(layoutId);
  if (!layout) return 0;
  const rects = layoutRects(layout);
  const old = slide.tiles;
  const withMedia = old.filter((t) => t.mediaId);
  const tiles = rects.map((r, i) => {
    const src = withMedia[i];
    if (src) return { ...src, rect: r, rotation: 0, fit: rects.length === 1 || (wholeMode() && src.fit === "fit") ? src.fit : "fill" };
    return newTile(r);
  });
  slide.tiles = tiles;
  slide.layoutId = layoutId;
  if (rects.length === 1 && tiles[0].mediaId) {
    const m = app.mediaById.get(tiles[0].mediaId);
    if (m && showWhole(m) && !layout.margin) tiles[0].fit = "fit";
  }
  if (slide.stylePreset) applyStylePreset(slide, slide.stylePreset);
  return Math.max(0, withMedia.length - rects.length);
}

/** Build a slide for a set of media using the best-matching layout. */
export function slideForMedia(mediaIds, opts = {}) {
  const medias = mediaIds.map((id) => app.mediaById.get(id)).filter(Boolean);
  const d = slideDefaults();
  if (medias.length === 1 && medias[0].kind === "video") {
    const m = medias[0];
    const s = newSlide("full", d);
    const t = s.tiles[0];
    t.mediaId = m.id;
    t.fit = wholeMode() || showWhole(m, true) ? "fit" : "fill";
    t.muted = opts.muted ?? false;
    const maxClip = opts.maxClip ?? 9999;
    t.trimEnd = m.duration > maxClip ? maxClip : null;
    s.duration = Math.max(1, Math.round(Math.min(m.duration, maxClip) * 10) / 10);
    return s;
  }
  const { layout, order } = bestLayout(medias, opts.prevLayout, opts.rng);
  const s = newSlide(layout.id, d);
  s.tiles.forEach((t, i) => {
    const m = medias[order[i]];
    t.mediaId = m.id;
    if (wholeMode() || (medias.length === 1 && showWhole(m))) t.fit = "fit";
    if (m.kind === "video") t.muted = true;
  });
  if (medias.length > 1) s.duration = Math.round(d.duration * (1 + 0.12 * (medias.length - 1)) * 10) / 10;
  return s;
}

export function insertSlides(slides, index = null) {
  change((p) => {
    const at = index ?? (currentIndex() >= 0 ? currentIndex() + 1 : p.slides.length);
    p.slides.splice(at, 0, ...slides);
  });
  if (slides.length) {
    app.sel.slides = new Set(slides.map((s) => s.id));
    app.sel.current = slides[0].id;
    app.sel.tile = app.sel.tile2 = app.sel.text = null;
    emit("select");
  }
}
export function deleteSlides(ids) {
  const set = new Set(ids);
  let idx = app.project.slides.findIndex((s) => set.has(s.id));
  change((p) => { p.slides = p.slides.filter((s) => !set.has(s.id)); });
  const sl = app.project.slides;
  if (sl.length) selectSlide(sl[Math.min(idx, sl.length - 1)].id);
  else emit("select");
}
export function duplicateSlides(ids) {
  const set = new Set(ids);
  const copies = [];
  change((p) => {
    const out = [];
    for (const s of p.slides) {
      out.push(s);
      if (set.has(s.id)) {
        const c = JSON.parse(JSON.stringify(s));
        c.id = uid("s");
        c.tiles.forEach((t) => (t.id = uid("t")));
        c.texts.forEach((t) => (t.id = uid("x")));
        out.push(c);
        copies.push(c);
      }
    }
    p.slides = out;
  });
  if (copies.length) { app.sel.slides = new Set(copies.map((c) => c.id)); app.sel.current = copies[0].id; emit("select"); }
}
