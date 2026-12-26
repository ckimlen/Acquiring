/**
 * Controlled bulk import: read -> validate -> preview -> submit -> approve -> commit.
 * `table` is the Excel Table expected in an uploaded file. `staging` is the one read from the live workbook:
 * masters use separate stg_ tables because tbl_ItemMaster / tbl_MerchantMaster there are overwritten by the export.
 */

const IMPORTS_ = {
  ITEMS: { table: 'tbl_ItemMaster', staging: 'stg_ItemMaster', label: 'Item master', required: ['ItemCode', 'ItemName', 'Category', 'UOM', 'TrackingType'], optional: ['MinLevel', 'Active', 'Description', 'KHQRMaterial'] },
  LOCATIONS: { table: 'tbl_LocationMaster', staging: 'stg_LocationMaster', label: 'Location master', required: ['LocationCode', 'LocationName', 'Type'], optional: ['BranchCode', 'Custodian', 'Active'] },
  MERCHANTS: { table: 'tbl_MerchantMaster', staging: 'stg_MerchantMaster', label: 'Merchant master', required: ['MerchantID', 'DBAName', 'Address', 'Status'], optional: ['BusinessName', 'MCC', 'BranchCode', 'KHQRStatus', 'KHQRCurrency', 'SmartPOSStatus', 'ContactName', 'Phone', 'Province', 'District', 'Commune', 'Scheme', 'AssignedOfficer', 'Segment'] },
  ACTIVITY: { table: 'tbl_MerchantActivity', staging: 'stg_MerchantActivity', label: 'Merchant transaction activity', required: ['MerchantID', 'LastTransactionDate', 'AsOfDate'], optional: [] },
  VERSIONS: { table: 'tbl_TerminalVersions', staging: 'stg_TerminalVersions', label: 'SmartPOS installed versions', required: ['Identifier', 'AppName', 'Version', 'AsOfDate'], optional: [] },
  OPENING: { table: 'tbl_OpeningStock', staging: 'tbl_OpeningStock', label: 'Opening stock', required: ['ImportBatchID', 'ItemCode', 'LocationCode', 'Quantity', 'AsOfDate'], optional: ['SerialNo', 'SIMICCID', 'IMEI', 'Model', 'MobileNo', 'Operator', 'BatchNo'] }
};
const IMPORT_MAX_ROWS_ = 2000;

function flag_(v, label) {
  const s = trim_(v).toLowerCase();
  if (['', 'yes', 'y', 'true', '1', 'active'].indexOf(s) >= 0) return true;
  check_(['no', 'n', 'false', '0', 'inactive'].indexOf(s) >= 0, label + ' must be Yes or No.');
  return false;
}

