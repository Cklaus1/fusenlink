/**
 * @jest-environment node
 */

/**
 * AR-36: every chrome.storage key is declared once, in STORAGE_KEYS. Raw
 * strings drifted apart before: the migration log was written under one
 * key and read under two others (AR-14).
 */
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', 'src');
const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e =>
  e.isDirectory() ? files(path.join(dir, e.name)) : e.name.endsWith('.js') ? [path.join(dir, e.name)] : []);

const RAW = [
  /storage\.(local|session)\.(get|set|remove)\(\s*\[?\s*['"`]/,      // get('key') / get(['key'])
  /storage\.(local|session)\.set\(\s*\{\s*['"`]/,                    // set({ 'key': … })
  /storage\.(local|session)\.set\(\s*\{\s*[a-z][\w]*\s*:/,           // set({ key: … })
  /^\s*(export\s+)?const\s+(?!\w*REGISTRY)\w*KEY\w*\s*=\s*['"`]/    // const X_KEY = 'key' (registry names aren't storage keys)
];

test('no storage key is written as a raw string outside STORAGE_KEYS', () => {
  const offenders = [];
  for (const file of files(SRC)) {
    if (file.endsWith(path.join('shared', 'constants.js'))) continue;
    fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      if (RAW.some(re => re.test(line))) offenders.push(`${path.relative(SRC, file)}:${i + 1}: ${line.trim()}`);
    });
  }
  expect(offenders).toEqual([]);
});
