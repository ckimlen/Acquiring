/** Loads src/*.js into a sandbox with in-memory stand-ins for the Google and Microsoft services. */
const fs = require('fs'), path = require('path'), vm = require('vm'), zlib = require('zlib'), crypto = require('crypto');
const SRC = path.join(__dirname, '..', 'src');

const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = b => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function zip(files) {
  const parts = [], dir = []; let off = 0;
  for (const f of files) {
    const n = Buffer.from(f.name), d = zlib.deflateRawSync(f.data), h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(8, 8); h.writeUInt32LE(crc32(f.data), 14); h.writeUInt32LE(d.length, 18); h.writeUInt32LE(f.data.length, 22); h.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(8, 10); c.writeUInt32LE(crc32(f.data), 16); c.writeUInt32LE(d.length, 20); c.writeUInt32LE(f.data.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(off, 42);
    parts.push(h, n, d); dir.push(c, n); off += 30 + n.length + d.length;
  }
  const cd = Buffer.concat(dir), e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(files.length, 8); e.writeUInt16LE(files.length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cd, e]);
}
function unzip(b) {
  const end = b.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6])); if (end < 0) throw new Error('bad zip');
  let p = b.readUInt32LE(end + 16); const out = [];
  for (let i = 0; i < b.readUInt16LE(end + 10); i++) {
    const m = b.readUInt16LE(p + 10), cs = b.readUInt32LE(p + 20), nl = b.readUInt16LE(p + 28), lo = b.readUInt32LE(p + 42), s = lo + 30 + b.readUInt16LE(lo + 26) + b.readUInt16LE(lo + 28), raw = b.subarray(s, s + cs);
    out.push({ name: b.toString('utf8', p + 46, p + 46 + nl), data: m ? zlib.inflateRawSync(raw) : raw });
    p += 46 + nl + b.readUInt16LE(p + 30) + b.readUInt16LE(p + 32);
  }
  return out;
}
function blob(data, type, name) {
  const b = Buffer.isBuffer(data) ? data : typeof data === 'string' ? Buffer.from(data) : Buffer.from(data);
  return { _b: b, getBytes: () => [...b].map(x => x > 127 ? x - 256 : x), getDataAsString: () => b.toString('utf8'), getName: () => name, getContentType: () => type, setContentType(t) { type = t; return this; } };
}
const toBuf = v => Buffer.from(Array.from(v, x => x & 255));

