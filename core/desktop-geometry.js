// Small geometry helpers for the desktop stage. Stage coordinates are CSS
// pixels with the origin at the top-left corner of the stage: x to the right,
// y DOWN (like the screen). Rectangles are { x, y, w, h }.

export const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
export const lerp = (a, b, t) => a + (b - a) * t;

/** Minimum-jerk ease: 0 -> 1 with zero velocity and acceleration at both ends. */
export function minJerk(t) {
  const s = clamp(t, 0, 1);
  return s * s * s * (10 + s * (-15 + 6 * s));
}

/** Smoothstep between two edges. */
export function smoothstep(a, b, x) {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Move `value` toward `target` by at most `step`. */
export function approach(value, target, step) {
  if (value < target) return Math.min(target, value + step);
  return Math.max(target, value - step);
}

/** Signed smallest difference between two angles in degrees (-180..180]. */
export function angleDelta(from, to) {
  let delta = (to - from) % 360;
  if (delta > 180) delta -= 360;
  if (delta <= -180) delta += 360;
  return delta;
}

export function rectsIntersect(a, b) {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/** Overlap of two rectangles, or null. */
export function rectIntersection(a, b) {
  const x = Math.max(a.x, b.x); const y = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.w, b.x + b.w); const bottom = Math.min(a.y + a.h, b.y + b.h);
  return right > x && bottom > y ? { x, y, w: right - x, h: bottom - y } : null;
}

/**
 * `base` minus every rectangle in `holes`, as rectangles that do not overlap
 * each other. (What is left of Cornelius when windows cover parts of him.)
 */
export function subtractRects(base, holes) {
  let pieces = [{ ...base }];
  for (const hole of holes) {
    const next = [];
    for (const piece of pieces) {
      const cut = rectIntersection(piece, hole);
      if (!cut) { next.push(piece); continue; }
      const right = piece.x + piece.w; const bottom = piece.y + piece.h;
      if (cut.y > piece.y) next.push({ x: piece.x, y: piece.y, w: piece.w, h: cut.y - piece.y });                         // above
      if (cut.y + cut.h < bottom) next.push({ x: piece.x, y: cut.y + cut.h, w: piece.w, h: bottom - cut.y - cut.h });      // below
      if (cut.x > piece.x) next.push({ x: piece.x, y: cut.y, w: cut.x - piece.x, h: cut.h });                              // left
      if (cut.x + cut.w < right) next.push({ x: cut.x + cut.w, y: cut.y, w: right - cut.x - cut.w, h: cut.h });            // right
    }
    pieces = next;
    if (!pieces.length) break;
  }
  return pieces;
}

/**
 * CSS clip-path for the visible pieces of an element whose top-left corner is
 * at `origin` on the stage. Returns 'none' when nothing is cut away.
 */
export function clipPathFor(box, holes) {
  const covering = holes.filter((hole) => rectsIntersect(box, hole));
  if (!covering.length) return 'none';
  const pieces = subtractRects(box, covering);
  if (!pieces.length) return 'inset(50%)';
  const n = (value) => String(Math.round(value * 100) / 100);
  return `path("${pieces.map((piece) => `M${n(piece.x - box.x)} ${n(piece.y - box.y)}h${n(piece.w)}v${n(piece.h)}h${n(-piece.w)}Z`).join('')}")`;
}

/**
 * Screen pixels <-> the stage. `stage` is the overlay's rectangle on the screen
 * in device-independent pixels and `scale` the display's scale factor; tools
 * outside the app (PowerShell, xwininfo) speak physical pixels, measured from
 * `origin`, the display's top-left corner in physical pixels.
 */
export function physicalToStage(rect, { stage, display, scale = 1, origin = null }) {
  const from = origin || { x: display.x * scale, y: display.y * scale };
  return {
    x: (rect.x - from.x) / scale + display.x - stage.x, y: (rect.y - from.y) / scale + display.y - stage.y,
    w: rect.w / scale, h: rect.h / scale,
  };
}

export function stageToPhysical(point, { stage, display, scale = 1, origin = null }) {
  const from = origin || { x: display.x * scale, y: display.y * scale };
  return { x: Math.round((point.x + stage.x - display.x) * scale + from.x), y: Math.round((point.y + stage.y - display.y) * scale + from.y) };
}
