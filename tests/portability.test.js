// Static checks for what is easy to break without noticing: the frame loop
// must never block, core/ must stay free of platform code, the page must load
// only files that exist, and the server code must not drift from its twin.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { ROOT } from './helpers/rig.js';
import { VENDORED_FILES } from '../scripts/vendor-three.js';

async function sources(dir) {
  const out = [];
  for (const entry of await readdir(path.join(ROOT, dir), { withFileTypes: true })) {
    const relative = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await sources(relative));
    else if (/\.(js|cjs|mjs)$/.test(entry.name)) out.push({ file: relative, text: await readFile(path.join(ROOT, relative), 'utf8') });
  }
  return out;
}
const stripComments = (text) => text.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');

const runtime = [...await sources('renderer'), ...await sources('core'), ...await sources('studio')];

test('no blocking calls anywhere in the page (studio, renderer, core)', () => {
  const blocking = /\b(execSync|spawnSync|execFileSync|readFileSync|writeFileSync|Atomics\.wait|XMLHttpRequest)\b|\balert\s*\(|\.open\([^)]*,\s*false\s*\)/;
  for (const { file, text } of runtime) assert.ok(!blocking.test(stripComments(text)), `${file} contains a blocking call`);
});

test('the per-frame path does no I/O and awaits nothing', () => {
  const frameFiles = ['renderer/motion.js', 'renderer/puppet/puppet.js', 'renderer/puppet/arm.js', 'renderer/puppet/ik.js', 'renderer/puppet/collision.js',
    'renderer/puppet/timeline.js', 'renderer/puppet/joints.js', 'renderer/puppet/rig.js', 'renderer/face.js', 'studio/stage-view.js', 'core/desktop-gait.js', 'core/desktop-geometry.js'];
  for (const name of frameFiles) {
    const code = stripComments(runtime.find((entry) => entry.file === path.normalize(name)).text);
    assert.ok(!/\b(await|fetch|setTimeout|setInterval|Promise|localStorage|console\.log)\b/.test(code), `${name} must stay synchronous and I/O free`);
  }
  const actor = runtime.find((entry) => entry.file === path.normalize('studio/actor.js')).text;
  const update = actor.slice(actor.indexOf('  update(dt, clock) {'), actor.indexOf('  setViseme('));
  assert.ok(update.length > 100 && !/\bawait\b|fetch\(|\.then\(|setCharacter|loadCharacter/.test(update), 'Actor.update() is synchronous and never loads');
  const app = runtime.find((entry) => entry.file === path.normalize('studio/app.js')).text;
  const frame = app.slice(app.indexOf('function frame(timestamp) {'), app.indexOf('async function boot()'));
  assert.ok(frame.length > 100 && !/\bawait\b|fetch\(|\.then\(/.test(frame), 'the frame loop is synchronous');
});

test('core/ is free of DOM, three.js and Node so it runs in the page, the dev server and the tests alike', async () => {
  for (const { file, text } of await sources('core')) {
    assert.ok(!/from\s+['"](three|electron|node:)|require\(/.test(text), `${file} imports a platform module`);
    assert.ok(!/\b(document|window|navigator|process|__dirname)\b\./.test(stripComments(text)), `${file} touches a platform global`);
  }
});

test('the page talks only to its own server, and holds no key', () => {
  for (const { file, text } of runtime.filter((entry) => entry.file.startsWith('studio'))) {
    const code = stripComments(text);
    assert.ok(!/https?:\/\//.test(code), `${file} names an outside URL`);
    assert.ok(!/api[_-]?key\s*[:=]\s*['"][^'"]+['"]/i.test(code), `${file} carries a key`);
  }
});

test('index.html: the CSP hash matches the inline import map; every referenced file exists; every id the app looks up is there', async () => {
  const html = await readFile(path.join(ROOT, 'index.html'), 'utf8');
  const inline = /<script type="importmap">([\s\S]*?)<\/script>/.exec(html)[1];
  const hash = createHash('sha256').update(inline).digest('base64');
  assert.ok(html.includes(`'sha256-${hash}'`), 'the CSP allows exactly the inline import map (node scripts/update-csp.js)');
  assert.match(html, /connect-src 'self'/, 'the page can only reach its own server');
  for (const [, file] of html.matchAll(/(?:src|href)="\.\/([^"]+)"/g)) await readFile(path.join(ROOT, file));
  const map = JSON.parse(inline);
  for (const target of Object.values(map.imports)) assert.ok(target.startsWith('./vendor/three/'), `${target} is vendored`);
  const app = await readFile(path.join(ROOT, 'studio', 'app.js'), 'utf8');
  for (const [, id] of app.matchAll(/\$\('#([\w-]+)'\)/g)) assert.ok(html.includes(`id="${id}"`), `#${id} exists`);
});

test('modules only import files that exist; bare imports are only three, and only what is vendored', async () => {
  const vendored = new Set(VENDORED_FILES.filter((file) => file.startsWith('examples/jsm/')).map((file) => file.replace('examples/jsm/', 'three/addons/')));
  for (const { file, text } of runtime) {
    for (const [, specifier] of text.matchAll(/(?:import|export)[^'"]*from\s+['"]([^'"]+)['"]/g)) {
      if (specifier.startsWith('.')) await readFile(path.resolve(ROOT, path.dirname(file), specifier));
      else assert.ok(specifier === 'three' || vendored.has(specifier), `${file} imports ${specifier}, which the page cannot load`);
    }
  }
  for (const file of VENDORED_FILES) await readFile(path.join(ROOT, 'vendor', 'three', file));
});

test('nothing assumes a POSIX host', async () => {
  for (const { file, text } of [...runtime, ...await sources('scripts')]) {
    const code = stripComments(text);
    assert.ok(!/['"`]\/(tmp|usr|home|bin|etc)\//.test(code), `${file} hard-codes a POSIX path`);
    assert.ok(!/shell:\s*true/.test(code), `${file} spawns through a shell`);
    assert.ok(!/process\.env\.HOME\b/.test(code), `${file} relies on $HOME`);
  }
  const pkg = JSON.parse(await readFile(path.join(ROOT, 'package.json'), 'utf8'));
  for (const [name, script] of Object.entries(pkg.scripts)) assert.ok(!/[*;&|]|\$\(|rm |cp /.test(script), `npm script "${name}" uses shell syntax that cmd.exe does not share`);
});

test('the Node and Python servers hide the same files and expose the same routes', async () => {
  const python = await readFile(path.join(ROOT, 'server', 'studiov4_routes.py'), 'utf8');
  const node = await readFile(path.join(ROOT, 'scripts', 'dev-server.js'), 'utf8');
  const proxy = await readFile(path.join(ROOT, 'scripts', 'lib', 'llm-proxy.js'), 'utf8');
  const pyHidden = /HIDDEN = re\.compile\(r"(.*)"\)/.exec(python)[1];
  const jsHidden = /const HIDDEN = \/(.*)\/;/.exec(node)[1].replace(/\\\//g, '/');
  assert.equal(jsHidden, pyHidden, 'same hidden-file rule');
  assert.match(python, /MOUNT = "\/studiov4"/); assert.match(node, /const MOUNT = '\/studiov4'/);
  for (const route of ['/api/llm/providers', '/v1/chat/completions']) { assert.ok(python.includes(route)); assert.ok(proxy.includes(route.replace(/\//g, '\\/')) || proxy.includes(route)); }
  assert.match(python, /MAX_BODY_BYTES = 512 \* 1024/); assert.match(proxy, /MAX_BODY_BYTES = 512 \* 1024/);
});

test('changing the character never blocks or enters the per-frame path', () => {
  const source = (name) => runtime.find((entry) => entry.file === path.normalize(name)).text;
  for (const name of ['renderer/characters/fbx-file.js', 'renderer/characters/conform.js', 'renderer/puppet/body-regions.js', 'renderer/puppet/body.js', 'core/characters.js', 'studio/normals.js']) {
    assert.ok(!/\b(await|fetch|setTimeout|setInterval|Promise|localStorage|console\.log)\b/.test(stripComments(source(name))), `${name} must stay synchronous and I/O free`);
  }
  const loader = stripComments(source('renderer/characters/character-loader.js'));
  assert.ok((loader.match(/await pause\(\)/g) || []).length >= 2, 'the loader yields to the render loop between its stages');
  assert.match(loader, /FileLoader\(\)\.setResponseType\('arraybuffer'\)\.loadAsync/, 'the file is read asynchronously');
  const actor = source('studio/actor.js');
  const setCharacter = actor.slice(actor.indexOf('  async setCharacter('), actor.indexOf('  onCharacterChange('));
  assert.match(setCharacter, /await loadCharacter\(/);
  assert.match(setCharacter, /await nextFrame\(\);/, 'the body is fitted in a task of its own');
  const exchange = setCharacter.slice(setCharacter.indexOf('// ---- the exchange'));
  assert.ok(exchange.length > 200 && !/\bawait\b/.test(exchange), 'the exchange itself is synchronous: no frame can see half of it');
  const app = source('studio/app.js');
  for (const starter of ['startDemo', 'speakText', 'askModel', 'performPayload']) {
    const body = app.slice(app.indexOf(`async function ${starter}(`));
    assert.match(body.slice(0, 200), /switching/, `${starter}() does not start while the character is being exchanged`);
  }
});
