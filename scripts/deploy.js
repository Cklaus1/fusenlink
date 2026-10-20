/**
 * Copy the built extension to the folder Chrome loads it from (SU-01).
 *
 * Only what Chrome needs is copied: manifest.json, the two pages, dist/ and
 * icons/. The copy goes to `<target>.new` first, so a failed copy leaves the
 * loaded extension untouched; then the folders are swapped. The unpacked
 * extension's id comes from its path, which the swap keeps. When the
 * rename is refused (Windows: Chrome has the folder open), the files are
 * copied over the target in place instead.
 *
 * Usage: node scripts/deploy.js <target-dir>
 */

const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..');
const FILES = ['manifest.json', 'popup.html', 'options.html'];
const DIRS = ['dist', 'icons'];

/**
 * @param {Object} opts
 * @param {string} opts.target - folder Chrome loads the extension from
 * @param {string} [opts.repo] - source checkout (default: this repo)
 * @param {Function} [opts.copy] - fs.cpSync-compatible (tests inject failures)
 * @returns {{target: string, hash: string|null, mode: 'swap'|'in-place'|'none'}}
 */
function deploy({ target, repo = REPO, copy = fs.cpSync }) {
  if (!target) throw new Error('No deploy folder: set FUSENLINK_DEPLOY_DIR or deployDir in ~/.fusenlink/config.json');
  target = path.resolve(target);
  const info = readBuildInfo(repo);
  if (target === path.resolve(repo)) return { target, hash: info, mode: 'none' };

  const staging = `${target}.new`;
  fs.rmSync(staging, { recursive: true, force: true });
  fs.mkdirSync(staging, { recursive: true });
  try {
    for (const f of FILES) copy(path.join(repo, f), path.join(staging, f));
    for (const d of DIRS) copy(path.join(repo, d), path.join(staging, d), { recursive: true });
  } catch (err) {
    fs.rmSync(staging, { recursive: true, force: true });
    throw new Error(`deploy: copy failed, ${target} left unchanged (${err.message})`);
  }

  let mode = 'swap';
  const old = `${target}.old`;
  try {
    fs.rmSync(old, { recursive: true, force: true });
    if (fs.existsSync(target)) fs.renameSync(target, old);
    fs.renameSync(staging, target);
    fs.rmSync(old, { recursive: true, force: true });
  } catch {
    // Put the original back if it was moved, then overwrite in place.
    if (!fs.existsSync(target) && fs.existsSync(old)) fs.renameSync(old, target);
    mode = 'in-place';
    fs.mkdirSync(target, { recursive: true });
    for (const f of FILES) fs.copyFileSync(path.join(staging, f), path.join(target, f));
    for (const d of DIRS) {
      fs.rmSync(path.join(target, d), { recursive: true, force: true });
      fs.cpSync(path.join(staging, d), path.join(target, d), { recursive: true });
    }
    fs.rmSync(staging, { recursive: true, force: true });
  }
  return { target, hash: info, mode };
}

function readBuildInfo(dir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'dist', 'build-info.json'), 'utf8')).hash || null;
  } catch {
    return null;
  }
}

module.exports = { deploy, readBuildInfo, FILES, DIRS };

if (require.main === module) {
  const r = deploy({ target: process.argv[2] || process.env.FUSENLINK_DEPLOY_DIR });
  console.log(`Deployed build ${r.hash || '?'} to ${r.target} (${r.mode})`);
}
