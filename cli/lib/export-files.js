'use strict';
/**
 * Reading LinkedIn's data export without dependencies: one file out of the
 * export .zip (stored or deflated entries; Node's zlib) and CSV with quoted
 * fields, skipping the "Notes:" preamble LinkedIn puts above some headers.
 */
const fs = require('fs');
const zlib = require('zlib');

/**
 * The bytes of the entry whose name ends with `name` (case-insensitive), or null.
 * @param {string} zipPath
 * @param {string} name - e.g. 'Connections.csv'
 * @returns {Buffer|null}
 */
function readZipEntry(zipPath, name) {
  const buf = fs.readFileSync(zipPath);
  // End of central directory: signature 0x06054b50, within the last 64 KB + 22 bytes.
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error(`${zipPath} is not a zip file`);
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const want = name.toLowerCase();
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('Damaged zip: bad central directory');
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const entryName = buf.toString('utf8', p + 46, p + 46 + nameLen);
    if (entryName.toLowerCase() === want || entryName.toLowerCase().endsWith(`/${want}`)) {
      if (buf.readUInt32LE(localOffset) !== 0x04034b50) throw new Error('Damaged zip: bad local header');
      const start = localOffset + 30 + buf.readUInt16LE(localOffset + 26) + buf.readUInt16LE(localOffset + 28);
      const data = buf.subarray(start, start + compSize);
      if (method === 0) return Buffer.from(data);
      if (method === 8) return zlib.inflateRawSync(data);
      throw new Error(`Unsupported zip compression (${method}) for ${entryName}`);
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

/**
 * Parse CSV text into rows of strings (RFC 4180: quotes, "" escapes,
 * newlines inside quotes).
 * @param {string} textIn
 * @returns {string[][]}
 */
function parseCsv(textIn) {
  const t = textIn.charCodeAt(0) === 0xfeff ? textIn.slice(1) : textIn;
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (quoted) {
      if (c === '"') {
        if (t[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += c;
    } else if (c === '"' && field === '') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && t[i + 1] === '\n') i++;
      row.push(field); field = '';
      rows.push(row); row = [];
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

/**
 * CSV records as objects, starting at the first row whose first cell is
 * `firstHeader` (LinkedIn's preamble lines come before it).
 * @param {string} textIn
 * @param {string} firstHeader - e.g. 'First Name'
 * @returns {Object[]}
 */
function csvRecords(textIn, firstHeader) {
  const rows = parseCsv(textIn);
  const h = rows.findIndex(r => (r[0] || '').trim() === firstHeader);
  if (h < 0) throw new Error(`No "${firstHeader}" header found`);
  const header = rows[h].map(s => s.trim());
  return rows.slice(h + 1)
    .filter(r => r.some(cell => cell.trim() !== ''))
    .map(r => Object.fromEntries(header.map((k, i) => [k, r[i] ?? ''])));
}

/** The text of `name` from a LinkedIn export: a .zip, or the .csv itself. */
function readExportFile(file, name) {
  if (/\.zip$/i.test(file)) {
    const bytes = readZipEntry(file, name);
    if (!bytes) throw new Error(`${name} is not in ${file}. The "Basic" export only has it once LinkedIn finishes the full archive.`);
    return bytes.toString('utf8');
  }
  return fs.readFileSync(file, 'utf8');
}

module.exports = { readZipEntry, parseCsv, csvRecords, readExportFile };
