/**
 * @jest-environment node
 */

/**
 * SU-01: the deploy step copies only what Chrome loads, swaps it in, and
 * leaves the loaded copy alone when the copy fails.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { deploy } = require('../scripts/deploy.js');

let root;
let repo;
let target;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-'));
  repo = path.join(root, 'repo');
  target = path.join(root, 'Downloads', 'fusenlink');
  const write = (p, c) => { fs.mkdirSync(path.dirname(path.join(repo, p)), { recursive: true }); fs.writeFileSync(path.join(repo, p), c); };
  write('manifest.json', '{"version":"2"}');
  write('popup.html', 'p');
  write('options.html', 'o');
  write('dist/background.bundle.js', 'new-bg');
  write('dist/build-info.json', '{"hash":"newhash00000"}');
  write('icons/icon16.png', 'i');
  write('src/secret-notes.md', 'not for the deploy folder');
  fs.mkdirSync(path.join(target, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(target, 'dist', 'background.bundle.js'), 'old-bg');
  fs.writeFileSync(path.join(target, 'stale.txt'), 'old');
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const list = (dir) => fs.readdirSync(dir, { recursive: true }).map(String).sort();

test('copies exactly the extension files and swaps them in', () => {
  const r = deploy({ target, repo });
  expect(r).toMatchObject({ hash: 'newhash00000', mode: 'swap' });
  expect(list(target)).toEqual(['dist', 'dist/background.bundle.js', 'dist/build-info.json', 'icons', 'icons/icon16.png', 'manifest.json', 'options.html', 'popup.html']);
  expect(fs.readFileSync(path.join(target, 'dist', 'background.bundle.js'), 'utf8')).toBe('new-bg');
  expect(fs.existsSync(`${target}.new`)).toBe(false);
  expect(fs.existsSync(`${target}.old`)).toBe(false);
});

test('a failed copy leaves the loaded extension untouched', () => {
  let n = 0;
  const copy = (...a) => { if (++n === 4) throw new Error('disk full'); return fs.cpSync(...a); };
  expect(() => deploy({ target, repo, copy })).toThrow(/copy failed.*left unchanged.*disk full/);
  expect(fs.readFileSync(path.join(target, 'dist', 'background.bundle.js'), 'utf8')).toBe('old-bg');
  expect(fs.existsSync(path.join(target, 'stale.txt'))).toBe(true);
  expect(fs.existsSync(`${target}.new`)).toBe(false);
});

test('deploying to the repo itself copies nothing', () => {
  expect(deploy({ target: repo, repo }).mode).toBe('none');
});

test('no target is a clear error', () => {
  expect(() => deploy({ target: '', repo })).toThrow(/FUSENLINK_DEPLOY_DIR/);
});