/** Validates one row and returns the clean record. Problems are collected through check_(). */
function cleanRow_(type, d, seen, ctx) {
  const once = (key, label) => { check_(!seen[key], 'Duplicate in file: ' + label + ' appears more than once.'); seen[key] = true; };
  if (type === 'ITEMS') {
    const f = cleanItem_(Object.assign({}, d, { Active: flag_(d.Active, 'Active') }));
    once(f.ItemCode, f.ItemCode);
    return f;
  }
  if (type === 'LOCATIONS') {
    const f = cleanLocation_(Object.assign({}, d, { Active: flag_(d.Active, 'Active') }));
    once(f.LocationCode, f.LocationCode);
    return f;
  }
  if (type === 'MERCHANTS') {
    const old = Db_.get('Merchants', trim_(d.MerchantID).toUpperCase()), f = cleanMerchant_(Object.assign({}, old || {}, d));
    once(f.MerchantID, 'Merchant ID ' + f.MerchantID);
    check_(canMerchant_(ctx, f) && (!old || canMerchant_(ctx, old)), 'This merchant is outside your data access.');
    checkStatus_(old, f.Status, true);
    // Deployment status of an existing merchant only changes through a verified deployment.
    if (!old) {
      f.KHQRStatus = enum_(d.KHQRStatus || 'NOT DEPLOYED', 'KHQRStatus', 'KHQR status');
      f.KHQRCurrency = trim_(d.KHQRCurrency) ? enum_(d.KHQRCurrency, 'Currency', 'KHQR currency') : '';
      f.SmartPOSStatus = enum_(d.SmartPOSStatus || 'NOT DEPLOYED', 'SmartPOSStatus', 'SmartPOS status');
    }
    return f;
  }
  if (type === 'ACTIVITY') {
    // A blank last transaction date means the merchant has never had a transaction.
    const m = Db_.get('Merchants', trim_(d.MerchantID).toUpperCase()), asOf = date_(d.AsOfDate, 'As-of date', true), last = date_(d.LastTransactionDate, 'Last transaction date');
    check_(m && canMerchant_(ctx, m), 'Merchant "' + trim_(d.MerchantID) + '" was not found.');
    check_(asOf <= today_(), 'As-of date cannot be in the future.');
    check_(last <= asOf, 'The last transaction cannot be after the as-of date.');
    if (!m) return null;
    once(m.MerchantID, 'Merchant ID ' + m.MerchantID);
    check_(asOf >= m.ActivityAsOf, 'Newer activity (as of ' + m.ActivityAsOf + ') is already recorded.');
    check_(last >= m.LastTransactionDate, 'A later transaction (' + m.LastTransactionDate + ') is already recorded.');
    return { MerchantID: m.MerchantID, LastTransactionDate: last, ActivityAsOf: asOf };
  }
  if (type === 'VERSIONS') {
    need_(d, { Identifier: 'Terminal serial', AppName: 'Application', Version: 'Version' });
    const id = trim_(d.Identifier).toUpperCase(), a = Db_.get('Assets', assetKey_(id)), asOf = date_(d.AsOfDate, 'As-of date', true), name = trim_(d.AppName), version = trim_(d.Version);
    check_(a && a.AssetType === 'SERIAL', 'Terminal "' + id + '" was not found.');
    check_(asOf <= today_(), 'As-of date cannot be in the future.');
    check_(name.indexOf('|') < 0, 'The application name cannot contain |.');
    if (!a) return null;
    const known = Db_.all('Releases').find(r => r.AppName.toLowerCase() === name.toLowerCase()), app = known ? known.AppName : name, old = Db_.get('TerminalApps', a.AssetID + '|' + app);
    once(a.AssetID + '|' + app, id + ' ' + app);
    check_(!old || asOf >= old.UpdatedDate, 'A newer version record (' + (old && old.UpdatedDate) + ') already exists for ' + id + '.');
    return { AssetID: a.AssetID, AppName: app, Version: version, AsOf: asOf };
  }
  need_(d, { ImportBatchID: 'Import batch ID', ItemCode: 'Item code', LocationCode: 'Location code', Quantity: 'Quantity', AsOfDate: 'As-of date' });
  const item = Db_.get('Items', trim_(d.ItemCode).toUpperCase()), loc = Db_.get('Locations', trim_(d.LocationCode).toUpperCase());
  check_(item && item.Active, 'Item code "' + trim_(d.ItemCode) + '" is not an active item.');
  check_(loc && loc.Active, 'Location code "' + trim_(d.LocationCode) + '" is not an active location.');
  check_(!loc || canLocation_(ctx, loc.LocationCode), 'You do not have access to this location.');
  const qty = qty_(d.Quantity), asOf = date_(d.AsOfDate, 'As-of date', true);
  check_(!asOf || asOf <= today_(), 'As-of date cannot be in the future.');
  if (!item || !loc) return null;
  const f = { ItemCode: item.ItemCode, LocationCode: loc.LocationCode, Quantity: qty, AsOfDate: asOf, SourceBatch: trim_(d.ImportBatchID), BatchNo: '', entry: null };
  if (isAsset_(item)) {
    const sim = item.TrackingType === 'SIM', id = trim_(sim ? d.SIMICCID : d.SerialNo);
    check_(id, (sim ? 'SIM/ICCID' : 'Serial number') + ' is required for ' + item.ItemCode + '.');
    check_(qty === 1, 'Use one row per ' + (sim ? 'SIM' : 'terminal') + ' with quantity 1.');
    if (id) {
      const e = parseEntries_(item, [{ id: id, imei: d.IMEI, model: d.Model, mobile: d.MobileNo, operator: d.Operator }])[0];
      once('id:' + e.id, e.id);
      if (e.imei) once('imei:' + e.imei, 'IMEI ' + e.imei);
      checkNewAssets_([e]);
      f.entry = e;
    }
  } else {
    if (item.TrackingType === 'BATCH') { f.BatchNo = trim_(d.BatchNo).toUpperCase(); check_(f.BatchNo && f.BatchNo.indexOf('|') < 0, 'A valid batch number is required for ' + item.ItemCode + '.'); }
    once(['q', f.ItemCode, f.LocationCode, f.BatchNo].join('|'), f.ItemCode + ' at ' + f.LocationCode);
    check_(!Db_.all('Ledger').some(l => l.Type === 'OPENING' && l.ItemCode === f.ItemCode && l.LocationCode === f.LocationCode && l.BatchNo === f.BatchNo), 'Opening stock for ' + f.ItemCode + ' at ' + f.LocationCode + ' was already imported. Use a stock adjustment instead.');
  }
  return f;
}

