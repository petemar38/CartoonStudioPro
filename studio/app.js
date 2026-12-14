// Studio v4, phase 2: the stage, one character, and the avatar's pipeline
// (protocol, stream parser, director, performer, puppet) running live in the
// browser. The timeline, the bake and the props come in later phases.
//
//   language model (/api/llm/<provider>, streamed) -> ConversationEngine -> beats
//   beats -> PerformanceDirector -> speech (/api/tts/generate) + BeatPerformer -> puppet
//
// Everything the avatar did through Electron's main process goes through the
// studio's own server instead: same origin, no keys in the page.
import { captureFrame } from './capture.js';
import { StageView } from './stage-view.js';
import { Actor } from './actor.js';
import { SpeechPlayer } from '../renderer/speech-player.js';
import { createProceduralSpeech, expressionForText } from '../renderer/visemes.js';
import { BeatPerformer } from '../core/performer.js';
import { PerformanceDirector } from '../core/director.js';
import { ConversationEngine } from '../core/conversation.js';
import { normalizePerformance, looksLikePerformance, useActNormalizer } from '../core/protocol.js';
import { normalizeStageActs } from '../core/stage-protocol.js';
import { parseLenient } from '../core/lenient-json.js';
import { DEMO_SCENES, demoScene } from '../core/demo-script.js';
import { scriptToSseFrames } from '../core/mock-llm.js';
import { streamRequest } from '../core/http-stream.js';
import { CHARACTERS, characterById, characterCapabilities } from '../core/characters.js';
import { createDebugActions } from './debug-actions.js';
import { mountDebugMenu } from './debug-menu.js';
import { Production, SAMPLE_SCRIPT } from './production.js';
import { Timeline } from './timeline.js';
import { SetPanel, followSet } from './set-panel.js';
import { describeSet } from './set-context.js';
import { PropLayer } from './prop-view.js';
import { PropPanel } from './prop-panel.js';
import { ScriptEditor } from './script-editor.js';
import { ScriptWriter } from './script-writer.js';
import { sftJsonl, sftExamples } from './sft-export.js';
import { ProjectStore } from './project.js';
import { AudioPlayback, AudioSync, clipsOf } from './audio-lane.js';
import { AudioPanel } from './audio-panel.js';
import { ExportClient, exportMp4 } from './exporter.js';

const $ = (selector) => document.querySelector(selector);
const elements = {
  status: $('#status'), mode: $('#mode-label'), dot: $('#status-dot'), loading: $('#loading'),
  caption: $('#caption'), reasoning: $('#reasoning'), viewport: $('#viewport'),
  provider: $('#provider'), providerNote: $('#provider-note'), prompt: $('#prompt'),
  ask: $('#ask'), write: $('#write'), speak: $('#speak'), stop: $('#stop'), showReasoning: $('#show-reasoning'),
  scene: $('#scene'), beatsJson: $('#beats-json'), perform: $('#perform'), playScene: $('#play-scene'), demo: $('#demo'), useTts: $('#use-tts'),
  character: $('#character'), characterNote: $('#character-note'), voice: $('#voice'), motion: $('#motion'), motionValue: $('#motion-value'), glasses: $('#glasses'),
  warnings: $('#warnings'), timeline: $('#timeline'),
  exportSize: $('#export-size'), exportButton: $('#export-mp4'), exportLink: $('#export-link'), exportProgress: $('#export-progress'), exportNote: $('#export-note'),
  audioOn: $('#audio-on'), projectName: $('#project-name'), projectSave: $('#project-save'), projectList: $('#project-list'), projectOpen: $('#project-open'),
  debugToggle: $('#debug-toggle'), debugDrawer: $('#debug-drawer'), hud: $('#hud'),
};

let config = {};
let view;
let actor;
let director;
let performer;
let liveEngine;
let demoEngine;
let production;
// Acts in this studio are the stage's (walk, turn, stop), whoever writes the beat: the model, the editor or the test bench.
useActNormalizer((raw, warnings) => normalizeStageActs(raw, warnings, (id) => Boolean(production?.findTarget(id))));
let timeline;
let scriptEditor;
let scriptWriter;
let audioPlayback;
let audioSync;
let audioPanel;
let propLayer;
const projectStore = new ProjectStore();
let providers = { default: null, providers: [] };
let switching = false;
let characterRun = 0;
let runToken = 0;
const session = { llm: 'live', speech: 'server', scene: null, mode: 'IDLE' };
const eventLog = [];

// ---- status ------------------------------------------------------------------------

function logEvent(from, event) {
  eventLog.push({ ...event, at: performance.now() / 1000, from });
  if (eventLog.length > 800) eventLog.splice(0, eventLog.length - 800);
}

function setStatus(message, isError = false) {
  elements.status.textContent = message;
  elements.status.title = message;
  elements.dot.classList.toggle('error', isError);
}

function setMode(mode) {
  session.mode = mode;
  elements.mode.textContent = mode;
  elements.dot.classList.toggle('busy', !['IDLE', 'READY', 'ERROR'].includes(mode));
}

