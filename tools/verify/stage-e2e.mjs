#!/usr/bin/env node
// End-to-end check of the studio page in headless Chrome, against the dev
// server with the avatar's mock LLM and mock Kokoro (no network, no keys).
// This is the phase 2 gate: the six demo scenes perform in the browser, the
// live path (model -> beats -> speech -> puppet) works through the studio's
// own /api routes, and nothing logs an error.
//
//   cd tools/verify && npm install
//   node stage-e2e.mjs [--chrome /usr/bin/google-chrome] [--out out/] [--scenes hello,shrug]
//   node stage-e2e.mjs --url http://linuxbox.local:8000/studiov4/
//
// With --url it checks a running server instead (the FastAPI app on the box):
// boot, the demo scenes and the test bench only, since there is no mock model
// to ask there.
//
// Writes screenshots and stage-e2e-report.json to --out; exits non-zero on any failure.
// Draws with Chrome's software renderer: frame rates here say nothing about a real GPU.
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { startDevServer } from '../../scripts/dev-server.js';
import { DEMO_SCENE_IDS } from '../../core/demo-script.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const option = (name, fallback) => { const index = args.indexOf(`--${name}`); return index >= 0 ? args[index + 1] : fallback; };
const OUT = path.resolve(option('out', path.join(HERE, 'out')));
const CHROME = option('chrome', process.env.CHROME || '/usr/bin/google-chrome');
const SCENES = (option('scenes', '') || DEMO_SCENE_IDS.join(',')).split(',').filter(Boolean);
const URL_GIVEN = option('url', null);

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};
const info = (line) => console.log(`INFO  ${line}`);

