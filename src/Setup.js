/** One-time installation, scheduled jobs and backups. */

function install_(p) {
  if (!isOwner_()) throw appError_('DENIED', 'Only the owner of this Apps Script project can set up the system.');
  const props = PropertiesService.getScriptProperties();
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) throw appError_('BUSY', 'Setup is already running.');
  try {
    check_(!props.getProperty('DB_ID'), 'The system is already set up.');
    const names = Object.keys(SCHEMA_);
    const ss = Sheets.Spreadsheets.create({
      properties: { title: 'ABC Acquiring - Application Database (do not edit)', timeZone: Session.getScriptTimeZone() },
      sheets: names.map(n => ({
        properties: { sheetId: SCHEMA_[n].id, title: n, gridProperties: { rowCount: 200, columnCount: columns_(n).length, frozenRowCount: 1 } },
        data: [{ startRow: 0, startColumn: 0, rowData: [{ values: columns_(n).map(c => ({ userEnteredValue: { stringValue: c.name }, userEnteredFormat: { textFormat: { bold: true } } })) }] }],
        protectedRanges: [{ range: { sheetId: SCHEMA_[n].id }, description: 'Managed by the application', warningOnly: true }]
      }))
    });
    const folder = Drive.Files.create({ name: 'ABC Acquiring - Attachments', mimeType: 'application/vnd.google-apps.folder' });
    props.setProperty('ATTACH_FOLDER_ID', folder.id);
    props.setProperty('SCHEMA_VERSION', String(SCHEMA_VERSION_));
    props.setProperty('DB_ID', ss.spreadsheetId);
    try {
      CTX_ = null;
      Db_.reset();
      seed_(activeEmail_(), !!p.sample);
      Db_.commit();
    } catch (e) { props.deleteProperty('DB_ID'); throw e; }
    ensureTriggers_();
    return { url: ss.spreadsheetUrl };
  } finally { lock.releaseLock(); }
}

/** Brings an existing database up to the current schema. Safe to repeat if it stops part-way. */
function upgrade_() {
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('DB_ID') || Number(props.getProperty('SCHEMA_VERSION') || 1) >= SCHEMA_VERSION_) return;
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(25000)) throw appError_('BUSY', 'The system is being updated. Please try again in a minute.');
  try {
    if (Number(props.getProperty('SCHEMA_VERSION') || 1) >= SCHEMA_VERSION_) return;
    const have = {}, requests = [];
    Sheets.Spreadsheets.get(Db_.id(), { fields: 'sheets.properties(sheetId,title,gridProperties)' }).sheets.forEach(s => { have[s.properties.sheetId] = s.properties; });
    Object.keys(SCHEMA_).forEach(n => {
      const id = SCHEMA_[n].id, cols = columns_(n), old = have[id], header = { updateCells: { start: { sheetId: id, rowIndex: 0, columnIndex: 0 }, rows: [{ values: cols.map(c => ({ userEnteredValue: { stringValue: c.name } })) }], fields: 'userEnteredValue' } };
      if (!old) requests.push({ addSheet: { properties: { sheetId: id, title: n, gridProperties: { rowCount: 200, columnCount: cols.length, frozenRowCount: 1 } } } }, header);
      else if (old.gridProperties.columnCount < cols.length) requests.push({ appendDimension: { sheetId: id, dimension: 'COLUMNS', length: cols.length - old.gridProperties.columnCount } }, header);
    });
    if (requests.length) Sheets.Spreadsheets.batchUpdate({ requests: requests }, Db_.id());
    CTX_ = null;
    Db_.reset();
    // Only permissions newer than this database are added, so rights an administrator removed stay removed.
    const from = Number(props.getProperty('SCHEMA_VERSION') || 1), added = r => (from < 2 ? FIELD_PERMS_[r] || [] : []).concat(from < 3 ? OPS_PERMS_[r] || [] : [], REVIEW_PERMS_[r] || []);
    Object.keys(DEFAULT_ROLES_).forEach(r => {
      const row = Db_.get('Roles', r);
      if (!row) Db_.insert('Roles', { Role: r, Name: DEFAULT_ROLES_[r][0], Permissions: DEFAULT_ROLES_[r][1].join(',') });
      else Db_.update('Roles', row, { Permissions: csv_(row.Permissions).concat(added(r)).filter((x, i, a) => a.indexOf(x) === i).join(',') });
    });
    Object.keys(DEFAULT_SETTINGS_).filter(k => !Db_.get('Settings', k)).forEach(k => Db_.insert('Settings', { Key: k, Value: String(DEFAULT_SETTINGS_[k][0]) }));
    Object.keys(DEFAULT_LOOKUPS_).filter(t => !Db_.all('Lookups').some(l => l.Type === t)).forEach(t => DEFAULT_LOOKUPS_[t].forEach(n => Db_.insert('Lookups', { LookupID: t + '|' + n, Type: t, Code: n, Name: n, Active: true })));
    // Lists that already exist only gain the visit outcomes that are new in version 4.
    if (from < 4) DEFAULT_LOOKUPS_.VISIT_OUTCOME.filter(n => !Db_.get('Lookups', 'VISIT_OUTCOME|' + n)).forEach(n => Db_.insert('Lookups', { LookupID: 'VISIT_OUTCOME|' + n, Type: 'VISIT_OUTCOME', Code: n, Name: n, Active: true }));
    audit_('system.upgrade', 'SYSTEM', 'DB', null, { version: SCHEMA_VERSION_ });
    Db_.commit();
    props.setProperty('SCHEMA_VERSION', String(SCHEMA_VERSION_));
  } finally { Db_.reset(); lock.releaseLock(); }
}