function addWarning(message) {
  console.warn(`[puppet] ${message}`);
  logEvent('performer', { type: 'warning', message });
  const item = document.createElement('li');
  item.textContent = message;
  elements.warnings.prepend(item);
  while (elements.warnings.children.length > 30) elements.warnings.lastChild.remove();
}

function showReasoning(text, reset = false) {
  if (reset) elements.reasoning.textContent = '';
  if (text) elements.reasoning.textContent = (elements.reasoning.textContent + text).replace(/\s+/g, ' ').slice(-280);
  elements.reasoning.classList.toggle('visible', Boolean(elements.showReasoning.checked && elements.reasoning.textContent.trim()));
}

function setExpression(expression) { actor?.setExpression(expression); }

// ---- audio playback ------------------------------------------------------------------

let playback = null;
const player = new SpeechPlayer({
  onStart({ text }) {
    actor?.setSpeaking(true);
    elements.caption.textContent = text;
    elements.caption.classList.toggle('visible', Boolean(text));
    playback?.onStart?.();
  },
  onViseme(viseme) { actor?.setViseme(viseme); },
  onNotice(message) { setStatus(message); },
  onStop({ completed }) {
    actor?.setSpeaking(false);
    const finished = playback;
    playback = null;
    finished?.resolve({ completed });
  },
});

const playerAdapter = {
  play(clip, { onStart }) {
    player.stop(false);
    return new Promise((resolve) => {
      playback = { onStart, resolve };
      player.play({ audioUrl: clip.audioUrl, cues: clip.cues, duration: clip.duration, text: clip.text, useSystemVoice: false, rate: speechRate() })
        .catch((error) => {
          console.error(error);
          if (playback?.resolve === resolve) playback = null;
          resolve({ completed: false });
        });
    });
  },
  stop() { player.stop(false); },
};

// ---- speech synthesis ------------------------------------------------------------------

const speechRate = () => Number(config.speed) || 1;
const voice = () => elements.voice.value || config.voice || 'af_bella';

function offlineSpeech(text) {
  const speech = createProceduralSpeech(text, speechRate());
  return { duration: speech.duration, mouthCues: speech.cues, words: speech.words };
}

/** Kokoro through the studio server (same origin). Offline runs get simulated timing and silent lip-sync. */
const tts = {
  async synthesize(text, { signal }) {
    if (session.speech === 'offline') return { ...offlineSpeech(text), audioUrl: null };
    const response = await fetch('/api/tts/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, voice: voice(), speaker: voice(), speed: speechRate() }),
      signal,
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new Error(`speech server answered ${response.status}${detail ? `: ${detail.slice(0, 160)}` : ''}`);
    }
    const data = await response.json();
    if (!data || typeof data.audio_url !== 'string' || !Number.isFinite(Number(data.duration))) throw new Error('The speech server response is missing audio_url or duration.');
    return { audioUrl: new URL(data.audio_url, window.location.origin).toString(), duration: Number(data.duration), mouthCues: data.mouthCues, words: data.words };
  },
};

// ---- language model transports -------------------------------------------------------------

/** The studio server streams the provider's answer through /api/llm/<id>/v1/chat/completions. */
const liveTransport = { stream: (request, options) => streamRequest(request, options) };

/** Replays a scripted scene as an OpenAI-style SSE stream at a model-like token rate. */
const demoTransport = {
  async stream(_request, { onText, signal }) {
    const frames = scriptToSseFrames(session.scene.reply);
    const perSecond = Math.max(1, Number(config.demo?.tokensPerSecond) || 40);
    const started = performance.now();
    let sent = 0;
    while (sent < frames.length) {
      if (signal.aborted) return { ok: false, status: 0, error: 'cancelled', cancelled: true };
      const due = Math.min(frames.length, Math.floor(((performance.now() - started) / 1000) * perSecond) + 1);
      while (sent < due) { onText(frames[sent]); sent += 1; }
      await new Promise((resolve) => setTimeout(resolve, 1000 / perSecond));
    }
    return { ok: true, status: 200 };
  },
};

async function loadProviders() {
  elements.provider.replaceChildren();
  try {
    const response = await fetch('/api/llm/providers');
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    providers = await response.json();
  } catch (error) {
    providers = { default: null, providers: [] };
    elements.providerNote.textContent = `The studio server offers no language models (${error.message}). Demos and the test bench still work.`;
    elements.ask.disabled = true;
    return;
  }
  for (const provider of providers.providers) {
    const option = document.createElement('option');
    option.value = provider.id;
    option.textContent = `${provider.label} · ${provider.model}${provider.available ? '' : ' (no key on the server)'}`;
    elements.provider.appendChild(option);
  }
  const saved = localStorageGet('studiov4-provider');
  const pick = providers.providers.find((provider) => provider.id === saved) || providers.providers.find((provider) => provider.id === providers.default) || providers.providers[0];
  if (pick) elements.provider.value = pick.id;
  applyProvider();
}

