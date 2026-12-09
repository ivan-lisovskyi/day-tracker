import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const swSource = readFileSync(join(ROOT, 'sw.js'), 'utf8');

/** Paths in `const ASSETS = [...]`, ignoring commented-out lines (they are not cached). */
function readAssets(source) {
  const list = source.match(/const ASSETS = \[([\s\S]*?)\];/)[1]
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
  return [...list.matchAll(/'([^']+)'/g)].map((m) => m[1]);
}

/** True when `path` exists under ROOT with exactly this letter case (the Mac disk ignores case, GitHub Pages does not). */
function existsWithExactCase(path) {
  let dir = ROOT;
  for (const part of path.split('/')) {
    if (!readdirSync(dir).includes(part)) return false;
    dir = join(dir, part);
  }
  return true;
}

/**
 * What would make `cache.addAll(ASSETS)` fail on install — and then the app never updates:
 * a duplicate request, a missing file, a folder, or a name whose letter case differs on disk.
 */
function assetProblems(assets) {
  const problems = [];
  const seen = new Set();
  for (const asset of assets) {
    if (seen.has(asset)) problems.push(`listed twice: ${asset}`);
    seen.add(asset);
    if (asset === './') continue;
    const path = asset.replace(/^\.\//, '');
    if (!existsWithExactCase(path)) problems.push(`no such file (check the letter case): ${asset}`);
    else if (!statSync(join(ROOT, path)).isFile()) problems.push(`not a file: ${asset}`);
  }
  return problems;
}

const assets = readAssets(swSource);
const swVersion = swSource.match(/const VERSION = '([^']+)';/)[1];

function filesIn(dir) {
  return readdirSync(join(ROOT, dir)).flatMap((name) => {
    const path = join(ROOT, dir, name);
    return statSync(path).isDirectory() ? filesIn(relative(ROOT, path)) : [relative(ROOT, path)];
  });
}

test('every file cached by the service worker exists, once, as a file, with that exact name', () => {
  assert.deepEqual(assetProblems(assets), []);
});

test('the ASSETS checks catch a commented-out, repeated, folder or wrongly cased entry', () => {
  const source = `const ASSETS = [
    './index.html',
    // './js/app.js',
    './index.html',
    './js',
    './js/App.js',
  ];`;
  const parsed = readAssets(source);
  assert.ok(!parsed.includes('./js/app.js'), 'a commented-out line is not cached');
  assert.deepEqual(assetProblems(parsed), [
    'listed twice: ./index.html',
    'not a file: ./js',
    'no such file (check the letter case): ./js/App.js',
  ]);
});

test('every app file is cached by the service worker (otherwise it breaks offline)', () => {
  const appFiles = ['index.html', 'manifest.webmanifest', ...filesIn('css'), ...filesIn('js'), ...filesIn('icons')]
    .filter((file) => !file.endsWith('.DS_Store'));
  for (const file of appFiles) {
    assert.ok(assets.includes(`./${file}`), `add './${file}' to ASSETS in sw.js`);
  }
});

test('service worker version matches package.json', () => {
  const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  assert.equal(swVersion, version, 'bump VERSION in sw.js together with package.json');
});
