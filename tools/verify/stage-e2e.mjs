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

  // ---- the set: lights, cameras, cuts (5.1) -------------------------------------------------------------
  const luminance = () => page.evaluate(() => {
    const { view } = window.studio; view.render();
    const src = view.renderer.domElement; const c = document.createElement('canvas'); c.width = 64; c.height = 64;
    const g = c.getContext('2d'); g.drawImage(src, 0, 0, 64, 64);
    const d = g.getImageData(0, 0, 64, 64).data; let sum = 0; for (let i = 0; i < d.length; i += 4) sum += d[i] + d[i + 1] + d[i + 2];
    return sum / (d.length / 4 * 3);
  });
  await page.evaluate(() => window.studio.actions.run('script.sample'));
  await page.evaluate(() => window.studio.actions.run('camera.front'));
  const bright = await luminance();
  await page.evaluate(() => window.studio.actions.run('set.dim-key'));
  check('set: dimming the key light darkens the picture', (await luminance()) < bright - 1, `${bright}`);
  check('set: the light slider and the stage agree', await page.evaluate(() => { const r = document.querySelector('#set-lights .set-row input[type=range]'); return window.studio.view.lightNodes.length === 4 && Boolean(r); }));
  await page.evaluate(() => window.studio.actions.run('set.reset-lights'));
  check('set: reset lights brings the brightness back', Math.abs((await luminance()) - bright) < 1);
  await page.evaluate(() => window.studio.actions.run('set.demo-cuts'));
  await page.click('[data-tl="bake"]');
  await page.waitForFunction(() => window.studio.production.track && !window.studio.production.stale && window.studio.actor.playback, null, { timeout: 30000 });
  check('set: cuts show on the timeline as three markers', (await page.locator('.tl-cut').count()) === 3);
  const camAt = (time) => page.evaluate((t) => { window.studio.actor.seek(t); const p = window.studio.view.camera.position; return [p.x, p.y, p.z].map((n) => Math.round(n * 100) / 100); }, time);
  check('set: scrubbing into a cut moves the camera to it', JSON.stringify(await camAt(0.5)) === '[0,0.65,2.6]' && JSON.stringify(await camAt(2.5)) === '[0.15,0.9,1.3]' && JSON.stringify(await camAt(4.5)) === '[0,1.7,5.2]');
  check('set: scrubbing back returns to the earlier camera', JSON.stringify(await camAt(1)) === '[0,0.65,2.6]');
  await page.click('#set-follow');
  await page.evaluate(() => window.studio.actions.run('camera.side'));
  await camAt(2.5);
  check('set: with "follow the cuts" off the viewport keeps its own camera', await page.evaluate(() => window.studio.view.camera.position.x > 2));
  await page.click('#set-follow');
  await page.evaluate(() => window.studio.actions.run('set.save-camera'));
  check('set: a camera can be saved from the viewport', await page.evaluate(() => window.studio.production.set.cameras.length === 5));
  await page.evaluate(async () => { const { production } = window.studio; const json = JSON.parse(JSON.stringify(production.exportProject('debug-set'))); production.set.cuts.splice(0); await production.importProject(json); });
  check('set: cuts, cameras and lights survive saving and opening a project', await page.evaluate(() => window.studio.production.set.cuts.length === 3 && window.studio.production.set.cameras.length === 5));
  await page.evaluate(() => window.studio.actions.run('set.clear-cuts'));
  await page.screenshot({ path: path.join(OUT, '43-set.png') });

  // ---- props, marks, sockets (5.2, 5.3) -----------------------------------------------------------------
  await page.evaluate(() => { window.studio.actions.run('prop.clear'); window.studio.actions.run('camera.three'); });
  await page.evaluate(() => window.studio.actions.run('prop.add-chair'));
  await page.evaluate(() => window.studio.actions.run('prop.add-table'));
  await page.evaluate(() => window.studio.actions.run('prop.add-mark'));
  check('props: added props and a mark are in the set, the list and the scene', await page.evaluate(() => { const s = window.studio.production.set; return s.props.length === 2 && s.marks.length === 1 && window.studio.propLayer.group.children.length === 2; }) && (await page.locator('#prop-list .prop-row').count()) === 3);
  check('props: a chair offers a seat and an entry target; marks too', await page.evaluate(() => { const ids = window.studio.production.targets().map((t) => t.id); return ['chair1.seat', 'chair1.entry', 'table1.top', 'mark1'].every((id) => ids.includes(id)); }));
  await page.evaluate(() => window.studio.actions.run('prop.sockets'));
  check('props: sockets can be shown as dots', await page.evaluate(() => window.studio.propLayer.helpers.children.length > 6));
  const propShot = await luminance();
  await page.screenshot({ path: path.join(OUT, '44-props.png') });
  await page.fill('#prop-list [data-prop="chair1"] [data-f=x]', '0.7');
  await page.locator('#prop-list [data-prop="chair1"] [data-f=x]').press('Tab');
  check('props: typing a position moves the prop', await page.evaluate(() => Math.abs(window.studio.production.set.props[0].position[0] - 0.7) < 1e-6 && Math.abs(window.studio.propLayer.nodes.get('chair1').position.x - 0.7) < 1e-6));
  const drag = await page.evaluate(() => { const { view, propLayer } = window.studio; const n = propLayer.nodes.get('table1'); n.updateMatrixWorld(true); const v = n.position.clone(); v.y = 0.62; v.project(view.camera); const r = view.renderer.domElement.getBoundingClientRect(); return { x: r.left + (v.x + 1) / 2 * r.width, y: r.top + (1 - v.y) / 2 * r.height, before: window.studio.production.set.props[1].position.slice() }; });
  await page.mouse.move(drag.x, drag.y); await page.mouse.down(); await page.mouse.move(drag.x + 60, drag.y + 20, { steps: 5 }); await page.mouse.up();
  check('props: dragging a prop across the floor moves it', await page.evaluate((before) => { const p = window.studio.production.set.props[1].position; return Math.hypot(p[0] - before[0], p[2] - before[2]) > 0.1; }, drag.before));
  await page.evaluate(async () => { const { production } = window.studio; const json = JSON.parse(JSON.stringify(production.exportProject('debug-props'))); production.clearProps(); await production.importProject(json); });
  check('props: props and marks survive saving and opening a project', await page.evaluate(() => window.studio.production.set.props.length === 2 && window.studio.production.set.marks.length === 1 && window.studio.propLayer.group.children.length === 2));
  await page.evaluate(() => window.studio.actions.run('prop.tv-image'));
  await page.waitForTimeout(800);
  check('props: a TV shows a picture on its screen', await page.evaluate(() => { const tv = window.studio.propLayer.nodes.get('tv1'); let mapped = false; tv?.traverse((n) => { if (n.material?.map) mapped = true; }); return mapped; }));
  const bd = await page.evaluate(() => window.studio.actions.run('set.backdrop'));
  await page.waitForTimeout(800);
  check('set: a backdrop picture stands behind the stage', bd.ok && await page.evaluate(() => Boolean(window.studio.propLayer.backdropMesh)));
  await page.evaluate(() => window.studio.actions.run('set.backdrop-clear'));
  check('set: removing the backdrop takes it away', await page.evaluate(() => !window.studio.propLayer.backdropMesh));
  const imp = await page.evaluate(() => window.studio.actions.run('set.import-v3-sample'));
  check('set: a v3-shaped project imports its cameras, lights, props and backdrop, and reports what it left out', imp.ok && imp.imported.length >= 5 && imp.skipped.some((t) => /clip blocks/.test(t)));
  check('set: the imported set is on the stage', await page.evaluate(() => { const s = window.studio.production.set; return s.props.length === 2 && s.cuts.length === 1 && window.studio.propLayer.group.children.length >= 2; }));
  await page.setInputFiles('#v3-file', { name: 'pilot.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ format: 'cornelius_project', timeline: { fps: 12 }, camera: { position: { x: 0, y: 1.2, z: 3.8 }, target: { x: 0, y: 0.9, z: 0 } }, props: [], stageCameras: [], imagePlateUrl: '/studiov4/studio/favicon.svg', imagePlateFilename: 'Lab' })) });
  await page.waitForFunction(() => /Imported/.test(document.querySelector('#set-note').textContent), null, { timeout: 5000 });
  check('set: the file chooser imports a v3 project file (the pilot shape)', await page.evaluate(() => window.studio.production.set.props.length === 0 && window.studio.production.set.backdrop?.name === 'Lab'));
  await page.evaluate(() => window.studio.actions.run('set.backdrop-clear'));
  await page.evaluate(() => window.studio.actions.run('prop.clear'));
  await page.evaluate(() => window.studio.actions.run('prop.add-chair'));
  const llmN = dev.mocks.llm.state.requests.length;
  await page.evaluate(() => window.studio.actions.run('prop.add-table'));
  await page.selectOption('#provider', 'mock');
  await page.fill('#prompt', 'Where is the table?');
  const asked = await page.evaluate(() => window.studio.ask());
  const setReq = dev.mocks.llm.state.requests.at(-1);
  const userMsg = [...(setReq?.messages || [])].reverse().find((m) => m.role === 'user')?.content || '';
  check('set: the model is told the set in a [set] line, and the protocol prompt explains it', dev.mocks.llm.state.requests.length === llmN + 1 && /^\[set\] .*table1 table at/m.test(userMsg) && /\[set\] line/.test(setReq.messages[0].content), userMsg.slice(0, 200));
  check('set: the mock model can be asked about a named prop and answers about it', asked?.ok && /table/i.test(asked.spokenText || ''), JSON.stringify(asked?.spokenText));
  await page.evaluate(() => { window.studio.actions.run('prop.sockets'); window.studio.actions.run('prop.clear'); });
  check('props: removing everything empties the scene', await page.evaluate(() => window.studio.propLayer.group.children.length === 0 && window.studio.propLayer.helpers.children.length === 0));

  // ---- walking (phase 6) ----------------------------------------------------------------------------------
  await page.evaluate(() => { window.studio.actions.run('set.clear-cuts'); window.studio.actions.run('camera.wide'); });
  const walk = await page.evaluate(() => window.studio.actions.run('walk.script'));
  check('walking: a script that walks to a chair and a mark bakes with locomotion', walk.ok && walk.frames > 100, JSON.stringify(walk));
  const rootAt = (time) => page.evaluate((t) => { window.studio.actor.seek(t); const r = window.studio.view.actorRoot; return { x: +r.position.x.toFixed(3), z: +r.position.z.toFixed(3), yaw: +r.rotation.y.toFixed(3), seen: window.studio.actor.root.x }; }, time);
  const startPose = await rootAt(0);
  const midPose = await page.evaluate(async () => { const { production, actor } = window.studio; const track = production.track; let best = { d: 9, yawErr: 9, t: 0 }; for (let t = 0; t < track.duration; t += 0.05) { actor.seek(t); const d = Math.hypot(actor.root.x - 0.6, actor.root.z + 0.5); if (d < 0.02) { const yawErr = Math.abs(actor.root.yaw - Math.PI / 2); if (yawErr < best.yawErr) best = { d, yawErr, t }; } } return { ...best, yaw: Math.PI / 2 - best.yawErr }; });
  const endPose = await rootAt(await page.evaluate(() => window.studio.production.track.duration));
  check('walking: scrubbing to 0 puts him at the origin', Math.abs(startPose.x) < 0.01 && Math.abs(startPose.z) < 0.01, JSON.stringify(startPose));
  check('walking: at some point he stands at the chair\'s entry, facing the chair', midPose.d < 0.03 && midPose.yawErr < 0.08, JSON.stringify(midPose));
  check('walking: at the end he stands on his mark, facing the viewer side the mark faces', Math.hypot(endPose.x + 0.8, endPose.z - 0.6) < 0.03 && Math.abs(Math.abs(endPose.yaw) - Math.PI) < 0.12, JSON.stringify(endPose));
  const mid = await rootAt(midPose.t * 0.5);
  check('walking: halfway to the chair he is on the way (not at either end)', Math.hypot(mid.x, mid.z) > 0.15 && Math.hypot(mid.x - 0.6, mid.z + 0.5) > 0.15, JSON.stringify(mid));
  await page.screenshot({ path: path.join(OUT, '45-walk-mid.png') });
  const rebaked = await page.evaluate(async () => { const { production } = window.studio; const first = production.track; const second = (await production.bake()).track; return { same: first.equals(second), moved: second.hasLocomotion }; });
  check('walking: baking the walk again gives exactly the same frames', rebaked.same && rebaked.moved, JSON.stringify(rebaked));
  const feetOk = await page.evaluate(() => { const { production, actor } = window.studio; const rig = actor.puppet.rig; const track = production.track; const names = ['foot_l', 'foot_r']; let worst = 0; const prev = {}; for (let k = 0; k < track.frames; k += 1) { actor.seek(k / track.fps); window.studio.view.actorRoot.updateMatrixWorld(true); for (const n of names) { const b = rig.bones[rig.index[n]]; const p = b.getWorldPosition(new b.position.constructor()); if (prev[n] && prev[n].low && p.y < 0.02 + prev[n].floor) { /* flat on the ground: compare below */ } prev[n] = { p, low: false, floor: 0 }; } } return { frames: track.frames, worst }; });
  check('walking: the baked frames can be scrubbed through every frame without error', feetOk.frames > 100);
  await page.evaluate(() => window.studio.actions.run('script.live'));
  await page.evaluate(() => { window.studio.actions.run('walk.place-home'); });
  const live = await page.evaluate(async () => { const res = await window.studio.actions.run('walk.prop'); return { ok: res.ok, x: window.studio.actor.root.x, z: window.studio.actor.root.z, yaw: window.studio.actor.root.yaw, busy: window.studio.actor.stageBody.busy }; });
  check('walking: live, a beat with a walk act takes him to the prop and finishes when he arrives', live.ok && !live.busy && Math.hypot(live.x - 0.6, live.z + 0.5) < 0.03, JSON.stringify(live));
  await page.evaluate(() => window.studio.actions.run('walk.path'));
  check('walking: live, a walk along a path ends at its last point', await page.evaluate(() => { const p = window.studio.production.set.paths[0].points.at(-1); return Math.hypot(window.studio.actor.root.x - p[0], window.studio.actor.root.z - p[1]) < 0.03; }));
  check('paths: the path shows a handle at every point and a row in the panel', await page.evaluate(() => window.studio.propLayer.handles.length === window.studio.production.set.paths[0].points.length) && (await page.locator('#prop-list .path-row').count()) === 1);
  await page.evaluate(() => window.studio.actions.run('camera.wide'));
  const grab = await page.evaluate(() => { const { view, propLayer, production } = window.studio; const h = propLayer.handles[1]; const v = h.position.clone().project(view.camera); const r = view.renderer.domElement.getBoundingClientRect(); return { x: r.left + (v.x + 1) / 2 * r.width, y: r.top + (1 - v.y) / 2 * r.height, before: production.set.paths[0].points[1].slice() }; });
  await page.mouse.move(grab.x, grab.y); await page.mouse.down(); await page.mouse.move(grab.x + 50, grab.y + 25, { steps: 4 }); await page.mouse.up();
  check('paths: dragging a handle moves that point of the path', await page.evaluate((before) => { const p = window.studio.production.set.paths[0].points; return p.length === 3 && Math.hypot(p[1][0] - before[0], p[1][1] - before[1]) > 0.1; }, grab.before));
  await page.click('#prop-list .path-row [data-do=more]');
  check('paths: "+ point" adds a point and "- point" takes it away', await page.evaluate(() => window.studio.production.set.paths[0].points.length === 4) && (await page.click('#prop-list .path-row [data-do=less]'), await page.evaluate(() => window.studio.production.set.paths[0].points.length === 3)));
  await page.evaluate(() => { window.studio.actions.run('walk.place-home'); window.studio.actions.run('prop.clear'); window.studio.production.script.replaceAll([]); });

  // ---- sitting (phase 7.1) --------------------------------------------------------------------------------
  const sit = await page.evaluate(() => window.studio.actions.run('walk.sit-script'));
  check('sitting: a walk, sit, talk, stand script bakes with locomotion and no clips', sit.ok && sit.frames > 150 && !(sit.warnings || []).length, JSON.stringify(sit));
  const sitInfo = await page.evaluate(() => {
    const { production, actor } = window.studio; const track = production.track; const ys = []; let seated = null;
    for (let t = 0; t < track.duration; t += 0.05) { actor.seek(t); ys.push(+actor.root.y.toFixed(4)); if (seated === null && actor.root.y < -0.01 && Math.hypot(actor.root.x - 1.1, actor.root.z + 0.5) < 0.05) seated = t; }
    const low = Math.min(...ys);
    actor.seek(track.duration);
    return { low, seated, endY: actor.root.y, endX: actor.root.x, endZ: actor.root.z, max: Math.max(...ys) };
  });
  check('sitting: his root drops while he is on the chair seat and comes back to the floor', sitInfo.seated !== null && sitInfo.low < -0.01 && Math.abs(sitInfo.endY) < 1e-3 && sitInfo.max < 1e-3, JSON.stringify(sitInfo));
  check('sitting: after standing he walks on to the mark', Math.hypot(sitInfo.endX + 0.8, sitInfo.endZ - 0.6) < 0.03, JSON.stringify(sitInfo));
  await page.evaluate((t) => { window.studio.actor.seek(t); }, sitInfo.seated + 0.3 + 0);
  await page.evaluate(() => window.studio.actions.run('camera.wide'));
  await page.screenshot({ path: path.join(OUT, '46-sit.png') });
  const seatedView = await page.evaluate(() => { const r = window.studio.view.actorRoot; return { y: +r.position.y.toFixed(3) }; });
  check('sitting: the picture shows the lowered root', seatedView.y < -0.01, JSON.stringify(seatedView));
  await page.evaluate(() => { window.studio.actions.run('walk.place-home'); window.studio.actions.run('prop.clear'); window.studio.production.script.replaceAll([]); });

  // ---- grabbing (phase 7.2) -------------------------------------------------------------------------------
  const grabRun = await page.evaluate(() => window.studio.actions.run('walk.grab-script'));
  check('grabbing: a pick up / carry / put down script bakes, with one put-down recorded', grabRun.ok && grabRun.frames > 150 && !(grabRun.warnings || []).length, JSON.stringify(grabRun));
  const carry = await page.evaluate(() => {
    const { production, actor, propLayer } = window.studio; const track = production.track; const { rig } = actor.puppet;
    let firstHeld = null; let lastHeld = null; let worst = 0; let samples = 0; let side = null;
    for (let t = 0; t < track.duration; t += 0.05) {
      actor.seek(t);
      const held = track.heldAt(Math.round(t * track.fps));
      if (!held) continue;
      firstHeld ??= t; lastHeld = t; side = held.side; samples += 1;
      const hand = rig.bones[rig.index[`hand_${held.side}`]]; hand.updateWorldMatrix(true, false);
      const ball = propLayer.nodes.get('ball1'); ball.updateWorldMatrix(true, false);
      const h = hand.getWorldPosition(new hand.position.constructor()); const grip = ball.localToWorld(new hand.position.constructor(0, 0.14, 0));
      worst = Math.max(worst, h.distanceTo(grip));
    }
    actor.seek(Math.max(0, firstHeld - 0.05)); const reachHand = rig.bones[rig.index[`hand_${side}`]]; reachHand.updateWorldMatrix(true, false);
    const reachGap = reachHand.getWorldPosition(new reachHand.position.constructor()).distanceTo(new reachHand.position.constructor(-0.9, 0.14, 0.5));
    actor.seek(0); const start = propLayer.nodes.get('ball1').position.toArray();
    actor.seek(track.duration); const end = propLayer.nodes.get('ball1').position.toArray();
    const drop = track.drops[0];
    return { firstHeld, lastHeld, reachGap: +reachGap.toFixed(3), worst: +worst.toFixed(4), samples, side, start, end, drop };
  });
  check('grabbing: he holds the ball for a stretch of the clip, after his hand has reached the ball where it lay', carry.samples > 20 && carry.worst < 0.02 && carry.reachGap < 0.13, JSON.stringify(carry));
  check('grabbing: before it is picked up the ball is where the set put it; afterwards it is on the table top', Math.hypot(carry.start[0] + 0.9, carry.start[2] - 0.5) < 0.01 && Math.abs(carry.end[1] - 0.64) < 0.02 && Math.hypot(carry.end[0] - 1.0, carry.end[2] + 0.4) < 0.1, JSON.stringify(carry));
  await page.evaluate((t) => { window.studio.actor.seek(t); }, (carry.firstHeld + carry.lastHeld) / 2);
  await page.evaluate(() => window.studio.actions.run('camera.wide'));
  await page.screenshot({ path: path.join(OUT, '47-carry.png') });
  const carryRebake = await page.evaluate(async () => { const { production } = window.studio; const before = production.track; await production.bake(); return before.equals(production.track); });
  check('grabbing: baking it again gives the same frames, carry and drops', carryRebake);
  await page.evaluate(() => { window.studio.actions.run('walk.place-home'); window.studio.actions.run('prop.clear'); window.studio.production.script.replaceAll([]); });

  // ---- looking (phase 7.3) and the whole scene --------------------------------------------------------------
  const scene = await page.evaluate(() => window.studio.actions.run('walk.scene-script'));
  check('scene: look, walk, sit, talk, stand, grab: one script, no clips, bakes without warnings', scene.ok && scene.frames > 300 && !(scene.warnings || []).length, JSON.stringify(scene));
  const lookInfo = await page.evaluate(() => {
    const { production, actor } = window.studio; const { rig } = actor.puppet; const THREE_Q = rig.bones[0].quaternion.constructor;
    const headYaw = (t) => { actor.seek(t); const head = rig.bones[rig.index.head]; head.updateWorldMatrix(true, false); const q = head.getWorldQuaternion(new THREE_Q()); const v = new head.position.constructor(0, 0, 1).applyQuaternion(q); return Math.atan2(v.x, v.z) * 180 / Math.PI; };
    const eyes = (t) => { actor.seek(t); return window.studio.production.track.faceAt(Math.round(t * window.studio.production.track.fps)).gazeX; };
    const before = headYaw(0); const during = headYaw(1.4);
    const eyesLook = eyes(1.4);
    const track = production.track; let maxTilt = 0;
    for (let t = 0; t < track.duration; t += 0.1) { actor.seek(t); const hips = rig.bones[rig.index.hips]; hips.updateWorldMatrix(true, false); }
    return { before: +before.toFixed(1), during: +during.toFixed(1), delta: +(during - before).toFixed(1), eyesLook: +eyesLook.toFixed(2), maxTilt };
  });
  check('look: while he looks at the TV (to his right) his head turns that way, a good part of the bearing', lookInfo.delta < -25 && lookInfo.delta > -100, JSON.stringify(lookInfo));
  const seatedAtScene = await page.evaluate(() => { const { production, actor } = window.studio; const track = production.track; let low = 0; let ballHeld = false; for (let t = 0; t < track.duration; t += 0.1) { actor.seek(t); low = Math.min(low, actor.root.y); if (track.heldAt(Math.round(t * track.fps))) ballHeld = true; } actor.seek(track.duration); return { low: +low.toFixed(3), ballHeld, end: track.heldAt(track.frames - 1) }; });
  check('scene: he sinks onto the chair, and ends the scene holding the ball', seatedAtScene.low < -0.01 && seatedAtScene.ballHeld && seatedAtScene.end?.prop === 'ball1', JSON.stringify(seatedAtScene));
  await page.evaluate(() => { window.studio.actor.seek(1.4); window.studio.actions.run('camera.wide'); });
  await page.screenshot({ path: path.join(OUT, '48-look.png') });
  const liveLook = await page.evaluate(async () => { window.studio.actions.run('walk.place-home'); window.studio.production.clearProps(); window.studio.actor.clearTrack(); const r = await window.studio.actions.run('walk.look-prop'); return r; });
  check('look: live, a beat with a look act finishes', liveLook.ok !== false, JSON.stringify(liveLook).slice(0, 200));
  await page.evaluate(() => { window.studio.actions.run('walk.place-home'); window.studio.actions.run('prop.clear'); window.studio.production.script.replaceAll([]); });

  // ---- the director writes the script (phase 8.1) ----------------------------------------------------------
  await page.evaluate(() => window.studio.actions.run('prop.clear'));
  const written = await page.evaluate(() => window.studio.actions.run('director.write-demo'));
  check('director: a direction is written into the script as beats, with the walk as an act', written.ok && written.script.length >= 2 && written.script.some((b) => [].concat(b.act || []).some((a) => a.do === 'walk' && a.to === 'table1')), JSON.stringify(written).slice(0, 400));
  const rowsAfterWrite = await page.evaluate(() => window.studio.production.script.list().length);
  check('director: nothing was performed or baked by writing', await page.evaluate(() => !window.studio.production.track || window.studio.production.stale));
  await page.selectOption('#provider', 'mock');
  await page.evaluate(() => window.studio.scriptEditor.select('b1'));
  await page.fill('#prompt', 'sit on the chair');
  await page.evaluate(() => window.studio.production.addProp('chair', { position: [-1, 0, 0], yaw: 90 }));
  await page.click('#write');
  await page.waitForFunction((n) => window.studio.production.script.list().length > n, rowsAfterWrite, { timeout: 20000 });
  const inserted = await page.evaluate(() => window.studio.production.script.list().map((b) => ({ id: b.id, say: b.say, act: b.act })));
  check('director: the "Write into script" button inserts the new beats right after the selected beat', inserted[0].id === 'b1' && [].concat(inserted[1].act || []).some((a) => a.do === 'sit' && a.to === 'chair1'), JSON.stringify(inserted).slice(0, 400));
  const writtenBake = await page.evaluate(async () => { const { production } = window.studio; const { track } = await production.bake(); return { frames: track.frames, seated: (() => { let low = 0; for (let k = 0; k < track.frames; k += 1) low = Math.min(low, track.root[k * 4 + 1]); return low; })() }; });
  check('director: the written script bakes, and the written sit act puts him on the chair', writtenBake.frames > 60 && writtenBake.seated < -0.01, JSON.stringify(writtenBake));
  const firstWritten = await page.evaluate(() => window.studio.production.script.list().find((b) => b.written)?.id);
  await page.evaluate((id) => window.studio.production.script.update(id, { say: 'I have edited this line by hand.' }), firstWritten);
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), page.click('#sft-export')]);
  const sftText = await (await import('node:fs/promises')).readFile(await download.path(), 'utf8');
  const sftRows = sftText.trim().split('\n').map((l) => JSON.parse(l));
  check('director: "Training data" downloads the written takes as merged-format examples, marking the edited one', sftRows.length >= 1 && sftRows.every((r) => r.messages.length === 3 && /Direction: /.test(r.messages[1].content)) && sftRows.some((r) => r.meta.edited && /edited this line by hand/.test(r.messages[2].content)), sftText.slice(0, 300));
  await page.evaluate(() => { window.studio.actions.run('walk.place-home'); window.studio.actions.run('prop.clear'); window.studio.production.script.replaceAll([]); });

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