function currentProvider() {
  return providers.providers.find((provider) => provider.id === elements.provider.value) || null;
}

function applyProvider() {
  const provider = currentProvider();
  elements.ask.disabled = !provider;
  elements.write.disabled = !provider;
  elements.providerNote.textContent = provider && !provider.available ? `${provider.label} has no API key on the server yet; asking it will fail. See server/README.md.` : '';
  if (!provider) return;
  localStorageSet('studiov4-provider', provider.id);
  const settings = {
    baseUrl: `/api/llm/${provider.id}/v1`,
    model: provider.model,
    toolMode: provider.toolMode,
    startsInThink: provider.startsInThink,
    maxTokens: provider.maxTokens,
    temperature: provider.temperature,
  };
  liveEngine?.setConfig(settings);
  scriptWriter?.setConfig(settings);
}

/** Select a provider by id (the debug actions use it). Returns false if the server does not offer it. */
function selectProvider(id) {
  if (!providers.providers.some((provider) => provider.id === id)) return false;
  elements.provider.value = id;
  applyProvider();
  return true;
}

function localStorageGet(key) { try { return localStorage.getItem(key); } catch { return null; } }
function localStorageSet(key, value) { try { localStorage.setItem(key, value); } catch { /* storage may be unavailable */ } }

// ---- pipeline events -------------------------------------------------------------------------

function onDirectorEvent(event) {
  logEvent('director', event);
  switch (event.type) {
    case 'beat-start':
      elements.stop.disabled = false;
      setExpression(event.face || (event.say ? expressionForText(event.say) : 'neutral'));
      if (session.llm !== 'demo') setMode('PERFORMING');
      break;
    case 'tts-error':
      setStatus(`Speech server: ${event.message} Performing with silent lip-sync instead.`, true);
      break;
    case 'drained':
    case 'cancelled':
    case 'retracted':
      elements.caption.classList.remove('visible');
      break;
    default:
      break;
  }
}

function onEngineEvent(event) {
  logEvent('engine', event.type === 'beat' ? { type: 'beat', id: event.meta.id, source: event.meta.source, say: event.beat.say, motions: event.beat.motions.length } : event);
  switch (event.type) {
    case 'turn-start':
      showReasoning('', true);
      actor?.setThinking(true);
      if (session.llm !== 'demo') setMode('THINKING');
      break;
    case 'state':
      actor?.setThinking(event.state === 'thinking');
      break;
    case 'reasoning':
      showReasoning(event.text);
      break;
    case 'beat':
    case 'stream-end':
      actor?.setThinking(false);
      break;
    case 'warning':
      addWarning(event.message);
      break;
    case 'error':
      setStatus(event.message, true);
      break;
    default:
      break;
  }
}

// ---- runs ------------------------------------------------------------------------------------

function stopAll(message = 'Stopped.') {
  runToken += 1;
  liveEngine?.cancel();
  scriptWriter?.cancel();
  demoEngine?.cancel();
  director?.cancel();
  player.stop(false);
  actor?.setSpeaking(false);
  actor?.setThinking(false);
  elements.stop.disabled = true;
  elements.caption.classList.remove('visible');
  showReasoning('', true);
  elements.dot.classList.remove('error');
  setStatus(message);
  setMode('IDLE');
}

function beginRun({ llm, speech, mode, status }) {
  stopAll('');
  const token = runToken;
  Object.assign(session, { llm, speech, scene: null });
  elements.stop.disabled = false;
  setMode(mode);
  setStatus(status);
  return token;
}

function finishRun(token, message = 'Ready.') {
  if (token !== runToken) return;
  actor?.setThinking(false);
  elements.stop.disabled = true;
  elements.caption.classList.remove('visible');
  showReasoning('', true);
  if (!elements.dot.classList.contains('error')) setStatus(message);
  setMode('IDLE');
}

/** The demo scenes: scripted model streams and simulated speech, through the real parser, director and puppet. */
async function startDemo(sceneIds = null) {
  if (!actor?.ready || switching) return { ok: false, error: 'not ready' };
  const scenes = Array.isArray(sceneIds) && sceneIds.length ? sceneIds.map(demoScene).filter(Boolean) : DEMO_SCENES;
  const speech = elements.useTts.checked ? 'server' : 'offline';
  const token = beginRun({ llm: 'demo', speech, mode: 'DEMO', status: 'Demo • scripted replies' });
  demoEngine.clearHistory();
  const played = [];
  for (const scene of scenes) {
    if (token !== runToken) return { ok: false, cancelled: true, played };
    session.scene = scene;
    setStatus(`Demo • ${scene.title}`);
    await demoEngine.ask({ text: scene.prompt });
    played.push(scene.id);
    if (token !== runToken) return { ok: false, cancelled: true, played };
    await new Promise((resolve) => setTimeout(resolve, 600));
  }
  finishRun(token, `Demo finished • ${played.length} scene${played.length === 1 ? '' : 's'}`);
  return { ok: true, played };
}