function validateRow_(type, data, seen, ctx) {
  COLLECT_ = [];
  try {
    Object.keys(data).forEach(k => {
      if (typeof data[k] === 'number' && Math.abs(data[k]) >= 1e15) check_(false, k + ' is stored as a number and has lost digits. Format the column as Text and enter it again.');
      if (data[k] === '#ERROR') check_(false, k + ' contains a formula error.');
    });
    const clean = cleanRow_(type, data, seen, ctx);
    return { clean: clean, errors: COLLECT_.filter((e, i, a) => a.indexOf(e) === i) };
  } catch (e) {
    if (!e.isApp) throw e;
    return { clean: null, errors: COLLECT_.concat(e.message) };
  } finally { COLLECT_ = null; }
}

function previewImport_(type, source, grid, ctx) {
  const def = IMPORTS_[type], head = (grid[0] || []).map(trim_), all = def.required.concat(def.optional);
  const missing = def.required.filter(c => head.indexOf(c) < 0);
  check_(!missing.length, 'Missing column(s): ' + missing.join(', ') + '. Use the template for this import type.');
  const dupHead = head.filter((h, i) => h && head.indexOf(h) !== i);
  check_(!dupHead.length, 'Column listed twice: ' + dupHead.join(', ') + '.');
  const rows = grid.slice(1).map((r, i) => {
    const o = {};
    head.forEach((h, c) => {
      if (all.indexOf(h) < 0) return;
      let v = r[c];
      if (/Date$/.test(h) && typeof v === 'number' && v > 20000 && v < 80000) v = serialToDate_(v);
      o[h] = typeof v === 'string' ? v.trim() : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : v === undefined || v === null ? '' : v;
    });
    return { no: i + 2, data: o };
  }).filter(r => Object.keys(r.data).some(k => r.data[k] !== ''));
  check_(rows.length, 'The file has no data rows.');
  check_(rows.length <= IMPORT_MAX_ROWS_, 'Import at most ' + IMPORT_MAX_ROWS_ + ' rows at a time. This file has ' + rows.length + '.');

  const seen = {};
  let valid = 0;
  const batch = Db_.insert('ImportBatches', { BatchID: nextId_('IMP'), ImportType: type, Source: source, Status: 'PREVIEW', TotalRows: rows.length });
  rows.forEach(r => {
    const v = validateRow_(type, r.data, seen, ctx);
    if (!v.errors.length) valid++;
    Db_.insert('ImportRows', { RowID: batch.BatchID + '-' + r.no, BatchID: batch.BatchID, RowNo: r.no, Status: v.errors.length ? 'REJECTED' : 'VALID', Data: JSON.stringify(r.data), Errors: v.errors.join(' ') });
  });
  Db_.update('ImportBatches', batch, { ValidRows: valid, RejectedRows: rows.length - valid });
  audit_('import.preview', 'ImportBatches', batch.BatchID, null, batch);
  return { id: batch.BatchID };
}

