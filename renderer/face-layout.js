// Geometry of the drawn face. FaceDecal renders with these numbers and the
// puppet uses the same ones to know where "nose", "mouth", ... are, so the two
// can never drift apart. Positions are in the head bone's local frame.
import * as THREE from 'three';

export const FACE_LAYOUT = Object.freeze({
  canvasSize: 512,
  decalSize: 0.285,
  decalCurveRadius: 0.3,
  decalPosition: Object.freeze([0, 0.05, 0.127]),
  eyes: Object.freeze({ x: 136, y: 80, width: 240, height: 150, spacing: 38, cell: 128 }),
  mouth: Object.freeze({ x: 186, y: 230, width: 140, height: 90 }),
});

/** Canvas pixel -> point on the curved decal, in head-local coordinates. */
export function faceSurfacePoint(px, py, out = new THREE.Vector3()) {
  const { canvasSize, decalSize, decalCurveRadius, decalPosition } = FACE_LAYOUT;
  const x = (px / canvasSize - 0.5) * decalSize;
  const y = (0.5 - py / canvasSize) * decalSize;
  return out.set(decalPosition[0] + x, decalPosition[1] + y, decalPosition[2] - (x * x) / (2 * decalCurveRadius));
}

/** Outward normal of the decal at head-local x. */
faceSurfacePoint.normal = (x, out = new THREE.Vector3()) => out.set((x - FACE_LAYOUT.decalPosition[0]) / FACE_LAYOUT.decalCurveRadius, 0, 1).normalize();

const { eyes, mouth } = FACE_LAYOUT;
const eyeCentreY = eyes.y + eyes.height / 2;
const mouthCentreY = mouth.y + mouth.height / 2;
const eyeOffsetX = (eyes.spacing / eyes.cell) * eyes.width;
const centreX = FACE_LAYOUT.canvasSize / 2;

/** Canvas-pixel positions of facial features, derived from the draw layout. */
export const FACE_FEATURES_PX = Object.freeze({
  eye_r: [centreX - eyeOffsetX, eyeCentreY],          // character's right eye is on the viewer's left
  eye_l: [centreX + eyeOffsetX, eyeCentreY],
  nose: [centreX, (eyeCentreY + 38 + mouthCentreY - 20) / 2],
  mouth: [centreX, mouthCentreY],
  forehead: [centreX, eyes.y + 12],
  chin: [centreX, mouth.y + mouth.height + 22],
  cheek_r: [centreX - eyeOffsetX * 1.25, mouthCentreY - 18],
  cheek_l: [centreX + eyeOffsetX * 1.25, mouthCentreY - 18],
});

export function faceLandmarkPoint(name, out = new THREE.Vector3()) {
  const pixel = FACE_FEATURES_PX[name];
  if (!pixel) throw new Error(`Unknown face landmark "${name}".`);
  return faceSurfacePoint(pixel[0], pixel[1], out);
}