/** Speak the direction box as it is, through Kokoro (no language model). */
async function speakText(text = elements.prompt.value.trim()) {
  if (!actor?.ready || switching) return { ok: false, error: 'not ready' };
  if (!text) { setStatus('Type something to say first.', true); elements.prompt.focus(); return { ok: false, error: 'empty' }; }
  const token = beginRun({ llm: 'live', speech: 'server', mode: 'SPEAKING', status: 'Kokoro is speaking…' });
  for (const beat of normalizePerformance({ say: text })) director.enqueue(beat, { source: 'manual' });
  await director.finish();
  finishRun(token);
  return { ok: true };
}

/** Send the direction to the language model; the reply comes back as a performance. */
async function askModel(text = elements.prompt.value.trim()) {
  if (!actor?.ready || switching) return { ok: false, error: 'not ready' };
  if (!currentProvider()) { setStatus('No language model is available from the studio server.', true); return { ok: false, error: 'no provider' }; }
  if (!text) { setStatus('Type a direction first.', true); elements.prompt.focus(); return { ok: false, error: 'empty' }; }
  const token = beginRun({ llm: 'live', speech: 'server', mode: 'THINKING', status: `Asking ${currentProvider().label}…` });
  const result = await liveEngine.ask({ text });
  if (result?.ok) finishRun(token, `Answered • ${result.beats} beat${result.beats === 1 ? '' : 's'}`);
  else if (!result?.cancelled && token === runToken) { elements.stop.disabled = true; setMode('READY'); actor?.setThinking(false); }
  return result;
}

/**
 * Send the direction to the language model and write what comes back into the script (nothing is performed): the user then
 * reads and edits the beats and bakes them. Goes after the selected beat, else at the end.
 */
async function writeScript(text = elements.prompt.value.trim(), { after = scriptEditor?.selected ?? null } = {}) {
  if (!actor?.ready || switching || !scriptWriter) return { ok: false, error: 'not ready' };
  if (!currentProvider()) { setStatus('No language model is available from the studio server.', true); return { ok: false, error: 'no provider' }; }
  if (!text) { setStatus('Type a direction first.', true); elements.prompt.focus(); return { ok: false, error: 'empty' }; }
  const token = beginRun({ llm: 'live', speech: 'offline', mode: 'WRITING', status: `Asking ${currentProvider().label} to write the next beats…` });
  const result = await scriptWriter.write(text, { after });
  for (const warning of result.warnings || []) addWarning(warning);
  if (result.ok) {
    scriptEditor.select(result.added[0]);
    finishRun(token, `Wrote ${result.added.length} beat${result.added.length === 1 ? '' : 's'} into the script • Bake to hear and see them`);
  } else if (!result.cancelled && token === runToken) {
    elements.stop.disabled = true; setMode('READY');
    setStatus(`The model wrote nothing (${result.error}).`, true);
  }
  return result;
}

/** The takes the model wrote into the script, with the user's edits, as fine-tuning examples (downloads a .jsonl). */
function exportTrainingData() {
  const options = { persona: config.llm?.systemPrompt || '', project: production.name || '' };
  const examples = sftExamples(production.script.list(), options);
  if (!examples.length) { setStatus('Nothing to export: write some beats into the script with "Write into script" first.', true); return { ok: false, examples: 0 }; }
  download('studio-sft.jsonl', sftJsonl(production.script.list(), options), 'application/x-ndjson');
  setStatus(`Exported ${examples.length} training example${examples.length === 1 ? '' : 's'} (${examples.filter((e) => e.meta.edited).length} edited by hand).`);
  return { ok: true, examples: examples.length, edited: examples.filter((e) => e.meta.edited).length };
}

/** Perform a puppet payload exactly as a model would send it (object, array or JSON text). */
async function performPayload(payload = elements.beatsJson.value, { liveSpeech = elements.useTts.checked } = {}) {
  if (!actor?.ready || switching) return { ok: false, error: 'not ready' };
  let value = payload;
  if (typeof payload === 'string') {
    try { value = parseLenient(payload); } catch (error) {
      setStatus(`Beats JSON: ${error.message}`, true);
      return { ok: false, error: error.message };
    }
  }
  if (!looksLikePerformance(value)) {
    setStatus('Beats JSON: expected {"say": ..., "motions": [...]} or a list of those.', true);
    return { ok: false, error: 'not a puppet payload' };
  }
  const beats = normalizePerformance(value);
  const warnings = beats.flatMap((beat) => beat.warnings);
  const token = beginRun({ llm: 'live', speech: liveSpeech ? 'server' : 'offline', mode: 'TEST BENCH', status: 'Performing…' });
  for (const warning of warnings) addWarning(warning);
  for (const beat of beats) director.enqueue(beat, { source: 'manual' });
  await director.finish();
  finishRun(token, warnings.length ? `Done • ${warnings.length} warning${warnings.length === 1 ? '' : 's'}` : 'Done.');
  return { ok: true, beats: beats.length, warnings };
}

// ---- the cast ----------------------------------------------------------------------------------

