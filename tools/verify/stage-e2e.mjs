#!/usr/bin/env node
// End-to-end check of the studio page in headless Chrome, against the dev
// server with the avatar's mock LLM and mock Kokoro (no network, no keys).
// This is the phase 2 gate: the six demo scenes perform in the browser, the
// live path (model -> beats -> speech -> puppet) works through the studio's
// own /api routes, and nothing logs an error.
//
//   cd tools/verify && npm install
//   node stage-e2e.mjs [--chrome /usr/bin/google-chrome] [--out out/] [--scenes hello,shrug] [--skip-actions]
//   node stage-e2e.mjs --url http://linuxbox.local:8000/studiov4/
//
// With --url it checks a running server instead (the FastAPI app on the box):
// boot, the demo scenes and the test bench only, since there is no mock model
// to ask there.
//
// Writes screenshots and stage-e2e-report.json to --out; exits non-zero on any failure.
// Draws with Chrome's software renderer: frame rates here say nothing about a real GPU.
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { mkdir, writeFile, mkdtemp } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { startDevServer } from '../../scripts/dev-server.js';
import { DEMO_SCENE_IDS } from '../../core/demo-script.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const option = (name, fallback) => { const index = args.indexOf(`--${name}`); return index >= 0 ? args[index + 1] : fallback; };
const SKIP_ACTIONS = process.argv.includes('--skip-actions');      // faster iteration: leave out the run-every-action loop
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
const dev = URL_GIVEN ? { page: URL_GIVEN, close: async () => {} } : await startDevServer({ port: 0, mock: true, projectsDir: await mkdtemp(path.join(os.tmpdir(), 'studiov4-e2e-')), log: () => {} });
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
  page.on('crash', () => console.log('PAGE CRASHED'));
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
  const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
  const skip = new Set(['character.hoodie-zombie', 'character.office-zombie', ...(hasFfmpeg ? [] : ['export.mp4'])]);   // 17-18 MB each: minutes in a software renderer
  const failedActions = [];
  for (const action of actionList) {
    if (SKIP_ACTIONS || skip.has(action.id) || (URL_GIVEN && !action.offline)) continue;
    const result = await page.evaluate((id) => window.studio.actions.run(id), action.id);
    if (result.ok === false) failedActions.push(`${action.id}: ${result.error || JSON.stringify(result).slice(0, 120)}`);
    if (['camera.three', 'overlay.capsules'].includes(action.id)) await page.screenshot({ path: path.join(OUT, `30-action-${action.id}.png`) });
  }
  check(`debug actions: all ${actionList.length - skip.size}${URL_GIVEN ? ' offline' : ''} run and report ok`, failedActions.length === 0, failedActions.join(' | ') || `${actionList.length} listed, zombie characters skipped`);
  await page.evaluate(() => { window.studio.actions.run('overlay.capsules'); window.studio.actions.run('overlay.skeleton'); window.studio.actions.run('overlay.hud'); });

  // ---- script, bake and timeline (phase 3) -------------------------------------------------------
  await page.evaluate(() => { window.studio.actions.run('script.live'); window.studio.actions.run('camera.three'); });
  await page.evaluate(() => window.studio.actions.run('script.sample'));
  await page.click('[data-tl="bake"]');
  await page.waitForFunction(() => window.studio.production.track && window.studio.actor.playback, null, { timeout: 60000 });
  const baked = await page.evaluate(() => {
    const { production, actor } = window.studio;
    return { frames: production.track.frames, beats: production.track.beats.length, speech: production.track.speech.length, blocks: document.querySelectorAll('.tl-block').length, stale: production.stale, showing: Boolean(actor.playback), status: document.querySelector('[data-tl="status"]').textContent };
  });
  check('timeline: Bake produces a track and shows it', baked.frames > 100 && baked.showing && !baked.stale, baked.status);
  check('timeline: one block per beat', baked.blocks === baked.beats && baked.beats === 4, `${baked.blocks} blocks, ${baked.speech} speech clips`);
  await page.screenshot({ path: path.join(OUT, '40-timeline-baked.png') });

  const probe = () => page.evaluate(() => {
    const { actor, production } = window.studio;
    const rig = actor.puppet.rig; const track = production.track; const t = actor.playback.time;
    const k = Math.round(t * track.fps);
    let worst = 0;
    for (let i = 0; i < track.boneCount; i += 1) for (let c = 0; c < 4; c += 1) worst = Math.max(worst, Math.abs(rig.bones[i].quaternion.toArray()[c] - track.bones[(k * track.boneCount + i) * 4 + c]));
    return { time: t, frame: k, worst, playing: actor.playback.playing, label: document.querySelector('[data-tl="time"]').textContent };
  });
  await page.evaluate(() => window.studio.actions.run('script.pause'));
  const box = await page.locator('.tl-canvas').boundingBox();
  await page.mouse.click(box.x + 150, box.y + 40);
  await page.waitForTimeout(150);
  const clicked = await probe();
  check('timeline: clicking the lane poses him at that time, exactly as baked', Math.abs(clicked.time - 150 / 90) < 0.05 && clicked.worst < 1e-6, JSON.stringify(clicked));
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(100);
  const stepped = await probe();
  check('timeline: Right arrow steps one frame', Math.abs(stepped.time - clicked.time - 1 / 30) < 1e-6 || stepped.frame === clicked.frame + 1, `${clicked.frame} -> ${stepped.frame}`);
  await page.keyboard.press('Space');
  await page.waitForTimeout(700);
  const playing = await probe();
  check('timeline: Space plays, and playback advances', playing.playing && playing.time > stepped.time + 0.3, `t=${playing.time.toFixed(2)}`);
  await page.keyboard.press('Space');
  const paused = await probe();
  check('timeline: Space pauses', !paused.playing);
  await page.keyboard.press('Home');
  await page.waitForTimeout(100);
  check('timeline: Home goes to the first frame', (await probe()).frame === 0);
  await page.fill('#prompt', 'typing here must not move the playhead');
  await page.focus('#prompt');
  await page.keyboard.press('Space');
  await page.waitForTimeout(200);
  check('timeline: keys typed into a text field are left alone', !(await probe()).playing);
  await page.evaluate(() => window.studio.actions.run('script.bake'));
  const again = await page.evaluate(() => ({ track: window.studio.production.track.frames, speech: window.studio.production.speech.size }));
  const rebake = await page.evaluate(async () => { const a = window.studio.production.track; await window.studio.production.bake(); return a.equals(window.studio.production.track); });
  check('bake: baking again gives identical frames in the browser, with all speech cached', rebake, `${again.track} frames, ${again.speech} cached clips`);
  await page.evaluate(() => window.studio.production.script.update('b2', { say: 'Honestly? I really do not know about that.' }));
  check('timeline: editing the script marks the bake stale', await page.evaluate(() => window.studio.production.stale));
  await page.evaluate(() => window.studio.actions.run('script.live'));
  check('timeline: Live hands the body back to the puppet', await page.evaluate(() => !window.studio.actor.playback));
  await page.fill('#prompt', '');

  // ---- script editor and projects (3.7, 3.8) -------------------------------------------------------
  await page.evaluate(() => window.studio.actions.run('script.sample'));
  await page.click('[data-tl="bake"]');
  await page.waitForFunction(() => window.studio.production.track && !window.studio.production.stale, null, { timeout: 30000 });
  check('editor: one row per beat', (await page.locator('.se-row').count()) === 4);
  const endBefore = await page.evaluate(() => window.studio.production.track.beats[0].end);
  await page.fill('.se-row:nth-child(1) .se-say', 'Hello there! I am Cornelius, and it is really very nice to meet you.');
  await page.waitForFunction((before) => window.studio.production.track && !window.studio.production.stale && window.studio.production.track.beats[0].end > before + 1, endBefore, { timeout: 30000 });
  const edited = await page.evaluate(() => ({ text: document.querySelector('.tl-block').textContent, end: window.studio.production.track.beats[0].end }));
  check('editor: typing a longer line re-bakes on its own and the lane block follows', /really very nice/.test(edited.text) && edited.end > endBefore + 1, `${endBefore.toFixed(2)} s -> ${edited.end.toFixed(2)} s`);
  const revision = await page.evaluate(() => window.studio.production.script.revision);
  if (!(await page.locator('.se-row:nth-child(3) details').evaluate((node) => node.open))) await page.locator('.se-row:nth-child(3) details summary').click();
  await page.fill('.se-row:nth-child(3) .se-motions', '[{"part": ');
  check('editor: broken motions JSON is reported and does not touch the script', (await page.textContent('.se-row:nth-child(3) .se-error')).length > 3 && (await page.evaluate(() => window.studio.production.script.revision)) === revision);
  await page.click('.tl-block >> nth=1');
  check('editor: clicking a lane block selects its row and moves the playhead there', (await page.evaluate(() => document.querySelector('.se-row.selected')?.dataset.beat)) === 'b2' && (await page.evaluate(() => window.studio.actor.playback.time)) > 0.5);
  await page.fill('#project-name', 'E2E show');
  await page.click('#project-save');
  await page.waitForFunction(() => [...document.querySelectorAll('#project-list option')].some((o) => o.value === 'E2E show.studio4.json'), null, { timeout: 10000 });
  await page.evaluate(() => window.studio.production.script.replaceAll([{ say: 'Something else entirely.' }]));
  await page.selectOption('#project-list', 'E2E show.studio4.json');
  await page.click('#project-open');
  await page.waitForFunction(() => window.studio.production.script.length === 4, null, { timeout: 10000 });
  check('project: Open brings the saved script back and drops the bake', await page.evaluate(() => !window.studio.production.track && /really very nice/.test(window.studio.production.script.get('b1').say)));
  await page.click('[data-tl="bake"]');
  await page.waitForFunction(() => window.studio.production.track, null, { timeout: 30000 });
  check('project: baking the opened project works with the speech cache from the file', await page.evaluate(() => window.studio.production.track.frames > 100));
  await page.screenshot({ path: path.join(OUT, '41-editor.png') });

  // ---- audio and export (phase 4) ---------------------------------------------------------------------
  await page.evaluate(() => { window.studio.actions.run('audio.clear'); window.studio.actions.run('script.sample'); });
  await page.click('[data-tl="bake"]');
  await page.waitForFunction(() => window.studio.production.track && !window.studio.production.stale && window.studio.actor.playback, null, { timeout: 30000 });
  check('audio: the stock sounds are offered', (await page.locator('#stock .stock-item').count()) >= 5);
  await page.evaluate(() => window.studio.actor.seek(1.0));
  await page.locator('#stock .stock-item button').first().click();
  check('audio: a stock sound lands on the lane at the playhead', await page.evaluate(() => window.studio.production.audio.length === 1 && Math.abs(window.studio.production.audio[0].start - 1) < 0.05) && (await page.locator('.tl-audio-block.sfx').count()) === 1);
  const sfx = await page.locator('.tl-audio-block.sfx').boundingBox();
  await page.mouse.move(sfx.x + 5, sfx.y + 8); await page.mouse.down(); await page.mouse.move(sfx.x + 95, sfx.y + 8, { steps: 4 }); await page.mouse.up();
  check('audio: dragging a sound block moves it in time', await page.evaluate(() => window.studio.production.audio[0].start > 1.7));
  check('audio: a sound on the lane does not make the bake stale', await page.evaluate(() => !window.studio.production.stale));
  await page.evaluate(() => window.studio.actor.play({ from: 0 }));
  await page.waitForTimeout(600);
  const audioState = await page.evaluate(() => { const a = window.studio.audioPlayback; return { context: a.context?.state, position: a.position(), time: window.studio.actor.playback.time }; });
  check('audio: playing starts the sound context in step with the playhead', audioState.context && audioState.position !== null && Math.abs(audioState.position - audioState.time) < 0.3, JSON.stringify(audioState));
  await page.evaluate(() => window.studio.actor.pause());
  check('audio: pausing silences it', await page.evaluate(() => window.studio.audioPlayback.position() === null));
  const out = await page.evaluate(() => window.studio.actions.run('export.mp4').catch((e) => ({ ok: false, error: e.message })));
  if (hasFfmpeg) check('export: a tiny MP4 renders and encodes through the export routes', out.ok && out.frames > 100 && out.bytes > 2000, JSON.stringify(out));
  await page.screenshot({ path: path.join(OUT, '42-audio-export.png') });
  await page.evaluate(() => window.studio.actions.run('script.live'));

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
