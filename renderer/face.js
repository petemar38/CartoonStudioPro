import * as THREE from 'three';
import { VISEME_WEIGHT_TABLE, clamp } from './visemes.js';
import { FACE_LAYOUT } from './face-layout.js';

// The layout constants below are shared with the puppet (face-layout.js) so
// "touch the nose" always means where the nose is actually drawn.
const CELL = FACE_LAYOUT.eyes.cell;
const CANVAS = FACE_LAYOUT.canvasSize;
const EYE_STYLES = ['neutral', 'wide', 'focused', 'laugh', 'blink', 'angry', 'wink', 'deadpan', 'curious', 'skeptical'];
const MOUTH_STYLES = ['X', 'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'SMILE'];
const EXPRESSION_EYES = Object.freeze({
  neutral: 'neutral', curious: 'curious', surprised: 'wide', skeptical: 'skeptical', focused: 'focused',
  happy: 'laugh', angry: 'angry',
});
/** Mouth shown while not speaking, per expression. */
const EXPRESSION_REST_MOUTH = Object.freeze({ happy: 'SMILE' });
export const FACE_EXPRESSIONS = Object.freeze(Object.keys(EXPRESSION_EYES));

function drawEyes(context, x, y, style) {
  context.save();
  context.translate(x + 64, y + 64);
  const eyeRadius = 26;
  const spacing = FACE_LAYOUT.eyes.spacing;
  if (style === 'blink') {
    context.strokeStyle = '#111625';
    context.lineWidth = 6;
    context.lineCap = 'round';
    context.beginPath();
    context.moveTo(-spacing - 20, 0); context.lineTo(-spacing + 20, 0);
    context.moveTo(spacing - 20, 0); context.lineTo(spacing + 20, 0);
    context.stroke();
    context.restore();
    return;
  }

  context.fillStyle = '#ffffff';
  context.strokeStyle = '#111625';
  context.lineWidth = 4;
  for (const side of [-1, 1]) {
    context.beginPath();
    context.ellipse(side * spacing, 0, eyeRadius, eyeRadius * 1.25, 0, 0, Math.PI * 2);
    context.fill(); context.stroke();
  }

  const pupilRadius = style === 'wide' ? 9 : 14;
  const pupilY = style === 'laugh' ? -4 : 0;
  const pupilX = style === 'focused' ? 6 : style === 'curious' ? 4 : style === 'skeptical' ? -3 : 0;
  context.fillStyle = '#1e293b';
  context.beginPath();
  context.arc(-spacing + pupilX, pupilY, pupilRadius, 0, Math.PI * 2);
  context.arc(spacing + (style === 'focused' ? -6 : pupilX), pupilY, style === 'skeptical' ? 10 : pupilRadius, 0, Math.PI * 2);
  context.fill();
  context.fillStyle = '#ffffff';
  context.beginPath();
  context.arc(-spacing - 4, pupilY - 4, 4, 0, Math.PI * 2);
  context.arc(spacing - 4, pupilY - 4, 4, 0, Math.PI * 2);
  context.fill();
  context.fillStyle = 'rgba(255,255,255,0.4)';
  context.beginPath();
  context.arc(-spacing + 3, pupilY + 3, 2, 0, Math.PI * 2);
  context.arc(spacing + 3, pupilY + 3, 2, 0, Math.PI * 2);
  context.fill();

  context.strokeStyle = '#b83e12';
  context.lineWidth = 6;
  context.lineCap = 'round';
  context.beginPath();
  if (style === 'angry') {
    context.moveTo(-spacing - 22, -32); context.lineTo(-spacing + 18, -20);
    context.moveTo(spacing - 18, -20); context.lineTo(spacing + 22, -32);
  } else if (style === 'wide') {
    context.moveTo(-spacing - 20, -36); context.quadraticCurveTo(-spacing, -44, -spacing + 20, -36);
    context.moveTo(spacing - 20, -36); context.quadraticCurveTo(spacing, -44, spacing + 20, -36);
  } else if (style === 'curious') {
    context.moveTo(-spacing - 20, -40); context.quadraticCurveTo(-spacing, -48, -spacing + 20, -34);
    context.moveTo(spacing - 20, -28); context.quadraticCurveTo(spacing, -34, spacing + 20, -28);
  } else if (style === 'skeptical') {
    context.moveTo(-spacing - 22, -42); context.quadraticCurveTo(-spacing, -48, -spacing + 20, -36);
    context.moveTo(spacing - 20, -22); context.lineTo(spacing + 22, -30);
  } else {
    context.moveTo(-spacing - 20, -28); context.quadraticCurveTo(-spacing, -34, -spacing + 20, -28);
    context.moveTo(spacing - 20, -28); context.quadraticCurveTo(spacing, -34, spacing + 20, -28);
  }
  context.stroke();
  context.restore();
}

function drawMouth(context, x, y, viseme) {
  context.save();
  context.translate(x + 64, y + 64);
  context.strokeStyle = '#111625';
  context.fillStyle = '#831843';
  context.lineWidth = 5;
  context.lineCap = 'round';
  context.lineJoin = 'round';
  context.beginPath();
  switch (viseme) {
    case 'X':
      context.moveTo(-22, 1); context.quadraticCurveTo(0, 3, 22, 0); context.stroke(); break;
    case 'A':
      context.moveTo(-24, 0); context.lineTo(24, 0); context.stroke(); break;
    case 'B':
      context.rect(-24, -8, 48, 16); context.fillStyle = '#ffffff'; context.fill(); context.stroke();
      context.beginPath(); context.moveTo(-24, 0); context.lineTo(24, 0); context.stroke(); break;
    case 'C':
      context.ellipse(0, 2, 24, 16, 0, 0, Math.PI * 2); context.fill(); context.stroke();
      context.fillStyle = '#ffffff'; context.fillRect(-16, -14, 32, 8); break;
    case 'D':
      context.ellipse(0, 4, 20, 26, 0, 0, Math.PI * 2); context.fill(); context.stroke();
      context.fillStyle = '#db2777'; context.beginPath(); context.ellipse(0, 22, 14, 7, 0, 0, Math.PI * 2); context.fill();
      context.fillStyle = '#ffffff'; context.fillRect(-12, -22, 24, 6); break;
    case 'E':
      context.ellipse(0, 3, 16, 20, 0, 0, Math.PI * 2); context.fill(); context.stroke();
      context.fillStyle = '#ffffff'; context.fillRect(-8, -17, 16, 5); break;
    case 'F':
      context.arc(0, 2, 11, 0, Math.PI * 2); context.fill(); context.stroke(); break;
    case 'G':
      context.moveTo(-22, 6); context.quadraticCurveTo(0, 14, 22, 6); context.stroke();
      context.fillStyle = '#ffffff'; context.beginPath(); context.rect(-16, -6, 32, 12); context.fill(); context.stroke(); break;
    case 'H':
      context.ellipse(0, 2, 22, 18, 0, 0, Math.PI * 2); context.fill(); context.stroke();
      context.fillStyle = '#db2777'; context.beginPath(); context.ellipse(0, 2, 12, 14, 0, 0, Math.PI * 2); context.fill();
      context.fillStyle = '#ffffff'; context.fillRect(-14, -16, 28, 6); break;
    case 'SMILE':
      context.arc(0, -6, 24, 0.2, Math.PI - 0.2); context.closePath(); context.fill(); context.stroke();
      context.fillStyle = '#ffffff'; context.fillRect(-16, -6, 32, 8); break;
    default:
      context.ellipse(0, 0, 16, 18, 0, 0, Math.PI * 2); context.fill(); context.stroke();
  }
  context.restore();
}

function createAtlas() {
  const canvas = document.createElement('canvas');
  canvas.width = CELL * 10;
  canvas.height = CELL * 2;
  const context = canvas.getContext('2d');
  EYE_STYLES.forEach((style, index) => drawEyes(context, index * CELL, 0, style));
  MOUTH_STYLES.forEach((viseme, index) => drawMouth(context, index * CELL, CELL, viseme));
  return canvas;
}

function curvedGeometry(width, height, radius = 0.3) {
  const geometry = new THREE.PlaneGeometry(width, height, 16, 1);
  const positions = geometry.attributes.position;
  for (let index = 0; index < positions.count; index += 1) {
    const x = positions.getX(index);
    positions.setZ(index, -(x * x) / (2 * radius));
  }
  geometry.computeVertexNormals();
  return geometry;
}

export class FaceDecal {
  constructor(headBone) {
    this.atlas = createAtlas();
    this.canvas = document.createElement('canvas');
    this.canvas.width = CANVAS;
    this.canvas.height = CANVAS;
    this.context = this.canvas.getContext('2d');
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.generateMipmaps = false;

    this.mesh = new THREE.Mesh(
      curvedGeometry(FACE_LAYOUT.decalSize, FACE_LAYOUT.decalSize, FACE_LAYOUT.decalCurveRadius),
      new THREE.MeshBasicMaterial({
        map: this.texture, transparent: true, depthWrite: false, toneMapped: false,
        polygonOffset: true, polygonOffsetFactor: -2,
      }),
    );
    this.mesh.name = 'CorneliusFaceDecal';
    this.mesh.position.fromArray(FACE_LAYOUT.decalPosition);
    this.mesh.renderOrder = 4;
    headBone.add(this.mesh);

    this.expression = 'neutral';
    this.viseme = 'X';
    this.previousViseme = 'X';
    this.blend = 1;
    this.glasses = false;
    this.lastKey = '';
    this.update(0, { blink: 0, gazeX: 0, gazeY: 0 });
  }

  setExpression(expression) {
    this.expression = EXPRESSION_EYES[expression] ? expression : 'neutral';
  }

  setViseme(viseme) {
    let next = MOUTH_STYLES.includes(viseme) ? viseme : 'X';
    // A closed mouth takes the expression's resting shape (e.g. a smile).
    if (next === 'X' && EXPRESSION_REST_MOUTH[this.expression]) next = EXPRESSION_REST_MOUTH[this.expression];
    if (next === this.viseme) return;
    this.previousViseme = this.viseme;
    this.viseme = next;
    this.blend = 0;
  }

  drawMouthCell(viseme, alpha) {
    if (alpha <= 0.001) return;
    const column = Math.max(0, MOUTH_STYLES.indexOf(viseme));
    this.context.globalAlpha = alpha;
    const { x, y, width, height } = FACE_LAYOUT.mouth;
    this.context.drawImage(this.atlas, column * CELL, CELL, CELL, CELL, x, y, width, height);
  }

  update(dt, motion) {
    this.blend = Math.min(1, this.blend + dt * 18);
    const blink = clamp(motion.blink || 0);
    const gazeX = Math.round(clamp(motion.gazeX || 0, -1, 1) * 14);
    const gazeY = Math.round(clamp(motion.gazeY || 0, -1, 1) * 10);
    const blendStep = Math.round(this.blend * 20);
    const blinkStep = Math.round(blink * 20);
    const key = `${this.expression}|${this.previousViseme}|${this.viseme}|${blendStep}|${gazeX}|${gazeY}|${blinkStep}|${this.glasses}`;
    if (key === this.lastKey) return;
    this.lastKey = key;

    const context = this.context;
    const eyes = FACE_LAYOUT.eyes;
    context.clearRect(0, 0, CANVAS, CANVAS);
    const eyeStyle = blink > 0.72 ? 'blink' : EXPRESSION_EYES[this.expression];
    const eyeColumn = Math.max(0, EYE_STYLES.indexOf(eyeStyle));
    const openness = blink > 0.72 ? 1 : Math.max(0.12, 1 - blink * 0.92);
    const eyeHeight = eyes.height * openness;
    const eyeY = eyes.y + (eyes.height - eyeHeight) / 2 + gazeY;
    context.drawImage(this.atlas, eyeColumn * CELL, 0, CELL, CELL, eyes.x + gazeX, eyeY, eyes.width, eyeHeight);

    if (this.glasses) {
      const centerY = eyeY + eyeHeight * 0.5;
      context.strokeStyle = '#1e293b';
      context.lineWidth = 4.5;
      for (const centerX of [184, 328]) {
        context.beginPath(); context.ellipse(centerX, centerY, 56, 54, 0, 0, Math.PI * 2); context.stroke();
      }
      context.lineWidth = 4;
      context.beginPath(); context.moveTo(239, centerY - 4); context.quadraticCurveTo(256, centerY - 12, 273, centerY - 4); context.stroke();
      context.strokeStyle = 'rgba(255,255,255,0.35)';
      context.lineWidth = 2.5;
      for (const centerX of [170, 314]) {
        context.beginPath(); context.arc(centerX, centerY - 14, 18, -Math.PI * 0.75, -Math.PI * 0.25); context.stroke();
      }
    }

    this.drawMouthCell(this.previousViseme, 1 - this.blend);
    this.drawMouthCell(this.viseme, this.blend);
    context.globalAlpha = 1;
    this.texture.needsUpdate = true;
  }

  get mouthOpen() {
    return VISEME_WEIGHT_TABLE[this.viseme]?.mouthOpen || 0;
  }

  /** Take the decal off the head and free what it holds on the GPU (the character is being replaced). */
  dispose() {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.texture.dispose();
  }
}

/**
 * The face of a character whose face is part of its texture (core/characters.js, face 'none'):
 * the same interface as FaceDecal, drawing nothing. Expressions, visemes, blinks and gaze are
 * accepted and remembered, so the rest of the app need not know which kind of face it talks to.
 */
export class NoFace {
  constructor() {
    this.mesh = null;
    this.expression = 'neutral';
    this.viseme = 'X';
    this.glasses = false;
  }

  setExpression(expression) { this.expression = EXPRESSION_EYES[expression] ? expression : 'neutral'; }

  setViseme(viseme) { this.viseme = MOUTH_STYLES.includes(viseme) ? viseme : 'X'; }

  update() { /* nothing is drawn */ }

  dispose() { /* nothing is held */ }

  get mouthOpen() { return VISEME_WEIGHT_TABLE[this.viseme]?.mouthOpen || 0; }
}

/** The face for a character: drawn on the head bone, or none. */
export function createFace(kind, headBone) {
  return kind === 'decal' ? new FaceDecal(headBone) : new NoFace();
}