const LOADING_STAGES = { download: 'reading the file', parse: 'reading the model', conform: 'fitting the rig', textures: 'decoding textures', fit: 'fitting the body', ready: 'ready' };

function applyCharacterUi(character) {
  if (!character) return;
  const can = characterCapabilities(character);
  elements.character.value = character.id;
  elements.glasses.disabled = !can.glasses;
  elements.characterNote.textContent = can.expressions ? '' : `${character.label}'s face is part of the model: no lip-sync, expressions or glasses.`;
}

async function switchCharacter(id) {
  const character = characterById(id);
  if (!actor?.ready || !character) return { ok: false, error: character ? 'not ready' : `Unknown character "${id}".` };
  if (character.id === actor.character.id && !switching) return { ok: true, id: character.id, changed: false };
  const run = characterRun += 1;
  switching = true;
  document.body.classList.add('switching');
  stopAll(`Switching to ${character.label}…`);
  setMode('LOADING');
  try {
    const result = await actor.setCharacter(character.id, { onStage: (name) => { if (run === characterRun) setStatus(`${character.label} • ${LOADING_STAGES[name] || name}…`); } });
    if (!result.ok || run !== characterRun) return { ok: false, superseded: true };
    localStorageSet('studiov4-character', character.id);
    if (run === characterRun) setStatus(`${character.label} is on stage.`);
    return { ok: true, id: character.id, changed: result.changed };
  } catch (error) {
    console.error(error);
    if (run === characterRun) { applyCharacterUi(actor.character); setStatus(`Could not load ${character.label}: ${error.message}`, true); }
    return { ok: false, error: error.message };
  } finally {
    if (run === characterRun) { switching = false; document.body.classList.remove('switching'); setMode('READY'); }
  }
}

// ---- debug helpers -----------------------------------------------------------------------------------

function clearWarnings() { elements.warnings.replaceChildren(); }

