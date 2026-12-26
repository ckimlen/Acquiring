/**
 * Data access layer over the application database (a Google Sheet).
 *
 * Every write in a transaction is buffered and sent as ONE Sheets batchUpdate, which the API
 * applies atomically: either all ledger, balance, asset and audit rows land, or none do.
 * To move to a transactional database later, replace this file only.
 */
const Db_ = {
  tables: {}, inserts: {}, dirty: {},

  reset: function () { this.tables = {}; this.inserts = {}; this.dirty = {}; },

  id: function () {
    const id = PropertiesService.getScriptProperties().getProperty('DB_ID');
    if (!id) throw appError_('SETUP', 'The system has not been set up yet.');
    return id;
  },

  /** Loads several tables in a single request; already-loaded tables are kept. */
  load: function (names) {
    const need = names.filter(n => !this.tables[n]);
    if (!need.length) return;
    const res = withBackoff_(() => Sheets.Spreadsheets.Values.batchGet(this.id(), {
      ranges: need.map(n => n + '!A2:' + colLetter_(columns_(n).length)),
      valueRenderOption: 'UNFORMATTED_VALUE'
    }));
    need.forEach((name, t) => {
      const cols = columns_(name);
      const values = res.valueRanges[t].values || [];
      const rows = [], index = {};
      values.forEach((v, r) => {
        if (v[0] === undefined || v[0] === '') return;
        const o = {};
        for (let c = 0; c < cols.length; c++) {
          const x = v[c];
          o[cols[c].name] = cols[c].type === '#' ? (Number(x) || 0) : cols[c].type === '?' ? x === true : (x === undefined ? '' : String(x));
        }
        Object.defineProperty(o, '_row', { value: r + 1, enumerable: false, writable: true });
        rows.push(o);
        index[String(v[0])] = o;
      });
      // Rows inserted earlier in this transaction, before the table was first read.
      (this.inserts[name] || []).forEach(o => { rows.push(o); index[o[cols[0].name]] = o; });
      this.tables[name] = { rows: rows, index: index };
    });
  },

  all: function (name) { this.load([name]); return this.tables[name].rows; },

  get: function (name, key) { this.load([name]); return this.tables[name].index[String(key)] || null; },

  must: function (name, key, label) {
    const r = this.get(name, key);
    if (!r) throw appError_('NOT_FOUND', (label || name) + ' "' + key + '" was not found.');
    return r;
  },

  /** Inserts a row. Append-only tables (ledger, audit...) do not need to be loaded first. */
  insert: function (name, obj) {
    const row = {};
    columns_(name).forEach(c => { row[c.name] = normalise_(obj[c.name], c.type); });
    if (SCHEMA_[name].stamp) {
      row.CreatedAt = row.UpdatedAt = nowIso_();
      row.CreatedBy = row.UpdatedBy = currentUser_();
    }
    Object.defineProperty(row, '_row', { value: 0, enumerable: false, writable: true });
    const key = String(row[columns_(name)[0].name]);
    if (!key) throw appError_('INTERNAL', 'Missing key for ' + name);
    if (this.tables[name]) {
      if (this.tables[name].index[key]) throw appError_('DUPLICATE', name + ' "' + key + '" already exists.');
      this.tables[name].rows.push(row);
      this.tables[name].index[key] = row;
    }
    (this.inserts[name] = this.inserts[name] || []).push(row);
    return row;
  },

  update: function (name, row, changes) {
    columns_(name).forEach(c => { if (changes[c.name] !== undefined) row[c.name] = normalise_(changes[c.name], c.type); });
    if (SCHEMA_[name].stamp) { row.UpdatedAt = nowIso_(); row.UpdatedBy = currentUser_(); }
    if (row._row) (this.dirty[name] = this.dirty[name] || new Set()).add(row);
    return row;
  },

  commit: function () {
    const requests = [];
    Object.keys(this.dirty).forEach(name => this.dirty[name].forEach(row => requests.push({
      updateCells: { start: { sheetId: SCHEMA_[name].id, rowIndex: row._row, columnIndex: 0 }, rows: [toCells_(name, row)], fields: 'userEnteredValue' }
    })));
    Object.keys(this.inserts).forEach(name => requests.push({
      appendCells: { sheetId: SCHEMA_[name].id, rows: this.inserts[name].map(r => toCells_(name, r)), fields: 'userEnteredValue' }
    }));
    this.inserts = {}; this.dirty = {};
    // Not retried: a lost response could mean the write was applied, and a repeat would double-post.
    if (requests.length) Sheets.Spreadsheets.batchUpdate({ requests: requests }, this.id());
    this.reset();
  }
};

const columnsCache_ = {};
function columns_(name) {
  if (!columnsCache_[name]) {
    const s = SCHEMA_[name];
    columnsCache_[name] = s.cols.concat(s.stamp ? AUDIT_COLS_ : [], s.extra || []).map(c => {
      const last = c.slice(-1), typed = last === '#' || last === '?';
      return { name: typed ? c.slice(0, -1) : c, type: typed ? last : '' };
    });
  }
  return columnsCache_[name];
}

function normalise_(v, type) {
  if (type === '#') return Number(v) || 0;
  if (type === '?') return v === true || v === 'true';
  return v === undefined || v === null ? '' : String(v);
}

function toCells_(name, row) {
  return { values: columns_(name).map(c => {
    const v = row[c.name];
    if (c.type === '#') return { userEnteredValue: { numberValue: v } };
    if (c.type === '?') return { userEnteredValue: { boolValue: v } };
    if (v === '') return {};
    if (v.length > 49000) throw appError_('VALIDATION', 'A value is too long to store (' + c.name + '). Split it into smaller entries.');
    return { userEnteredValue: { stringValue: v } };  // stored literally: never parsed as a formula, number or date
  }) };
}

function colLetter_(n) {
  let s = '';
  while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = (n - m - 1) / 26; }
  return s;
}

function withBackoff_(fn) {
  for (let i = 0; ; i++) {
    try { return fn(); } catch (e) {
      if (e.isApp || i >= 3 || !/quota|rate|limit|internal|unavailable|timed? ?out|empty response/i.test(String(e.message))) throw e;
      Utilities.sleep(Math.pow(2, i) * 700 + Math.floor(Math.random() * 300));
    }
  }
}

/** Runs fn as one serialised, atomic transaction. */
function withTxn_(fn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(25000)) throw appError_('BUSY', 'The system is busy. Please try again in a moment.');
  try {
    Db_.reset();
    const out = fn();
    Db_.commit();
    return out;
  } finally {
    Db_.reset();
    lock.releaseLock();
  }
}

/** Sequential IDs such as REQ-202612-0001. Must run inside a transaction. */
function nextId_(prefix, monthly) {
  const base = monthly === false ? prefix : prefix + '-' + today_().slice(0, 7).replace('-', '');
  const row = Db_.get('Counters', base) || Db_.insert('Counters', { Key: base, Value: 0 });
  Db_.update('Counters', row, { Value: row.Value + 1 });
  return base + '-' + String(row.Value).padStart(monthly === false ? 8 : 4, '0');
}
