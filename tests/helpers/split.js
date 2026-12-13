// Deterministic pseudo-random chunking of a string, to prove that stream
// parsers do not depend on where the transport cuts the data.
export function splitRandomly(text, seed, maxPiece = 9) {
  const pieces = [];
  let state = (seed * 2654435761) >>> 0 || 1;
  let i = 0;
  while (i < text.length) {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    const size = 1 + (state % maxPiece);
    pieces.push(text.slice(i, i + size));
    i += size;
  }
  return pieces;
}

export const everyCut = (text) => Array.from({ length: Math.max(0, text.length - 1) }, (_, i) => [text.slice(0, i + 1), text.slice(i + 1)]);