function download(name, content, type = 'application/octet-stream') {
  const blob = content instanceof Blob ? content : new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const link = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

let hudTimer = null;
function toggleHud(on = elements.hud.hidden) {
  elements.hud.hidden = !on;
  clearInterval(hudTimer);
  hudTimer = null;
  if (on) { updateHud(); hudTimer = setInterval(updateHud, 250); }
  return on;
}

function updateHud() {
  const state = debugState();
  const puppet = state.puppet || {};
  const arms = Object.entries(puppet.arms || {}).map(([side, arm]) => `${side}:${arm.active ? arm.phase || 'on' : '-'}`).join(' ');
  const feet = Object.entries(puppet.feet || {}).map(([side, foot]) => `${side}:${foot.planted ? 'planted' : 'free'}`).join(' ');
  elements.hud.textContent = [
    `mode      ${state.pipeline.mode}`,
    `fps       ${state.fps}`,
    `character ${state.character}`,
    `face      ${state.expression}${state.speaking ? ` · speaking ${state.viseme}` : ''}${state.thinking ? ' · thinking' : ''}`,
    `held      ${(puppet.heldChannels || []).join(', ') || '-'}`,
    `arms      ${arms}`,
    `feet      ${feet}`,
    `draw      ${state.view.drawCalls} calls, ${state.view.triangles} tris`,
    `provider  ${state.pipeline.provider || '-'}`,
  ].join('\n');
}

function debugState() {
  return {
    ...actor.getDebugState(),
    view: view.getDebugState(),
    fps: Math.round(fps * 10) / 10,
    speech: player.getDebugState(),
    pipeline: { mode: session.mode, directorIdle: director.idle, liveBusy: liveEngine.busy, writerBusy: Boolean(scriptWriter?.busy), demoBusy: demoEngine.busy, switching, provider: currentProvider()?.id || null },
  };
}

function mountDebug() {
  const actions = createDebugActions({
    perform: performPayload, startDemo, ask: askModel, write: writeScript, exportTrainingData, speak: speakText, stop: stopAll,
    setExpression, blink: () => actor.blink(), setGlasses: (on) => { elements.glasses.checked = on; actor.setGlasses(on); },
    setCharacter: switchCharacter, view, actor,
    providers: () => providers, reloadProviders: loadProviders, selectProvider,
    debugState, events: eventLog, clearWarnings, download, toggleHud,
    production, propLayer: () => propLayer, sampleScript: SAMPLE_SCRIPT, timeline: () => timeline, projectStore, saveProject, openProject, refreshProjects, exportVideo, audioPanel: () => audioPanel, audioPlayback: () => audioPlayback,
  });
  return mountDebugMenu({
    actions, drawer: elements.debugDrawer, toggle: elements.debugToggle,
    onResult: (action, result) => logEvent('debug', { type: 'action', id: action.id, ok: result.ok !== false }),
  });
}

// ---- interface -------------------------------------------------------------------------------------

/** A project's stage: character, voice, idle motion. Unknown or missing values keep the current ones. */
async function applyProjectStage(stage) {
  if (stage.voice && [...elements.voice.options].some((option) => option.value === stage.voice)) elements.voice.value = stage.voice;
  if (Number.isFinite(stage.motionAmount)) { elements.motion.value = String(stage.motionAmount); elements.motion.dispatchEvent(new Event('input')); }
  if (stage.character && stage.character !== actor.character?.id) { try { await switchCharacter(stage.character); } catch (error) { addWarning(`The project's character could not be loaded: ${error.message}`); } }
}

async function refreshProjects(select = null) {
  try {
    const projects = await projectStore.list();
    elements.projectList.replaceChildren(...projects.map((project) => { const option = document.createElement('option'); option.value = project.filename; option.textContent = project.filename.replace(/\.studio4\.json$/, ''); return option; }));
    if (select) elements.projectList.value = select;
    elements.projectOpen.disabled = projects.length === 0;
    return projects;
  } catch (error) {
    elements.projectOpen.disabled = true;
    setStatus(`Projects are not available: ${error.message}`, true);
    return [];
  }
}

async function saveProject(name = elements.projectName.value) {
  const saved = await production.saveProject(projectStore, name);
  await refreshProjects(saved.filename);
  setStatus(`Saved ${saved.filename} (${(saved.size / 1024).toFixed(0)} KB)`);
  return saved;
}

async function openProject(filename = elements.projectList.value) {
  const project = await production.openProject(projectStore, filename);
  elements.projectName.value = project.name;
  setStatus(`Opened ${filename}. Bake to see it on the timeline.`);
  return project;
}

/** The test bench text as a list of beats for the script (a beat list, or a payload with a beats array). */
function normalizeBenchBeats(text) {
  let value = JSON.parse(text);
  if (value && !Array.isArray(value) && Array.isArray(value.beats)) value = value.beats;
  return Array.isArray(value) ? value : [value];
}

/** Render the bake to an MP4 through the export routes: the actor is moved frame by frame, the stage draws each one. */
let exporting = false;
async function exportVideo({ size = elements.exportSize.value, filename = null } = {}) {
  if (exporting) throw new Error('An export is already running.');
  if (!production.track) throw new Error('Nothing is baked yet: bake the script first.');
  const [width, height] = size.split('x').map(Number);
  exporting = true;
  const resume = { time: actor.playback?.time ?? 0, showing: Boolean(actor.playback) };
  elements.exportButton.disabled = true; elements.exportLink.hidden = true; elements.exportProgress.hidden = false; elements.exportProgress.value = 0;
  try {
    if (!actor.playback) production.show();
    actor.pause();
    audioSync.setEnabled(false);
    const decodeContext = new OfflineAudioContext(1, 1, 44100);
    const result = await exportMp4({
      track: production.track, audio: production.audio, mixer: audioPlayback.mixer, client: new ExportClient(), width, height,
      filename: filename || `${(production.name || 'studio').replace(/[^\p{L}\p{N}._-]+/gu, '_')}.mp4`,
      renderFrame: async (time) => { actor.seek(time); return captureFrame(view, { width, height }); },
      decodeAudio: async (url) => {
        const response = await fetch(url);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const buffer = await decodeContext.decodeAudioData(await response.arrayBuffer());
        return { sampleRate: buffer.sampleRate, channels: Array.from({ length: Math.min(2, buffer.numberOfChannels) }, (_, c) => buffer.getChannelData(c)) };
      },
      onProgress: ({ phase, done, total }) => {
        elements.exportProgress.value = phase === 'frames' ? (done / total) * 0.9 : phase === 'audio' ? 0.92 : done ? 1 : 0.95;
        elements.exportNote.textContent = phase === 'frames' ? `Frame ${done} of ${total}` : phase === 'audio' ? 'Mixing the audio…' : done ? 'Done.' : 'Encoding…';
      },
    });
    elements.exportLink.href = result.url; elements.exportLink.hidden = false; elements.exportLink.textContent = `Download ${result.filename} (${(result.size / 1048576).toFixed(1)} MB)`;
    elements.exportNote.textContent = `${result.frames} frames at ${production.track.fps} fps${result.audioMissing.length ? `; ${result.audioMissing.length} sound file(s) could not be loaded and are missing from the mix` : ''}.`;
    setStatus(`Exported ${result.filename}`);
    return result;
  } catch (error) {
    elements.exportNote.textContent = error.message;
    setStatus(error.message, true);
    throw error;
  } finally {
    exporting = false;
    audioSync.setEnabled(elements.audioOn?.checked ?? true);
    elements.exportButton.disabled = false; elements.exportProgress.hidden = true;
    actor.seek(resume.time);
    if (!resume.showing) production.hide();
  }
}

function showScene(id) {
  const scene = demoScene(id) || DEMO_SCENES[0];
  elements.scene.value = scene.id;
  elements.beatsJson.value = JSON.stringify(scene.reply.beats, null, 1);
}

function fillSelect(select, items) {
  for (const { value, label } of items) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    select.appendChild(option);
  }
}