await mkdir(OUT, { recursive: true });
const dev = URL_GIVEN ? { page: URL_GIVEN, close: async () => {} } : await startDevServer({ port: 0, mock: true, log: () => {} });
const browser = await chromium.launch({
  executablePath: CHROME,
  args: ['--autoplay-policy=no-user-gesture-required', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
const consoleErrors = [];
const failedRequests = [];
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
  page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()); });
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`));
  page.on('requestfailed', (request) => failedRequests.push(`${request.method()} ${request.url()} ${request.failure()?.errorText}`));
  page.on('response', (response) => { if (response.status() >= 400) failedRequests.push(`${response.status()} ${response.url()}`); });

  // ---- boot ---------------------------------------------------------------------------
  const started = Date.now();
  await page.goto(dev.page);
  await page.waitForFunction(() => window.studio?.actor?.ready && document.querySelector('#loading').classList.contains('hidden'), null, { timeout: 60000 });
  check('page boots, Cornelius is on stage', true, `${((Date.now() - started) / 1000).toFixed(1)} s`);
  const boot = await page.evaluate(() => window.studio.getDebugState());
  check('the character is the reference rig', boot.character === 'cornelius', boot.character);
  check('the stage draws (draw calls > 0)', boot.view.drawCalls > 0, `${boot.view.drawCalls} draw calls, ${boot.view.triangles} triangles`);
  const providers = await page.evaluate(() => window.studio.providers());
  if (URL_GIVEN) info(`providers: ${providers.providers.map((p) => `${p.id}${p.available ? '' : '(no key)'}`).join(', ') || 'none'}`);
  else check('providers are offered by the studio server', providers.providers.map((p) => p.id).join(',') === 'mock,deepseek,gemini,local', providers.providers.map((p) => `${p.id}${p.available ? '' : '(no key)'}`).join(', '));
  check('the page never learns a key or its variable name', !JSON.stringify(providers).match(/keyEnv|API_KEY|Bearer/));
  await page.screenshot({ path: path.join(OUT, '00-boot.png') });
  check('boot logs no errors', consoleErrors.length === 0, consoleErrors.join(' | '));

  // ---- the six demo scenes, offline speech -------------------------------------------------
  for (const [index, id] of SCENES.entries()) {
    consoleErrors.length = 0;
    const run = page.evaluate((scene) => window.studio.startDemo([scene]), id);
    // Two looks per scene: early in the gesture and later on.
    await page.waitForFunction(() => window.studio.events.some((event) => event.type === 'beat-start'), null, { timeout: 20000 }).catch(() => {});
    await page.waitForTimeout(1300);
    await page.screenshot({ path: path.join(OUT, `${String(index + 1).padStart(2, '0')}-${id}-a.png`) });
    await page.waitForTimeout(1400);
    await page.screenshot({ path: path.join(OUT, `${String(index + 1).padStart(2, '0')}-${id}-b.png`) });
    const result = await run;
    const state = await page.evaluate(() => {
      const events = window.studio.events.splice(0);
      return {
        beats: events.filter((event) => event.type === 'beat').length,
        warnings: events.filter((event) => event.type === 'warning').map((event) => event.message),
        idle: window.studio.director.idle,
        puppet: window.studio.getDebugState().puppet,
      };
    });
    check(`scene "${id}" performs in the browser`, result.ok && state.beats > 0 && state.idle && !state.warnings.length && !consoleErrors.length,
      `${state.beats} beat${state.beats === 1 ? '' : 's'}${state.warnings.length ? `, warnings: ${state.warnings.join(' | ')}` : ''}${consoleErrors.length ? `, console: ${consoleErrors.join(' | ')}` : ''}`);
  }

  // ---- test bench: Perform JSON ------------------------------------------------------------
  const bench = await page.evaluate(() => window.studio.perform([{ say: 'Watch this.', motions: [{ part: 'hand_r', reach: 'nose', on: 'this', hold: 0.6 }, { part: 'head', tilt: 10, hold: 'beat' }] }], { liveSpeech: false }));
  check('test bench: a pasted payload performs', bench.ok && bench.warnings.length === 0, JSON.stringify(bench));
  const junk = await page.evaluate(() => window.studio.perform('{"say": "Oops", "motions": [{"part": "tail", "wag": 99}]}', { liveSpeech: false }));
  check('test bench: what the protocol cannot use is reported, not thrown', junk.ok && junk.warnings.length > 0, junk.warnings.join(' | '));

  if (!URL_GIVEN) {
  // ---- live path: mock model through /api/llm/mock, mock Kokoro through /api/tts/generate -------------------------
  await page.selectOption('#provider', 'mock');
  await page.evaluate(() => window.studio.events.splice(0));
  const ttsBefore = dev.mocks.speech.state.requests.length;
  const llmBefore = dev.mocks.llm.state.requests.length;
  await page.fill('#prompt', 'Touch your nose, please.');
  const live = await page.evaluate(() => window.studio.ask());
  const liveEvents = await page.evaluate(() => window.studio.events.splice(0));
  const request = dev.mocks.llm.state.requests.at(-1);
  check('live: the model is asked through the studio server', dev.mocks.llm.state.requests.length === llmBefore + 1 && request?.model === 'mock-lfm', `model ${request?.model}, ${request?.messages?.length} messages`);
  check('live: the studio persona and the protocol prompt are sent', /studio stage/.test(request?.messages?.[0]?.content || '') && /"say"/.test(request?.messages?.[0]?.content || ''));
  check('live: the reply is performed', live?.ok && live.beats > 0, `${live?.beats} beats, said: ${JSON.stringify(live?.spokenText || '').slice(0, 80)}`);
  const synthesised = dev.mocks.speech.state.requests.slice(ttsBefore);
  check('live: every sentence goes to Kokoro through /api/tts/generate', synthesised.length > 0 && synthesised.every((entry) => entry.voice === 'af_bella' && entry.speed === 1.05), `${synthesised.length} requests`);
  check('live: no speech error, no warning', !liveEvents.some((event) => event.type === 'tts-error' || event.type === 'warning' || event.type === 'error'), liveEvents.filter((event) => /error|warning/.test(event.type)).map((event) => event.message).join(' | '));
  await page.screenshot({ path: path.join(OUT, '20-live-after.png') });

  // ---- a provider without a key fails cleanly ----------------------------------------------------
  await page.selectOption('#provider', 'deepseek');
  const note = await page.textContent('#provider-note');
  check('a provider without a key is flagged in the panel', /no API key/.test(note), note);
  const refused = await page.evaluate(() => window.studio.ask('Hello there.'));
  const status = await page.textContent('#status');
  check('asking it reports the missing key instead of failing silently', refused?.ok === false && /API key/.test(status), status);
  // That refusal is the expected 503: it is not a failure of the page.
  const expected = failedRequests.filter((line) => /\/api\/llm\/deepseek\//.test(line));
  failedRequests.splice(0, failedRequests.length, ...failedRequests.filter((line) => !expected.includes(line)));
  consoleErrors.splice(0, consoleErrors.length, ...consoleErrors.filter((line) => !/status of 503/.test(line)));
  }

  // ---- stop in the middle --------------------------------------------------------------------------
  const long = page.evaluate(() => window.studio.startDemo(['think']));
  await page.waitForTimeout(900);
  await page.keyboard.press('Escape');
  const stopped = await long;
  await page.waitForTimeout(1500);
  const after = await page.evaluate(() => window.studio.getDebugState());
  check('Esc stops a scene and the puppet relaxes', stopped.cancelled && after.pipeline.directorIdle && !after.speaking, JSON.stringify({ cancelled: stopped.cancelled, idle: after.pipeline.directorIdle }));

  // ---- the debug actions menu: every action runs and reports ok ----------------------------------
  const actionList = await page.evaluate(() => window.studio.actions.list());
  const skip = new Set(['character.hoodie-zombie', 'character.office-zombie']);   // 17-18 MB each: minutes in a software renderer
  const failedActions = [];
  for (const action of actionList) {
    if (skip.has(action.id) || (URL_GIVEN && !action.offline)) continue;
    const result = await page.evaluate((id) => window.studio.actions.run(id), action.id);
    if (result.ok === false) failedActions.push(`${action.id}: ${result.error || JSON.stringify(result).slice(0, 120)}`);
    if (['camera.three', 'overlay.capsules'].includes(action.id)) await page.screenshot({ path: path.join(OUT, `30-action-${action.id}.png`) });
  }
  check(`debug actions: all ${actionList.length - skip.size}${URL_GIVEN ? ' offline' : ''} run and report ok`, failedActions.length === 0, failedActions.join(' | ') || `${actionList.length} listed, zombie characters skipped`);
  await page.evaluate(() => { window.studio.actions.run('overlay.capsules'); window.studio.actions.run('overlay.skeleton'); window.studio.actions.run('overlay.hud'); });

  // ?action= runs actions on load, in order
  const second = await browser.newPage({ viewport: { width: 1280, height: 760 } });
  second.on('pageerror', (error) => consoleErrors.push(`pageerror (second page): ${error.message}`));
  await second.goto(`${dev.page}?action=camera.face,face.surprised,overlay.hud`);
  await second.waitForFunction(() => window.studio?.urlActions, null, { timeout: 60000 });
  const fromUrl = await second.evaluate(() => window.studio.urlActions);
  await second.waitForTimeout(400);
  await second.screenshot({ path: path.join(OUT, '31-url-actions.png') });
  check('?action= runs the listed actions on load, in order', fromUrl.map((r) => `${r.id}:${r.ok}`).join(',') === 'camera.face:true,face.surprised:true,overlay.hud:true', JSON.stringify(fromUrl));
  check('?action= opens the debug drawer', await second.evaluate(() => !document.querySelector('#debug-drawer').hidden));
  await second.close();

  check('no console errors', consoleErrors.length === 0, consoleErrors.join(' | '));
  check('no failed requests', failedRequests.length === 0, failedRequests.join(' | '));
  const fps = (await page.evaluate(() => window.studio.getDebugState())).fps;
  info(`software-rendered frame rate here: ${fps} fps (not representative of a GPU)`);
} catch (error) {
  check('the run completed', false, error.stack || error.message);
} finally {
  await browser.close();
  await dev.close();
}

const failed = results.filter((result) => !result.ok);
await writeFile(path.join(OUT, 'stage-e2e-report.json'), JSON.stringify({ at: new Date().toISOString(), results }, null, 2));
console.log(`\n${results.length - failed.length}/${results.length} checks passed. Screenshots and report: ${OUT}`);
process.exit(failed.length ? 1 : 0);