/** A small Excel workbook behind the Graph endpoints this project calls. */
class FakeGraph {
  constructor() { this.sheets = {}; this.tables = {}; this.fail = []; this.calls = 0; this.n = 0; this.log = []; }
  static cell(v) { return typeof v === 'string' && v[0] === "'" ? v.slice(1) : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v; }
  handle(url, opt) {
    this.calls++;
    const u = decodeURIComponent(url), body = opt.payload && typeof opt.payload === 'string' ? JSON.parse(opt.payload) : opt.payload, m = (opt.method || 'get').toLowerCase();
    this.log.push(m + ' ' + u);
    if (u.includes('/oauth2/v2.0/token')) return this.revoked ? [400, { error: 'invalid_grant', error_description: 'AADSTS70000 revoked' }] : [200, { access_token: 'at' + (++this.n), refresh_token: 'rt', expires_in: 3600 }];
    const f = this.fail.findIndex(x => u.includes(x.match) && (!x.method || x.method === m));
    let after = null;
    if (f >= 0) { const x = this.fail[f]; if (--x.times <= 0) this.fail.splice(f, 1); if (!x.applied) return [x.status, { error: { code: 'x', message: 'simulated' } }, x.headers]; after = x; }
    const r = this.route(m, u, body);
    return after ? [after.status, { error: { code: 'x', message: 'simulated after apply' } }] : r;
  }
  route(m, u, body) {
    if (u.includes('/driveItem') || u.includes('/me/drive/root')) return [200, { id: 'ITEM', name: 'Acquiring.xlsx', webUrl: 'https://x/Acquiring.xlsx', parentReference: { driveId: 'DRIVE' } }];
    const p = u.split('/workbook')[1].split('?')[0]; let x;
    if (p === '/createSession') return [201, { id: 'sess' }];
    if (p === '/closeSession') return [204, null];
    if (p === '/worksheets/add') { this.sheets[body.name] = { cells: {}, formats: {} }; return [201, {}]; }
    if (p === '/tables/add') { const s = body.address.match(/^'(.*)'!A1:([A-Z]+)1$/), id = 'T' + (++this.n); const sh = this.sheets[s[1]]; this.tables[id] = { id, name: 'Table' + this.n, sheet: s[1], cols: sh.header.slice(), rows: [sh.header.map(() => '')] }; return [201, { id }]; }
    if ((x = p.match(/^\/worksheets\/([^/]+)$/))) return this.sheets[x[1]] ? [200, { id: 's' }] : [404, { error: { code: 'ItemNotFound', message: 'no sheet' } }];
    if ((x = p.match(/^\/worksheets\/([^/]+)\/tables$/))) return [200, { value: Object.values(this.tables).filter(t => t.sheet === x[1]).map(t => ({ id: t.id, name: t.name })) }];
    if ((x = p.match(/^\/worksheets\/([^/]+)\/range\(address='([A-Z]+)(\d*):([A-Z]+)(\d*)'\)$/))) {
      const sh = this.sheets[x[1]];
      if (body.numberFormat) { sh.formats[x[2]] = body.numberFormat; return [200, {}]; }
      if (x[3] === '1') { sh.header = body.values[0]; return [200, {}]; }
      const t = Object.values(this.tables).find(t => t.sheet === x[1]); if (Number(x[5]) - Number(x[3]) + 1 !== body.values.length) return [400, { error: { message: 'size' } }];
      body.values.forEach((r, i) => { r.forEach((v, c) => { t.rows[Number(x[3]) - 2 + i][c] = FakeGraph.cell(v); }); }); return [200, {}];
    }
    x = p.match(/^\/tables\/([^/]+)(\/.*)?$/);
    const t = Object.values(this.tables).find(t => t.name === x[1] || t.id === x[1]);
    if (!t) return [404, { error: { code: 'ItemNotFound', message: 'no table' } }];
    if (m === 'patch') { t.name = body.name; return [200, {}]; }
    if (!x[2]) return [200, { id: t.id, name: t.name }];
    if (x[2] === '/columns') return [200, { value: t.cols.map(name => ({ name })) }];
    if (x[2] === '/dataBodyRange') return [200, { address: "'" + t.sheet + "'!A2:H" + (t.rows.length + 1) }];
    if (x[2] === '/rows' && m === 'post') { body.values.forEach(r => t.rows.push(r.map(FakeGraph.cell))); return [201, {}]; }
    const top = Number(u.match(/top=(\d+)/)[1]), skip = Number(u.match(/skip=(\d+)/)[1]);
    return [200, { value: t.rows.slice(skip, skip + top).map((v, i) => ({ index: skip + i, values: [v.slice()] })) }];
  }
  table(n) { return Object.values(this.tables).find(t => t.name === n); }
}