function bindInterface() {
  fillSelect(elements.scene, DEMO_SCENES.map((scene) => ({ value: scene.id, label: scene.title })));
  fillSelect(elements.character, CHARACTERS.map((character) => ({ value: character.id, label: character.label })));
  fillSelect(elements.voice, (config.voices || [config.voice || 'af_bella']).map((name) => ({ value: name, label: name })));
  elements.voice.value = localStorageGet('studiov4-voice') || config.voice || elements.voice.value;
  showScene(DEMO_SCENES[0].id);

  elements.exportButton.addEventListener('click', () => exportVideo().catch(() => {}));
  elements.projectSave.addEventListener('click', () => saveProject().catch((error) => setStatus(error.message, true)));
  elements.projectOpen.addEventListener('click', () => openProject().catch((error) => setStatus(error.message, true)));
  elements.ask.addEventListener('click', () => askModel());
  elements.write.addEventListener('click', () => writeScript());
  $('#sft-export').addEventListener('click', () => exportTrainingData());
  elements.speak.addEventListener('click', () => speakText());
  elements.stop.addEventListener('click', () => stopAll());
  elements.perform.addEventListener('click', () => performPayload());
  elements.playScene.addEventListener('click', () => startDemo([elements.scene.value]));
  elements.demo.addEventListener('click', () => startDemo());
  elements.scene.addEventListener('change', () => showScene(elements.scene.value));
  elements.provider.addEventListener('change', applyProvider);
  elements.character.addEventListener('change', () => switchCharacter(elements.character.value));
  elements.voice.addEventListener('change', () => localStorageSet('studiov4-voice', elements.voice.value));
  elements.showReasoning.addEventListener('change', () => showReasoning(''));
  elements.motion.addEventListener('input', () => {
    elements.motionValue.textContent = `${Math.round(Number(elements.motion.value) * 100)}%`;
    actor?.setMotionAmount(elements.motion.value);
  });
  elements.glasses.addEventListener('change', () => actor?.setGlasses(elements.glasses.checked));
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') stopAll();
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); if (event.shiftKey) writeScript(); else askModel(); }
  });
}

function buildPipeline() {
  const clock = () => performance.now() / 1000;
  performer = new BeatPerformer({
    puppet: actor.puppet,
    face: { setExpression, blink: () => actor.blink() },
    onWarning: addWarning,
  });
  performer.stage = actor.stageBody;
  actor.onCharacterChange((character) => {
    performer.setPuppet(actor.puppet);
    performer.stage = actor.stageBody;
    applyCharacterUi(character);
  });
  director = new PerformanceDirector({
    tts,
    fallback: offlineSpeech,
    player: playerAdapter,
    performer,
    clock,
    chunking: config.speech?.chunking,
    ttsConcurrency: config.speech?.ttsConcurrency || 1,
    onEvent: onDirectorEvent,
  });
  liveEngine = new ConversationEngine({
    config: { ...(config.llm || {}), baseUrl: '/api/llm/none/v1', toolMode: 'inline' },
    transport: liveTransport,
    director,
    getSet: () => (production && (production.set.props.length || production.set.marks.length) ? describeSet(production.set) : null),
    chunking: config.speech?.chunking,
    onEvent: onEngineEvent,
  });
  demoEngine = new ConversationEngine({
    config: { ...(config.llm || {}), promptProtocol: false, historyTurns: 0, startsInThink: false },
    transport: demoTransport,
    director,
    chunking: config.speech?.chunking,
    onEvent: onEngineEvent,
  });
}

// ---- frame loop ----------------------------------------------------------------------------------------

let lastFrame = 0;
let fps = 0; let fpsFrames = 0; let fpsSince = 0;

/** Props that move: from the bake being shown, else from what the live body carries and has put down. */
function followProps() {
  if (!propLayer || !actor?.puppet) return;
  let states = null;
  if (actor.playback) states = actor.playback.track.propsAt(actor.playback.time);
  else if (actor.stageBody && (actor.stageBody.held || actor.stageBody.drops.length)) {
    states = new Map();
    for (const drop of actor.stageBody.drops) states.set(drop.prop, { position: drop.position, yaw: drop.yaw });
    if (actor.stageBody.held) states.set(actor.stageBody.held.prop, { hand: actor.stageBody.held.side });
  }
  if (!states && !propLayer.following) return;
  propLayer.following = Boolean(states?.size);
  const { rig } = actor.puppet;
  propLayer.follow(states, { l: rig.bones[rig.index.hand_l], r: rig.bones[rig.index.hand_r] });
}

function frame(timestamp) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.06, lastFrame ? (timestamp - lastFrame) / 1000 : 1 / 60);
  lastFrame = timestamp;
  fpsFrames += 1;
  if (!fpsSince) { fpsSince = timestamp; fpsFrames = 0; } else if (timestamp - fpsSince >= 1000) { fps = (fpsFrames * 1000) / (timestamp - fpsSince); fpsSince = timestamp; fpsFrames = 0; }
  const clock = timestamp / 1000;
  player.update();
  performer?.update(clock);
  actor?.update(dt, clock);
  if (actor && view) view.setRoot(actor.root);
  followProps();
  view?.render();
}

