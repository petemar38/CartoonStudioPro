// One rendered frame as an image blob. Kept apart from stage-view.js, whose per-frame path stays synchronous.

export async function captureFrame(view, { width, height, type = 'image/jpeg', quality = 0.92 }) {
  const { canvas, end } = view.beginCapture({ width, height });
  try {
    return await new Promise((resolve) => canvas.toBlob(resolve, type, quality));
  } finally {
    end();
  }
}
