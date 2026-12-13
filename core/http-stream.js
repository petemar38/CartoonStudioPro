// Streams an HTTP response body as decoded text chunks. Shared by the Electron
// main process (LLM proxy), the mock tooling and the tests, so the same code
// path that runs in the app is the one under test.

/**
 * @param request { url, method?, headers?, body? (object or string), timeoutMs? }
 * @param options { onText(text), signal, fetch }
 * @returns { ok, status, error? } (never throws for HTTP-level failures)
 */
export async function streamRequest(request, { onText, signal = null, fetch: fetchImpl = globalThis.fetch } = {}) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal) { if (signal.aborted) controller.abort(); else signal.addEventListener('abort', abort, { once: true }); }
  // The timeout covers connecting and the wait for the first byte only; a slow
  // CPU-bound model may legitimately stream for minutes.
  let timer = request.timeoutMs ? setTimeout(abort, request.timeoutMs) : null;
  try {
    const response = await fetchImpl(request.url, {
      method: request.method || 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', ...(request.headers || {}) },
      body: typeof request.body === 'string' ? request.body : JSON.stringify(request.body ?? {}),
      signal: controller.signal,
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      let message = detail.slice(0, 500);
      try { const parsed = JSON.parse(detail); message = parsed?.error?.message || parsed?.error || parsed?.detail || message; } catch { /* plain text */ }
      return { ok: false, status: response.status, error: typeof message === 'string' ? message : JSON.stringify(message) };
    }
    const decoder = new TextDecoder('utf-8');
    if (!response.body) {
      const text = await response.text();
      if (timer) { clearTimeout(timer); timer = null; }
      if (text) onText?.(text);
      return { ok: true, status: response.status };
    }
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (timer) { clearTimeout(timer); timer = null; }
      if (done) break;
      const text = decoder.decode(value, { stream: true });
      if (text) onText?.(text);
    }
    const rest = decoder.decode();
    if (rest) onText?.(rest);
    return { ok: true, status: response.status };
  } catch (error) {
    if (signal?.aborted) return { ok: false, status: 0, error: 'cancelled', cancelled: true };
    if (controller.signal.aborted) return { ok: false, status: 0, error: 'The language model did not answer in time.' };
    const cause = error?.cause?.code || error?.cause?.message || '';
    return { ok: false, status: 0, error: `${error?.message || error}${cause ? ` (${cause})` : ''}` };
  } finally {
    if (timer) clearTimeout(timer);
    signal?.removeEventListener?.('abort', abort);
  }
}

/** Only http(s) URLs without embedded credentials may be requested. */
export function assertSafeHttpUrl(value, label = 'URL') {
  let url;
  try { url = new URL(String(value)); } catch { throw new Error(`${label} is not a valid URL.`); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error(`${label} must be an HTTP(S) URL without embedded credentials.`);
  }
  return url;
}
