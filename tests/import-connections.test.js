/**
 * Importing connections from LinkedIn's data export (Nov 27): the CLI reads
 * Connections.csv straight out of the export zip; the background keeps only
 * rows with a profile link, in their own `connections` collection (never the
 * `contacts` lead list), capped at 100,000.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import { cleanConnections, importConnections, normalizeProfileUrl, normalizeDate } from '../src/background/connections.js';
import { handleMessage } from '../src/background/message-router.js';
import { storageSnapshot } from './helpers/storage-fake.js';

const { readZipEntry, parseCsv, csvRecords, readExportFile } = require('../cli/lib/export-files.js');

const CSV = `Notes:
"When exporting your connection data, you may notice that some of the email addresses are missing."

First Name,Last Name,URL,Email Address,Company,Position,Connected On
Ann,Lee,https://www.linkedin.com/in/annlee,ann@example.com,"Acme, Inc.","CEO ""Chief""",25 Nov 2026
,,,,,,12 Apr 2004
Bo,Chen,http://linkedin.com/in/bochen?trk=x,,Beta,Engineer,03 Jan 2020
`;

/** A minimal zip with one deflated entry, as LinkedIn ships it. */
function makeZip(name, content) {
  const data = zlib.deflateRawSync(Buffer.from(content));
  const nameBuf = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8);
  local.writeUInt32LE(data.length, 18); local.writeUInt32LE(content.length, 22); local.writeUInt16LE(nameBuf.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10);
  central.writeUInt32LE(data.length, 20); central.writeUInt32LE(content.length, 24); central.writeUInt16LE(nameBuf.length, 28);
  central.writeUInt32LE(0, 42);
  const cdOffset = local.length + nameBuf.length + data.length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(central.length + nameBuf.length, 12); eocd.writeUInt32LE(cdOffset, 16);
  return Buffer.concat([local, nameBuf, data, central, nameBuf, eocd]);
}

describe('reading the export (CLI)', () => {
  test('a file comes out of the zip intact; a missing one says so', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flx-'));
    const zip = path.join(dir, 'Basic_LinkedInDataExport.zip');
    fs.writeFileSync(zip, makeZip('Connections.csv', CSV));
    expect(readZipEntry(zip, 'Connections.csv').toString()).toBe(CSV);
    expect(readZipEntry(zip, 'messages.csv')).toBeNull();
    expect(() => readExportFile(zip, 'messages.csv')).toThrow(/not in/);
    fs.rmSync(dir, { recursive: true });
  });

  test('CSV: quoted commas, "" escapes, newlines in quotes', () => {
    expect(parseCsv('a,"b, c","say ""hi""","x\ny"\n')).toEqual([['a', 'b, c', 'say "hi"', 'x\ny']]);
  });

  test('the Notes preamble is skipped; records keyed by header', () => {
    const recs = csvRecords(CSV, 'First Name');
    expect(recs).toHaveLength(3);
    expect(recs[0]).toMatchObject({ 'First Name': 'Ann', Company: 'Acme, Inc.', Position: 'CEO "Chief"', 'Connected On': '25 Nov 2026' });
  });
});

describe('importing (background)', () => {
  const rows = csvRecords(CSV, 'First Name').map(r => ({ firstName: r['First Name'], lastName: r['Last Name'], profileUrl: r.URL, email: r['Email Address'], company: r.Company, position: r.Position, connectedOn: r['Connected On'] }));

  test('rows without a profile link are dropped; links and dates normalized', () => {
    const { rows: out, dropped } = cleanConnections(rows);
    expect(dropped).toBe(1);
    expect(out.map(r => r.profileUrl)).toEqual(['https://www.linkedin.com/in/annlee/', 'https://www.linkedin.com/in/bochen/']);
    expect(out[0]).toMatchObject({ name: 'Ann Lee', email: 'ann@example.com', connectedOn: '2026-11-25', source: 'export' });
    expect(normalizeProfileUrl('https://evil.example/in/x')).toBeNull();
    expect(normalizeDate('nonsense')).toBe('');
  });

  test('stored in "connections", never in the "contacts" lead list; re-import updates, not duplicates', async () => {
    const send = m => new Promise(res => handleMessage(m, null, res));
    expect(await send({ action: 'importConnections', rows })).toEqual({ success: true, stored: 2, dropped: 1 });
    await send({ action: 'importConnections', rows });
    const snap = storageSnapshot();
    expect(Object.keys(snap['data.connections'].items)).toHaveLength(2);
    expect(snap['data.contacts']).toBeUndefined();
  });

  test('a content script cannot import', async () => {
    const r = await new Promise(res => handleMessage({ action: 'importConnections', rows }, { tab: { id: 1 }, url: 'https://www.linkedin.com/feed/' }, res));
    expect(r.error).toBeTruthy();
  });

  test('batches are bounded', async () => {
    expect(await importConnections(new Array(2001).fill({}))).toMatchObject({ success: false });
  });

  test('the collection holds more than the usual 10,000 items', async () => {
    const many = Array.from({ length: 12000 }, (_, i) => ({ profileUrl: `https://www.linkedin.com/in/p${i}`, firstName: 'P', lastName: String(i) }));
    for (let i = 0; i < many.length; i += 2000) await importConnections(many.slice(i, i + 2000));
    expect(Object.keys(storageSnapshot()['data.connections'].items)).toHaveLength(12000);
  });
});