function seed_(admin, sample) {
  Object.keys(DEFAULT_ROLES_).forEach(r => Db_.insert('Roles', { Role: r, Name: DEFAULT_ROLES_[r][0], Permissions: DEFAULT_ROLES_[r][1].join(',') }));
  Object.keys(DEFAULT_SETTINGS_).forEach(k => Db_.insert('Settings', { Key: k, Value: String(DEFAULT_SETTINGS_[k][0]) }));
  Object.keys(DEFAULT_LOOKUPS_).forEach(t => DEFAULT_LOOKUPS_[t].forEach(n => Db_.insert('Lookups', { LookupID: t + '|' + n, Type: t, Code: n, Name: n, Active: true })));
  Db_.insert('Users', { Email: admin, Name: admin.split('@')[0], Role: 'ADMIN', Scope: 'ALL', Active: true });
  if (sample) seedSample_();
  audit_('system.install', 'SYSTEM', 'DB', null, { sample: sample });
}

/** Clearly marked sample master data for a pilot. No stock balances are created. */
function seedSample_() {
  [['PP01', 'Phnom Penh Main'], ['SR01', 'Siem Reap']].forEach(b => Db_.insert('Lookups', { LookupID: 'BRANCH|' + b[0], Type: 'BRANCH', Code: b[0], Name: b[1], Active: true }));
  [['TRM-Q2P', 'SmartPOS Q2 Premium', 'Terminal', 'SERIAL', 10, 'NONE'], ['SIM-DATA', 'Data SIM card', 'SIM', 'SIM', 20, 'NONE'],
    ['KHQR-STK', 'KHQR sticker', 'Marketing material', 'QUANTITY', 100, 'STICKER'], ['KHQR-STD', 'KHQR standee', 'Marketing material', 'QUANTITY', 50, 'STANDEE'],
    ['ACC-ADP', 'Power adapter', 'Accessory', 'QUANTITY', 20, 'NONE'], ['ACC-USB', 'USB charger cable', 'Accessory', 'QUANTITY', 20, 'NONE'], ['PAPER-57', 'Thermal paper roll 57 mm', 'Accessory', 'BATCH', 100, 'NONE']
  ].forEach(i => Db_.insert('Items', { ItemCode: i[0], ItemName: i[1], Category: i[2], UOM: i[0] === 'PAPER-57' ? 'Roll' : 'Each', TrackingType: i[3], MinLevel: i[4], KHQRMaterial: i[5], Description: 'Sample item', Active: true }));
  [['WH-CENTRAL', 'Central warehouse', 'WAREHOUSE', 'PP01'], ['BR-PP01', 'Phnom Penh Main branch store', 'BRANCH', 'PP01'], ['BR-SR01', 'Siem Reap branch store', 'BRANCH', 'SR01']
  ].forEach(l => Db_.insert('Locations', { LocationCode: l[0], LocationName: l[1], Type: l[2], BranchCode: l[3], Active: true }));
  [['DEMO-0001', 'DEMO Coffee Corner', 'PP01', 'Phnom Penh'], ['DEMO-0002', 'DEMO Riverside Mart', 'PP01', 'Phnom Penh'], ['DEMO-0003', 'DEMO Angkor Souvenirs', 'SR01', 'Siem Reap']
  ].forEach(m => Db_.insert('Merchants', { MerchantID: m[0], DBAName: m[1], BusinessName: m[1] + ' Co., Ltd.', MCC: '5814', BranchCode: m[2], Province: m[3], Address: 'Sample address', Status: 'ACTIVE', KHQRStatus: 'NOT DEPLOYED', SmartPOSStatus: 'NOT DEPLOYED' }));
}

