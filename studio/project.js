// Project format v4. What a project keeps is what cannot be rebuilt:
//
//   { format: 'studiov4_project', version: 4, name, savedAt,
//     script: [beats with ids],
//     speech: { version, entries }      the speech cache: clip refs (audio url, duration, mouth cues, words)
//     audio:  [{ id, lane, url, start, duration, gain, name }]   the music and sound-effect lane
//     stage:  { character, voice, speed, motionAmount, fps, seed },
//     set:    { lights, cameras, cuts }          the set (studio/set.js); older files without it get the defaults }
//
// Bakes are never saved: they are rebuilt on load, and the same script,
// speech, seed and frame rate bake the same frames. Projects go through v3's
// existing /api/projects routes (or the dev server's twin) under the suffix
// `.studio4.json`, with none of v3's marker words near the top of the file, so
// v3 lists them as "not a project" and never opens them.
import { normalizeSet, cloneSet } from './set.js';
import { SpeechCache } from './speech-resolver.js';

export const PROJECT_FORMAT = 'studiov4_project';
export const PROJECT_VERSION = 4;
export const PROJECT_SUFFIX = '.studio4.json';

export function projectFilename(name) {
  const base = String(name || '').normalize('NFKD').replace(/[^\p{L}\p{N} ._-]/gu, '').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').replace(/\.studio4\.json$|\.json$/i, '');
  return `${base || 'untitled'}${PROJECT_SUFFIX}`;
}

export function serializeProject({ name, script, speech, audio = [], stage, set = null, now = new Date() }) {
  return {
    format: PROJECT_FORMAT,
    version: PROJECT_VERSION,
    name: name || 'Untitled',
    savedAt: now.toISOString(),
    stage: { ...stage },
    script: script.list(),
    speech: speech.toJSON(),
    audio: audio.map((clip) => ({ ...clip })),
    ...(set ? { set: cloneSet(set) } : {}),
  };
}

/** @returns { ok: true, project: { name, script, speech: SpeechCache, stage } } | { ok: false, error } */
export function parseProject(json) {
  if (!json || typeof json !== 'object') return { ok: false, error: 'Not a project file.' };
  if (json.format !== PROJECT_FORMAT) return { ok: false, error: 'This is not a Studio v4 project (a v3 project cannot be opened here).' };
  if (json.version !== PROJECT_VERSION) return { ok: false, error: `Project version ${json.version} is not supported (this studio reads version ${PROJECT_VERSION}).` };
  if (!Array.isArray(json.script)) return { ok: false, error: 'The project has no script.' };
  const script = json.script.filter((beat) => beat && typeof beat === 'object' && !Array.isArray(beat));
  return { ok: true, project: { name: String(json.name || 'Untitled'), script, speech: SpeechCache.fromJSON(json.speech), audio: (Array.isArray(json.audio) ? json.audio : []).filter((clip) => clip && typeof clip.url === 'string' && ['sfx', 'music'].includes(clip.lane)), stage: json.stage && typeof json.stage === 'object' ? json.stage : {}, set: normalizeSet(json.set) } };
}

/** The project routes of the studio server. `fetchImpl` is injectable for tests. */
export class ProjectStore {
  constructor({ fetchImpl = (...args) => globalThis.fetch(...args), base = '/api/projects' } = {}) {
    this.fetch = fetchImpl;
    this.base = base;
  }

  async #json(response, what) {
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw new Error(`${what}: ${typeof body.detail === 'string' ? body.detail : `HTTP ${response.status}`}`);
    }
    return response.json();
  }

  /** v4 projects only, newest first. */
  async list() {
    const { projects } = await this.#json(await this.fetch(this.base), 'Listing projects');
    return projects.filter((project) => project.filename.endsWith(PROJECT_SUFFIX));
  }

  async load(filename) {
    return this.#json(await this.fetch(`${this.base}/${encodeURIComponent(filename)}`), `Loading ${filename}`);
  }

  async save(filename, project) {
    return this.#json(await this.fetch(`${this.base}/${encodeURIComponent(filename)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(project) }), `Saving ${filename}`);
  }

  async remove(filename) {
    return this.#json(await this.fetch(`${this.base}/${encodeURIComponent(filename)}`, { method: 'DELETE' }), `Deleting ${filename}`);
  }
}