function commitImport_(batch, ctx) {
  const type = batch.ImportType, rows = Db_.all('ImportRows').filter(r => r.BatchID === batch.BatchID && r.Status === 'VALID'), seen = {}, stock = {};
  // Reference data may have changed since the preview, so every row is checked again.
  rows.forEach(r => {
    const v = validateRow_(type, JSON.parse(r.Data), seen, ctx), f = v.clean;
    if (v.errors.length) { Db_.update('ImportRows', r, { Status: 'REJECTED', Errors: v.errors.join(' ') }); return; }
    if (type === 'ACTIVITY') Db_.update('Merchants', Db_.get('Merchants', f.MerchantID), f);
    else if (type === 'VERSIONS') setVersion_(f.AssetID, f.AppName, f.Version, f.AsOf, batch.BatchID);
    const table = { ACTIVITY: '-', VERSIONS: '-', ITEMS: 'Items', LOCATIONS: 'Locations', MERCHANTS: 'Merchants' }[type];
    if (table === '-') { /* saved above */ }
    else if (table) {
      const key = f[columns_(table)[0].name], old = Db_.get(table, key), officer = f.AssignedOfficer;
      if (type === 'MERCHANTS') delete f.AssignedOfficer;
      const row = old ? Db_.update(table, old, f) : Db_.insert(table, f);
      if (type === 'MERCHANTS' && officer) assign_(row, officer, batch.BatchID);
    } else {
      const k = [f.ItemCode, f.LocationCode, f.BatchNo].join('|'), g = stock[k] = stock[k] || { f: f, qty: 0, entries: [], src: {} };
      g.qty += f.Quantity; g.src[f.SourceBatch + ' as of ' + f.AsOfDate] = true;
      if (f.entry) g.entries.push(f.entry);
    }
    Db_.update('ImportRows', r, { Status: 'COMMITTED' });
  });
  Object.keys(stock).forEach(k => {
    const g = stock[k], item = Db_.get('Items', g.f.ItemCode);
    if (g.entries.length) registerAssets_(item, g.f.LocationCode, g.entries, batch.BatchID);
    // Split long serial lists so each ledger row stays readable.
    const size = 500, parts = g.entries.length ? Math.ceil(g.entries.length / size) : 1;
    for (let i = 0; i < parts; i++) {
      const ids = g.entries.slice(i * size, (i + 1) * size).map(e => e.id);
      post_({ type: 'OPENING', item: g.f.ItemCode, loc: g.f.LocationCode, bucket: 'ONHAND', delta: ids.length || g.qty, ids: ids, batch: g.f.BatchNo, refType: 'IMPORT', refId: batch.BatchID, remarks: Object.keys(g.src).join('; ').slice(0, 500) });
    }
  });
  const done = rows.filter(r => r.Status === 'COMMITTED').length;
  check_(done, 'No rows could be imported: every row failed the final check. Run the import again to see the errors.');
  Db_.update('ImportBatches', batch, { Status: 'COMMITTED', ValidRows: done, RejectedRows: batch.TotalRows - done, ApprovedBy: currentUser_(), ApprovedAt: nowIso_() });
  if (type === 'ACTIVITY') scanInactive_();
}

function needImportType_(t) { check_(IMPORTS_[t], 'Choose an import type.'); return IMPORTS_[t]; }