function create() {
  const props = {}, sheets = {}, graph = new FakeGraph(), state = { email: 'owner@abc.test', owner: 'owner@abc.test', failCommit: false, locked: false, mails: [], commits: 0 };
  const cache = {}, files = {}, triggers = [];
  const byId = id => Object.values(sheets).find(s => s.id === id);
  const upgrading = b => b.requests.some(q => q.addSheet || q.appendDimension);
  const val = c => { const v = c && c.userEnteredValue; return !v ? undefined : 'stringValue' in v ? v.stringValue : 'numberValue' in v ? v.numberValue : v.boolValue; };
  const g = {
    console: { log() {}, error: (...a) => state.errors.push(a.join(' ')) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => k in props ? props[k] : null, setProperty: (k, v) => { props[k] = String(v); }, deleteProperty: k => { delete props[k]; }, getProperties: () => ({ ...props }) }) },
    CacheService: { getScriptCache: () => ({ get: k => cache[k] || null, put: (k, v) => { cache[k] = v; }, remove: k => { delete cache[k]; } }) },
    LockService: { getScriptLock: () => ({ tryLock: () => state.locked ? false : (state.locked = true), releaseLock: () => { state.locked = false; } }) },
    Session: { getActiveUser: () => ({ getEmail: () => state.email }), getEffectiveUser: () => ({ getEmail: () => state.owner }), getScriptTimeZone: () => 'Asia/Phnom_Penh' },
    MailApp: { sendEmail: (...a) => state.mails.push(a) },
    ScriptApp: {
      getScriptId: () => 'SCRIPT', getOAuthToken: () => 'tok', getService: () => ({ getUrl: () => 'https://app' }), getProjectTriggers: () => triggers,
      newTrigger: h => { const t = { getHandlerFunction: () => h, getUniqueId: () => 'trg-' + h }, b = { timeBased: () => b, everyMinutes: () => b, everyDays: () => b, atHour: () => b, create: () => triggers.push(t) }; return b; },
      newStateToken: () => { const b = { withMethod: () => b, withArgument: (k, v) => { state.nonce = v; return b; }, withTimeout: () => b, createToken: () => 'state' }; return b; }
    },
    HtmlService: { createHtmlOutput: h => ({ html: h }) },
    Utilities: {
      getUuid: () => crypto.randomUUID(), sleep: ms => { state.slept = (state.slept || 0) + ms; }, DigestAlgorithm: { SHA_256: 'sha256' }, computeDigest: (a, s) => [...crypto.createHash(a).update(s).digest()],
      base64Encode: b => toBuf(b).toString('base64'), base64Decode: s => [...Buffer.from(s, 'base64')].map(x => x > 127 ? x - 256 : x), base64EncodeWebSafe: b => (typeof b === 'string' ? Buffer.from(b) : toBuf(b)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
      formatDate: (d, tz) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d),
      newBlob: (d, t, n) => blob(typeof d === 'string' ? d : toBuf(d), t, n),
      zip: (bs, n) => blob(zip(bs.map(b => ({ name: b.getName(), data: b._b }))), 'application/zip', n), unzip: b => unzip(b._b).map(f => blob(f.data, '', f.name)),
      parseCsv: s => s.trim().split(/\r?\n/).map(l => { const o = []; l.replace(/("([^"]|"")*"|[^,]*)(,|$)/g, (m, f, _, e, at) => { if (at < l.length || (m === '' && l.endsWith(','))) o.push(f.startsWith('"') ? f.slice(1, -1).replace(/""/g, '"') : f); return ''; }); return o; })
    },
    UrlFetchApp: { fetch: (url, opt) => { if (url.includes('googleapis.com/drive')) { const f = files[url.match(/files\/([^?]+)/)[1]]; return { getResponseCode: () => 200, getBlob: () => f }; } const [s, b, h] = graph.handle(url, opt); return { getResponseCode: () => s, getContentText: () => b ? JSON.stringify(b) : '', getHeaders: () => h || {} }; } },
    Drive: { Files: { create: (m, b) => { const id = 'F' + (Object.keys(files).length + 1); files[id] = b || {}; return { id }; }, copy: () => ({ id: 'B' + Math.random() }), update: () => ({}) } },
    Sheets: { Spreadsheets: {
      create: r => { r.sheets.forEach(s => { sheets[s.properties.title] = { id: s.properties.sheetId, rows: s.data[0].rowData.map(x => x.values.map(val)) }; }); return { spreadsheetId: 'DB', spreadsheetUrl: 'https://db' }; },
      get: () => ({ sheets: Object.entries(sheets).map(([title, s]) => ({ properties: { sheetId: s.id, title, gridProperties: { columnCount: s.rows[0].length } } })) }),
      Values: { batchGet: (id, q) => ({ valueRanges: q.ranges.map(r => ({ values: sheets[r.split('!')[0]].rows.slice(1).map(x => { const y = x.slice(); while (y.length && y[y.length - 1] === undefined) y.pop(); return y.map(v => v === undefined ? '' : v); }) })) }) },
      batchUpdate: b => {
        if (state.failCommit) { state.failCommit = false; throw new Error('simulated commit failure'); }
        state.commits++;
        JSON.parse(JSON.stringify(b)).requests.forEach(q => {
          if (q.addSheet) { sheets[q.addSheet.properties.title] = { id: q.addSheet.properties.sheetId, rows: [[]] }; return; }
          if (q.appendDimension) return;
          if (q.appendCells) q.appendCells.rows.forEach(r => byId(q.appendCells.sheetId).rows.push(r.values.map(val)));
          else { const s = q.updateCells.start; if (s.rowIndex < 1 && !upgrading(b)) throw new Error('header overwrite'); byId(s.sheetId).rows[s.rowIndex] = q.updateCells.rows[0].values.map(val); }
        });
      }
    } }
  };
  state.errors = [];
  const ctx = vm.createContext(g);
  for (const f of fs.readdirSync(SRC).filter(f => f.endsWith('.js'))) vm.runInContext(fs.readFileSync(path.join(SRC, f), 'utf8'), ctx, { filename: f });
  const raw = (email, action, payload, op) => { state.email = email; return JSON.parse(ctx.api(action, JSON.stringify(payload || {}), op)); };
  const call = (email, action, payload, op) => { const r = raw(email, action, payload, op); if (!r.ok) { const e = new Error(action + ' -> ' + r.message); e.code = r.code; throw e; } return r.data; };
  const rows = n => { const [h, ...r] = sheets[n].rows; return r.map(x => Object.fromEntries(h.map((k, i) => [k, x[i] === undefined ? '' : x[i]]))); };
  return { ctx, state, props, graph, call, raw, rows, sheets, triggers };
}
module.exports = { create, zip, unzip };