async function boot() {
  try {
    config = await (await fetch('./config.json')).json();
    bindInterface();
    view = new StageView(elements.viewport);
    actor = new Actor(view, { character: localStorageGet('studiov4-character') || config.character, motionAmount: config.motionAmount });
    elements.motion.value = String(config.motionAmount ?? 0.8);
    elements.motionValue.textContent = `${Math.round(Number(elements.motion.value) * 100)}%`;
    elements.loading.textContent = 'Waking Cornelius…';
    requestAnimationFrame(frame);
    await actor.init();
    applyCharacterUi(actor.character);
    buildPipeline();
    production = new Production({
      actor, tts, offlineMode: () => !elements.useTts.checked, voice, speed: speechRate,
      chunking: config.speech?.chunking, fallback: offlineSpeech, baseUrl: new URL('../', import.meta.url).href,
      stageState: () => ({ character: actor.character?.id, voice: voice(), speed: speechRate(), motionAmount: Number(elements.motion.value) }),
      applyStage: applyProjectStage,
    });
    elements.timeline.hidden = false;
    refreshProjects();
    audioPlayback = new AudioPlayback({ createDecoder: () => new OfflineAudioContext(1, 1, 44100) });
    const audioClips = () => clipsOf(production.track, production.audio);
    audioSync = new AudioSync({ actor, playback: audioPlayback, getClips: audioClips });
    timeline = new Timeline({ root: elements.timeline, production, actor, getClips: audioClips, onSelect: (id) => scriptEditor?.select(id, { fromTimeline: true }) });
    audioPanel = new AudioPanel({ elements: { on: $('#audio-on'), mixer: $('#mixer'), stock: $('#stock'), clips: $('#audio-clips'), note: $('#audio-note') }, production, playback: audioPlayback, sync: audioSync, actor });
    actor.findTarget = (id) => production.findTarget(id);
    actor.onPlayback(() => { view.setRoot(actor.root); followProps(); });         // a seek moves him at once, even before the next frame (an export seeks frame by frame)
    new SetPanel({ lights: $('#set-lights'), cameras: $('#set-cameras'), add: $('#set-add-camera'), reset: $('#set-reset-lights'), note: $('#set-note'), backdrop: { url: $('#backdrop-url'), set: $('#backdrop-set'), clear: $('#backdrop-clear') }, v3File: $('#v3-file'), production, view, actor });
    propLayer = new PropLayer(view, { onMove: (id, [x, z]) => production.updateProp(id, { position: [x, 0, z] }), onPick: (id) => propPanel.select(id), onMovePoint: (pathId, index, [x, z]) => { const path = production.set.paths.find((item) => item.id === pathId); if (path) { const points = path.points.map((p) => [...p]); points[index] = [x, z]; production.updatePath(pathId, { points }); } } });
    const propPanel = new PropPanel({ type: $('#prop-type'), add: $('#prop-add'), addMark: $('#mark-add'), addPath: $('#path-add'), sockets: $('#prop-sockets'), list: $('#prop-list'), note: $('#prop-note'), production, layer: propLayer });
    followSet({ production, view, actor, enabled: () => $('#set-follow').checked });
    scriptEditor = new ScriptEditor({
      root: $('#script-editor'), production,
      onRebake: () => timeline.bake(),
      onSelect: (id) => { timeline.select(id); const span = production.track?.beats.find((beat) => beat.id === id); if (span && actor.playback) actor.seek(span.start); },
      importBench: () => { try { return normalizeBenchBeats(elements.beatsJson.value); } catch (error) { setStatus(`Test bench JSON: ${error.message}`, true); return null; } },
    });
    scriptWriter = new ScriptWriter({
      config: { ...(config.llm || {}), baseUrl: '/api/llm/none/v1', toolMode: 'inline' },
      transport: liveTransport, script: production.script,
      getSet: () => (production.set.props.length || production.set.marks.length ? describeSet(production.set) : null),
    });
    await loadProviders();
    elements.loading.classList.add('hidden');
    elements.dot.classList.add('ready');
    setMode('READY');
    setStatus('Ready • the test bench and demos need no server');
    const debugMenu = mountDebug();
    window.studio = {
      actor, view, director, performer, production, timeline, propLayer, propPanel, scriptEditor, exportVideo, audioPlayback, audioSync, audioPanel,
      perform: performPayload, startDemo, ask: askModel, write: writeScript, speak: speakText, stop: stopAll,
      setCharacter: switchCharacter, providers: () => providers,
      events: eventLog,
      actions: debugMenu,
      getDebugState: debugState,
    };
    window.studio.urlActions = debugMenu.runFromUrl();
  } catch (error) {
    console.error(error);
    elements.loading.textContent = `Could not start the studio: ${error.message}`;
    elements.dot.classList.add('error');
    setMode('ERROR');
    setStatus(error.message, true);
  }
}

boot();