function ensureTriggers_() {
  const have = ScriptApp.getProjectTriggers().map(t => t.getHandlerFunction());
  if (have.indexOf('scheduledSync') < 0) ScriptApp.newTrigger('scheduledSync').timeBased().everyMinutes(10).create();
  if (have.indexOf('scheduledDaily') < 0) ScriptApp.newTrigger('scheduledDaily').timeBased().everyDays(1).atHour(6).create();
}

/** Trigger handlers must be public, so confirm the caller really is one of our triggers. */
function fromTrigger_(e) {
  return !!(e && e.triggerUid) && ScriptApp.getProjectTriggers().some(t => t.getUniqueId() === String(e.triggerUid));
}

function scheduledSync(e) {
  if (!fromTrigger_(e)) return;
  CTX_ = null;
  upgrade_();
  runScheduledSync_();
}

function scheduledDaily(e) {
  if (!fromTrigger_(e)) return;
  CTX_ = null;
  upgrade_();
  withTxn_(dailyAlerts_);
  withTxn_(fieldAlerts_);
  withTxn_(operationsAlerts_);
  backup_();
}

function dailyAlerts_() {
  const today = today_();
  Db_.load(['Users', 'Roles', 'Settings', 'Items', 'Balances', 'Requests', 'StockDocs']);
  const low = lowStock_();
  if (low.length) notify_(usersWith_('receipt.create'), 'LOW_STOCK', low.length + ' item(s) at or below minimum level: ' + low.slice(0, 5).map(l => l.ItemCode).join(', '), 'REPORT', 'stock');
  const waiting = Db_.all('Requests').filter(r => ['Approved', 'Partially Approved', 'Partially Issued'].indexOf(r.Status) >= 0 && r.RequiredDate && r.RequiredDate < today);
  if (waiting.length) notify_(usersWith_('stock.issue'), 'REQUEST', waiting.length + ' approved request(s) are past their required date', 'REPORT', 'requests');
  Db_.all('StockDocs').filter(d => d.DocType === 'ISSUE' && d.Status === 'ISSUED').forEach(d => {
    const r = Db_.get('Requests', d.RequestID);
    if (r) notify_(r.Requester, 'REQUEST', 'Please confirm receipt of ' + d.DocID, 'REQUEST', r.RequestID);
  });
}

function backup_() {
  const keep = Math.max(setting_('BACKUP_KEEP'), 1), props = PropertiesService.getScriptProperties();
  const copy = Drive.Files.copy({ name: 'ABC Acquiring - Backup ' + today_() }, Db_.id());
  const ids = JSON.parse(props.getProperty('BACKUP_IDS') || '[]').concat(copy.id);
  while (ids.length > keep) {
    const old = ids.shift();
    try { Drive.Files.update({ trashed: true }, old); } catch (e) { console.error('Old backup not removed: ' + e); }
  }
  props.setProperty('BACKUP_IDS', JSON.stringify(ids));
}