function importRoutes_() {
  return {
    'import.list': { perm: ['import.run', 'import.approve'], fn: p => page_(newest_(Db_.all('ImportBatches')), p, ['BatchID', 'ImportType', 'Source', 'CreatedBy']) },
    'import.get': { perm: ['import.run', 'import.approve'], fn: (p, ctx) => {
      const b = Db_.must('ImportBatches', p.id, 'Import');
      const rows = Db_.all('ImportRows').filter(r => r.BatchID === b.BatchID), hide = b.ImportType === 'MERCHANTS' && !ctx.perms['merchant.pii'];
      return { batch: b, label: IMPORTS_[b.ImportType].label, columns: IMPORTS_[b.ImportType].required.concat(IMPORTS_[b.ImportType].optional), rows: rows.slice().sort((a, c) => (a.Status === 'REJECTED' ? 0 : 1) - (c.Status === 'REJECTED' ? 0 : 1)).slice(0, 300).map(r => {
        const data = JSON.parse(r.Data);
        if (hide) ['ContactName', 'Phone'].forEach(k => { if (data[k]) data[k] = '(restricted)'; });
        return { no: r.RowNo, status: r.Status, errors: r.Errors, data: data };
      }) };
    } },
    'import.template': { perm: ['import.run', 'import.approve'], fn: p => {
      const d = needImportType_(p.type), num = ['MinLevel', 'Quantity'];
      return file_(writeXlsx_(d.table + '_template.xlsx', [{ name: d.label, table: d.table, cols: d.required.concat(d.optional).map(h => ({ h: h, type: num.indexOf(h) >= 0 ? 'number' : /Date$/.test(h) ? 'date' : 'text' })), rows: [] }]));
    } },
    'import.upload': { perm: 'import.run', write: true, fn: (p, ctx) => {
      const d = needImportType_(p.type);
      need_(p, { name: 'File', data: 'File' });
      const bytes = Utilities.base64Decode(p.data);
      check_(bytes.length <= 5 * 1024 * 1024, 'Import files must be 5 MB or smaller.');
      let grid;
      if (/\.xlsx$/i.test(p.name)) grid = readXlsxTable_(bytes, d.table);
      else {
        check_(/\.csv$/i.test(p.name), 'Only .xlsx and .csv files can be imported.');
        grid = Utilities.parseCsv(Utilities.newBlob(bytes).getDataAsString('UTF-8').replace(/^\uFEFF/, ''));
      }
      return previewImport_(p.type, trim_(p.name), grid, ctx);
    } },
    // The Graph read happens before the transaction so a slow network call never holds the lock.
    'import.excel': { perm: 'import.run', fn: (p, ctx) => {
      const d = needImportType_(p.type), t = readExcelTable_(d.staging);
      return withTxn_(() => previewImport_(p.type, 'Excel Online: ' + d.staging, [t.columns].concat(t.rows.map(r => r.values)), ctx));
    } },
    'import.submit': { perm: 'import.run', write: true, fn: p => {
      const b = Db_.must('ImportBatches', p.id, 'Import');
      check_(b.Status === 'PREVIEW', 'This import was already submitted.');
      check_(b.ValidRows > 0, 'There are no valid rows to import.');
      Db_.update('ImportBatches', b, { Status: 'PENDING APPROVAL' });
      audit_('import.submit', 'ImportBatches', b.BatchID, null, { status: b.Status });
      notify_(usersWith_('import.approve'), 'IMPORT', 'Import ' + b.BatchID + ' (' + b.ValidRows + ' rows) is waiting for approval', 'IMPORT', b.BatchID);
      return { id: b.BatchID, status: b.Status };
    } },
    'import.decide': { perm: 'import.approve', write: true, fn: (p, ctx) => {
      const b = Db_.must('ImportBatches', p.id, 'Import');
      check_(b.Status === 'PENDING APPROVAL', 'This import is not waiting for approval.');
      separate_(ctx, b.CreatedBy, 'You cannot approve an import that you prepared.');
      if (p.approve) commitImport_(b, ctx);
      else { need_(p, { Comment: 'Reason' }); Db_.update('ImportBatches', b, { Status: 'REJECTED', ApprovedBy: currentUser_(), ApprovedAt: nowIso_(), Comment: trim_(p.Comment) }); }
      approval_('IMPORT', b.BatchID, 'APPROVE', b.Status, trim_(p.Comment));
      audit_('import.' + (p.approve ? 'commit' : 'reject'), 'ImportBatches', b.BatchID, null, b);
      notify_(b.CreatedBy, 'IMPORT', 'Import ' + b.BatchID + ' was ' + b.Status.toLowerCase(), 'IMPORT', b.BatchID);
      return { id: b.BatchID, status: b.Status };
    } }
  };
}

function file_(blob) { return { name: blob.getName(), mime: blob.getContentType(), data: Utilities.base64Encode(blob.getBytes()) }; }
