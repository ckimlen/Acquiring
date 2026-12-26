/**
 * Microsoft Graph integration: OAuth 2.0 authorization code flow (delegated, PKCE) and Excel Online tables.
 *
 * Secrets and tokens stay in Script Properties / Script Cache and are never sent to the browser.
 * Exports are idempotent: each run reads the keys already in the Excel Table and writes only the
 * difference, so a retry after a lost response can never create duplicate rows.
 */
const GRAPH_ = 'https://graph.microsoft.com/v1.0';

const EXPORTS_ = {
  tbl_ItemMaster: { sheet: 'Items', keys: 1, cols: ['ItemCode', 'ItemName', 'Category', 'UOM', 'TrackingType', 'MinLevel#', 'Active'], rows: () => Db_.all('Items').map(i => Object.assign({}, i, { Active: i.Active ? 'Yes' : 'No' })) },
  tbl_MerchantMaster: { sheet: 'Merchants', keys: 1, cols: ['MerchantID', 'DBAName', 'BusinessName', 'MCC', 'BranchCode', 'Address', 'Status', 'KHQRStatus', 'KHQRCurrency', 'SmartPOSStatus', 'AssignedOfficer'], rows: () => Db_.all('Merchants') },
  tbl_StockTransactions: { sheet: 'Stock transactions', keys: 1, cols: ['TransactionID', 'Date@', 'Type', 'ItemCode', 'Location', 'QtyIn#', 'QtyOut#', 'ReferenceID', 'User', 'Bucket'], rows: () => Db_.all('Ledger').map(l => Object.assign({}, l, { Location: l.LocationCode })) },
  tbl_StockRequests: { sheet: 'Stock requests', keys: 2, cols: ['RequestID', 'ItemCode', 'Requester', 'MerchantID', 'QtyRequested#', 'QtyApproved#', 'QtyIssued#', 'Status'], rows: () => { Db_.load(['Requests', 'RequestLines']); return Db_.all('RequestLines').filter(l => l.QtyRequested).map(l => { const r = Db_.get('Requests', l.RequestID); return Object.assign({}, l, { Requester: r.Requester, MerchantID: r.MerchantID, Status: r.Status }); }); } },
  tbl_Visitation: { sheet: 'Visitation', keys: 1, cols: ['VisitID', 'MerchantID', 'Officer', 'VisitDate@', 'Outcome', 'FollowUpDate@', 'PlannedDate@', 'Status'], rows: () => Db_.all('Visits') },
  tbl_OfficerDaily: { sheet: 'Officer daily visits', keys: 2, cols: ['Date@', 'Officer', 'Role', 'Target#', 'Planned#', 'Completed#', 'Verified#'], rows: () => {
    const first = Db_.all('Visits').reduce((a, v) => v.PlannedDate && v.PlannedDate < a ? v.PlannedDate : a, today_()), days = [];
    for (let d = first; d <= today_(); d = addDays_(d, 1)) days.push(d);
    return officerDays_({ scope: 'ALL', email: '', branches: [] }, days, {}).filter(r => r.Target || r.Planned || r.Completed);
  } },
  tbl_MerchantCases: { sheet: 'Merchant cases', keys: 1, cols: ['CaseID', 'MerchantID', 'Category', 'SubType', 'Severity', 'ReportedDate@', 'DueDate@', 'AssignedTo', 'Status', 'EscalationLevel#', 'ResolvedDate@'], rows: () => Db_.all('Cases').map(c => Object.assign({ ResolvedDate: localDate_(c.ResolvedAt) }, c)) },
  tbl_CompetitorActivity: { sheet: 'Competitor activity', keys: 1, cols: ['RecordID', 'ObservedDate@', 'Competitor', 'OfferType', 'Offer', 'Details', 'StartDate@', 'EndDate@', 'Impact', 'BranchCode', 'MerchantID'], rows: () => {
    // The confidence label travels with the text, so existing workbooks keep their columns.
    const level = confidence_();
    return Db_.all('Competitors').map(r => { const c = level(r); return Object.assign({}, r, { Details: '[' + c[0] + c.slice(1).toLowerCase() + '] ' + r.Details }); });
  } },
  tbl_KHQRDeployment: { sheet: 'KHQR deployment', keys: 1, cols: ['DeploymentID', 'MerchantID', 'Officer', 'Date@', 'StickerQty#', 'StandeeQty#', 'Currency', 'Status', 'Type'], rows: () => Db_.all('Deployments').filter(d => d.Status !== 'DISCARDED').map(d => Object.assign({}, d, { Date: d.DeployDate, Type: d.DeployType })) },
  // Restricted fraud reviews never leave the application.
  tbl_MerchantReviews: { sheet: 'Merchant reviews', keys: 1, cols: ['ReviewID', 'MerchantID', 'Trigger', 'OpenedDate@', 'DueDate@', 'Stage', 'Officer', 'LastTransactionDate@', 'Outcome', 'EffectiveDate@'], rows: () => Db_.all('Reviews').filter(r => !r.Restricted) },
  tbl_Refunds: { sheet: 'Refund requests', keys: 1, cols: ['RefundID', 'MerchantID', 'Channel', 'Scheme', 'TransactionRef', 'TransactionDate@', 'Currency', 'OriginalAmount#', 'RefundAmount#', 'Reason', 'Status', 'RequestedDate@', 'ProcessedDate@', 'ProcessReference', 'Reconciliation'], rows: () => Db_.all('Refunds') },
  tbl_Disputes: { sheet: 'Disputes', keys: 1, cols: ['DisputeID', 'MerchantID', 'Channel', 'Scheme', 'DisputeType', 'SchemeCaseRef', 'TransactionRef', 'Currency', 'Amount#', 'ReceivedDate@', 'ResponseDue@', 'ResponseDate@', 'Status', 'Outcome', 'RecoveredAmount#', 'LossAmount#', 'Fees#', 'Liability', 'Reconciliation'], rows: () => Db_.all('Disputes') },
  tbl_InstalledVersions: { sheet: 'Installed versions', keys: 2, cols: ['Identifier', 'AppName', 'Model', 'MerchantID', 'BranchCode', 'Installed', 'Latest', 'State', 'UpdatedDate@'], rows: () => versionRows_({ scope: 'ALL', email: '', branches: [] }, {}) },
  tbl_AppUpdates: { sheet: 'SmartPOS updates', keys: 2, cols: ['BatchID', 'Identifier', 'AppName', 'FromVersion', 'ToVersion', 'BatchType', 'MerchantID', 'Status', 'Attempts#', 'Error'], rows: () => updateRows_({ scope: 'ALL', email: '', branches: [] }, {}) }
};

function xcols_(cols) { return cols.map(c => ({ h: c.replace(/[#@]$/, ''), type: /#$/.test(c) ? 'number' : /@$/.test(c) ? 'date' : 'text' })); }
/** The value Excel should hold: text, a number, or a date serial. */
function xvalue_(v, type) { return type === 'number' ? Number(v) || 0 : type === 'date' ? (v ? dateToSerial_(v) : '') : String(v === undefined ? '' : v); }
/** A leading apostrophe makes Excel store text as typed: no lost ICCID digits and no formula injection. */
function xsend_(v) { return typeof v === 'string' && v !== '' ? "'" + v : v; }

// ---------- configuration and OAuth ----------
function gprops_() { return PropertiesService.getScriptProperties().getProperties(); }
function setProps_(o) { const p = PropertiesService.getScriptProperties(); Object.keys(o).forEach(k => { if (o[k] === null) p.deleteProperty(k); else p.setProperty(k, o[k]); }); }
function graphState_(p) {
  p = p || gprops_();
  if (!p.GRAPH_TENANT || !p.GRAPH_CLIENT_ID || !p.GRAPH_CLIENT_SECRET) return 'NOT CONFIGURED';
  if (p.GRAPH_STATE === 'REAUTH') return 'REAUTHORISATION NEEDED';
  if (!p.GRAPH_REFRESH) return 'NOT CONNECTED';
  return p.GRAPH_ITEM_ID ? 'CONNECTED' : 'WORKBOOK NOT SELECTED';
}
function redirectUri_() { return 'https://script.google.com/macros/d/' + ScriptApp.getScriptId() + '/usercallback'; }
const GRAPH_SCOPES_ = ['offline_access Files.ReadWrite', 'offline_access Files.ReadWrite.All', 'offline_access Sites.ReadWrite.All', 'offline_access Files.SelectedOperations.Selected', 'offline_access Sites.Selected'];

function graphError_(status, code, message, retryAfter) {
  const e = appError_('GRAPH', 'Microsoft Graph: ' + message);
  e.status = status; e.graphCode = code; e.retryAfter = retryAfter || 0;
  e.retryable = status === 0 || status === 429 || status === 409 || status === 423 || status >= 500;
  return e;
}
function reauthError_(message) { const e = appError_('REAUTH', message); e.reauth = true; return e; }

function tokenCall_(form) {
  const p = gprops_();
  const res = UrlFetchApp.fetch('https://login.microsoftonline.com/' + encodeURIComponent(p.GRAPH_TENANT) + '/oauth2/v2.0/token', { method: 'post', muteHttpExceptions: true, payload: Object.assign({ client_id: p.GRAPH_CLIENT_ID, client_secret: p.GRAPH_CLIENT_SECRET, scope: p.GRAPH_SCOPE || GRAPH_SCOPES_[0] }, form) });
  let body = {};
  try { body = JSON.parse(res.getContentText()); } catch (e) { /* handled below */ }
  if (res.getResponseCode() !== 200) {
    const text = String(body.error_description || body.error || 'HTTP ' + res.getResponseCode()).split(/\r?\n/)[0];
    if (['invalid_grant', 'interaction_required', 'invalid_client', 'unauthorized_client', 'consent_required'].indexOf(body.error) >= 0) throw reauthError_('Microsoft sign-in must be renewed: ' + text);
    throw graphError_(res.getResponseCode(), body.error, text);
  }
  CacheService.getScriptCache().put('graph_token', body.access_token, Math.max(60, Math.min(Number(body.expires_in) - 300, 3300)));
  if (body.refresh_token) setProps_({ GRAPH_REFRESH: body.refresh_token });
  return body.access_token;
}
function token_(fresh) {
  const c = !fresh && CacheService.getScriptCache().get('graph_token');
  if (c) return c;
  const p = gprops_();
  if (!p.GRAPH_REFRESH) throw reauthError_('Connect the Microsoft account first.');
  return tokenCall_({ grant_type: 'refresh_token', refresh_token: p.GRAPH_REFRESH });
}

/** Microsoft redirects here through /usercallback. The one-time nonce ties it to an administrator's request. */
function graphCallback(request) {
  const q = (request && request.parameter) || {}, props = PropertiesService.getScriptProperties();
  const page = (ok, text) => HtmlService.createHtmlOutput('<div style="font:16px system-ui;margin:48px auto;max-width:480px"><h2>' + (ok ? 'Microsoft account connected' : 'Connection failed') + '</h2><p>' + xmlEsc_(text) + '</p></div>');
  const pending = JSON.parse(props.getProperty('GRAPH_PENDING') || 'null');
  if (!pending || !q.nonce || q.nonce !== pending.nonce || Date.now() > pending.expires) return page(false, 'This sign-in link has expired. Start again from the Excel integration page.');
  props.deleteProperty('GRAPH_PENDING');
  if (q.error || !q.code) return page(false, String(q.error_description || q.error || 'No authorisation code was returned.'));
  try {
    tokenCall_({ grant_type: 'authorization_code', code: q.code, redirect_uri: redirectUri_(), code_verifier: pending.verifier });
    setProps_({ GRAPH_STATE: null });
    CTX_ = { email: pending.user, stamp: pending.user, perms: {} };
    withTxn_(() => {
      audit_('graph.connect', 'INTEGRATION', 'graph', null, { connected: true });
      Db_.all('Jobs').filter(j => j.Status === 'QUEUED').forEach(j => Db_.update('Jobs', j, { NextAttemptAt: nowIso_() }));
    });
    return page(true, 'You can close this tab and return to the Excel integration page.');
  } catch (e) { return page(false, e.message); }
}

// ---------- HTTP ----------
/**
 * One Graph call. Throttling and safe (GET/PATCH) failures are retried with back-off here. A failed
 * POST that may have been applied is NOT repeated; the job is re-run and re-reads the table first.
 */
function graph_(method, path, body, session) {
  let refreshed = false;
  for (let attempt = 0; ; attempt++) {
    let res, status = 0;
    const opt = { method: method, muteHttpExceptions: true, contentType: 'application/json', headers: { Authorization: 'Bearer ' + token_() } };
    if (session) opt.headers['workbook-session-id'] = session;
    if (body) opt.payload = JSON.stringify(body);
    try { res = UrlFetchApp.fetch(path.indexOf('https://') === 0 ? path : GRAPH_ + path, opt); status = res.getResponseCode(); }
    catch (e) { if (method !== 'post' && attempt < 3) { Utilities.sleep(1000 * Math.pow(2, attempt)); continue; } throw graphError_(0, 'network', 'connection failed (' + e.message + ')'); }
    if (status >= 200 && status < 300) { const t = res.getContentText(); return t ? JSON.parse(t) : {}; }
    let err = {};
    try { err = JSON.parse(res.getContentText()).error || {}; } catch (e) { /* non-JSON error page */ }
    if (status === 401 && !refreshed) { refreshed = true; token_(true); continue; }
    if (status === 401) throw reauthError_('Microsoft rejected the sign-in: ' + (err.message || status));
    const h = res.getHeaders(), wait = Number(h['Retry-After'] || h['retry-after']) || 0;
    const safe = status === 429 || (method !== 'post' && status >= 500);
    if (safe && attempt < 4 && wait <= 30) { Utilities.sleep((wait || Math.pow(2, attempt)) * 1000 + Math.floor(Math.random() * 400)); continue; }
    throw graphError_(status, err.code, (err.message || 'HTTP ' + status) + ' (' + status + ')', wait);
  }
}

function book_() {
  const p = gprops_();
  if (graphState_(p) !== 'CONNECTED') { if (graphState_(p) === 'REAUTHORISATION NEEDED') throw reauthError_('Microsoft sign-in must be renewed.'); throw appError_('VALIDATION', 'Excel Online is not ready: ' + graphState_(p).toLowerCase() + '.'); }
  return '/drives/' + encodeURIComponent(p.GRAPH_DRIVE_ID) + '/items/' + encodeURIComponent(p.GRAPH_ITEM_ID) + '/workbook';
}
function withSession_(fn) {
  const base = book_(), s = graph_('post', base + '/createSession', { persistChanges: true }).id;
  try { return fn(base, s); }
  finally { try { graph_('post', base + '/closeSession', {}, s); } catch (e) { /* sessions expire on their own */ } }
}

// ---------- Excel tables ----------
function tableOrNull_(base, s, name) {
  try { return graph_('get', base + '/tables/' + encodeURIComponent(name) + '?$select=id,name', null, s); }
  catch (e) { if (e.status === 404) return null; throw e; }
}

/** Creates the worksheet and named table if missing. Safe to repeat after a partial failure. */
function ensureTable_(base, s, name, sheet, cols) {
  if (tableOrNull_(base, s, name)) return false;
  const ws = base + '/worksheets/' + encodeURIComponent(sheet), last = colLetter_(cols.length);
  try { graph_('get', ws + '?$select=id', null, s); }
  catch (e) { if (e.status !== 404) throw e; graph_('post', base + '/worksheets/add', { name: sheet }, s); }
  const existing = (graph_('get', ws + '/tables?$select=id,name', null, s).value || [])[0];
  let id = existing && existing.id;
  if (existing && (Object.keys(EXPORTS_).indexOf(existing.name) >= 0 || !/^Table\d+$/i.test(existing.name))) throw appError_('VALIDATION', 'Worksheet "' + sheet + '" already contains the table "' + existing.name + '". Rename that worksheet, then try again.');
  if (!id) {
    cols.forEach((c, i) => { const L = colLetter_(i + 1); graph_('patch', ws + "/range(address='" + L + ':' + L + "')", { numberFormat: c.type === 'number' ? 'General' : c.type === 'date' ? 'yyyy-mm-dd' : '@' }, s); });
    graph_('patch', ws + "/range(address='A1:" + last + "1')", { values: [cols.map(c => c.h)] }, s);
    id = graph_('post', base + '/tables/add', { address: "'" + sheet.replace(/'/g, "''") + "'!A1:" + last + '1', hasHeaders: true }, s).id;
  }
  graph_('patch', base + '/tables/' + encodeURIComponent(id), { name: name }, s);
  return true;
}

function tableRows_(base, s, name) {
  const out = [], size = 1000, path = base + '/tables/' + encodeURIComponent(name);
  const columns = (graph_('get', path + '/columns?$select=name', null, s).value || []).map(c => c.name);
  for (let skip = 0; ; skip += size) {
    const page = graph_('get', path + '/rows?$top=' + size + '&$skip=' + skip, null, s).value || [];
    page.forEach((r, i) => out.push({ index: skip + i, values: r.values[0] }));
    if (page.length < size) return { columns: columns, rows: out };
  }
}
function readExcelTable_(name) {
  return withSession_((base, s) => {
    check_(tableOrNull_(base, s, name), 'The workbook has no Excel Table named "' + name + '". Use "Prepare workbook" on the Excel integration page first.');
    return tableRows_(base, s, name);
  });
}

/** Compares application rows with the Excel Table by key. */
function diffTable_(def, excel) {
  const cols = xcols_(def.cols), key = v => v.slice(0, def.keys).map(String).join('|');
  check_(excel.columns.slice(0, cols.length).join('|') === cols.map(c => c.h).join('|'), 'The Excel table headers were changed. Expected: ' + cols.map(c => c.h).join(', ') + '.');
  const extra = excel.columns.length - cols.length;
  const found = {}, blank = [], d = { source: 0, change: [], add: [], same: 0, unknown: 0 };
  excel.rows.forEach(r => {
    const k = key(r.values);
    if (r.values.slice(0, cols.length).every(v => v === '')) blank.push(r.index);
    else if (found[k]) d.unknown++;
    else found[k] = r;
  });
  def.rows().forEach(o => {
    d.source++;
    const want = cols.map(c => xvalue_(o[c.h], c.type)), k = key(want), have = found[k];
    delete found[k];
    if (have) {
      if (want.every((v, i) => String(v) === String(have.values[i]))) d.same++; else d.change.push({ index: have.index, values: want });
    } else if (blank.length) d.change.push({ index: blank.shift(), values: want, isNew: true });
    else d.add.push(want.concat(new Array(Math.max(extra, 0)).fill('')));
  });
  d.unknown += Object.keys(found).length;
  d.change.sort((a, b) => a.index - b.index);
  return d;
}

function exportTable_(name, count, deadline) {
  const def = EXPORTS_[name], cols = xcols_(def.cols);
  withSession_((base, s) => {
    ensureTable_(base, s, name, def.sheet, cols);
    const d = diffTable_(def, tableRows_(base, s, name)), path = base + '/tables/' + encodeURIComponent(name);
    Object.assign(count, { RowsSource: d.source, RowsUnchanged: d.same, RowsUnknown: d.unknown, RowsPending: d.change.length + d.add.length, RowsAdded: 0, RowsUpdated: 0 });
    const inTime = () => { if (Date.now() > deadline) throw graphError_(0, 'time', 'the run reached its time limit and will continue in the next run'); };
    if (d.change.length) {
      // The body address comes from the table itself, so moving the table in the sheet is safe.
      const a = graph_('get', path + '/dataBodyRange?$select=address', null, s).address.match(/^(.*)!\$?([A-Z]+)\$?(\d+)/);
      const sheet = a[1].replace(/^'|'$/g, '').replace(/''/g, "'"), c0 = a[2].split('').reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0), r0 = Number(a[3]);
      for (let i = 0; i < d.change.length;) {
        inTime();
        let j = i + 1;
        while (j < d.change.length && j - i < 500 && d.change[j].index === d.change[j - 1].index + 1) j++;
        const run = d.change.slice(i, j), top = r0 + run[0].index;
        graph_('patch', base + '/worksheets/' + encodeURIComponent(sheet) + "/range(address='" + colLetter_(c0) + top + ':' + colLetter_(c0 + cols.length - 1) + (top + run.length - 1) + "')", { values: run.map(r => r.values.map(xsend_)) }, s);
        const fresh = run.filter(r => r.isNew).length;
        count.RowsAdded += fresh; count.RowsUpdated += run.length - fresh; count.RowsPending -= run.length;
        i = j;
      }
    }
    for (let i = 0; i < d.add.length; i += 500) {
      inTime();
      const part = d.add.slice(i, i + 500);
      graph_('post', path + '/rows', { index: null, values: part.map(r => r.map(xsend_)) }, s);
      count.RowsAdded += part.length; count.RowsPending -= part.length;
    }
  });
}

// ---------- job queue ----------
function enqueue_(tables, trigger) {
  const open = Db_.all('Jobs').filter(j => j.Status === 'QUEUED');
  return tables.map(t => {
    const j = open.find(x => x.TableName === t);
    if (j) { Db_.update('Jobs', j, { NextAttemptAt: nowIso_() }); return j.JobID; }
    return Db_.insert('Jobs', { JobID: nextId_('JOB'), Direction: 'EXPORT', TableName: t, Status: 'QUEUED', NextAttemptAt: nowIso_(), Trigger: trigger }).JobID;
  });
}

function claimJob_() {
  const now = nowIso_(), stale = new Date(Date.now() - 10 * 60000).toISOString(), jobs = Db_.all('Jobs');
  jobs.filter(j => j.Status === 'RUNNING' && j.StartedAt < stale).forEach(j => Db_.update('Jobs', j, { Status: 'QUEUED', NextAttemptAt: now, Error: 'The previous run stopped unexpectedly.' }));
  const busy = jobs.filter(j => j.Status === 'RUNNING').map(j => j.TableName);
  const j = jobs.find(x => x.Status === 'QUEUED' && x.NextAttemptAt <= now && busy.indexOf(x.TableName) < 0);
  if (!j) return null;
  Db_.update('Jobs', j, { Status: 'RUNNING', StartedAt: now, EndedAt: '', Attempts: j.Attempts + 1 });
  return { id: j.JobID, table: j.TableName, attempts: j.Attempts };
}

function runJobs_(deadline) {
  const done = [];
  while (Date.now() < deadline - 30000) {
    const job = withTxn_(claimJob_);
    if (!job) break;
    const count = {};
    let error = null;
    try { exportTable_(job.table, count, deadline); } catch (e) { error = e; if (!e.isApp) console.error(job.table + ': ' + (e.stack || e)); }
    if (error && error.reauth) setProps_({ GRAPH_STATE: 'REAUTH' });
    withTxn_(() => {
      const j = Db_.must('Jobs', job.id), f = Object.assign({ EndedAt: nowIso_(), Error: '' }, count);
      if (!error) f.Status = 'SUCCESS';
      else {
        const wait = Math.max(error.retryAfter || 0, Math.min(Math.pow(2, job.attempts) * 60, 3600));
        const more = error.reauth || error.graphCode === 'time' || (error.retryable !== false && error.code !== 'VALIDATION' && job.attempts < setting_('JOB_MAX_ATTEMPTS'));
        Object.assign(f, { Status: more ? 'QUEUED' : 'FAILED', NextAttemptAt: new Date(Date.now() + wait * 1000).toISOString(), Error: String(error.message).slice(0, 500) });
        if (error.reauth || error.graphCode === 'time') f.Attempts = Math.max(job.attempts - 1, 0);
        if (error.reauth) notify_(usersWith_('integration.manage'), 'INTEGRATION', 'Excel Online needs to be reauthorised', 'INTEGRATION', job.id);
        else if (!more) notify_(usersWith_('integration.manage'), 'INTEGRATION', 'Excel export of ' + job.table + ' failed', 'INTEGRATION', job.id);
      }
      Db_.update('Jobs', j, f);
      done.push({ id: job.id, table: job.table, status: f.Status, error: f.Error });
    });
    if (error && error.reauth) break;
  }
  return done;
}

function runScheduledSync_() {
  if (graphState_() !== 'CONNECTED') return;
  Db_.reset();
  if (!setting_('EXCEL_SYNC_ENABLED')) return;
  const props = PropertiesService.getScriptProperties(), last = Number(props.getProperty('LAST_SYNC_AT')) || 0;
  if (Date.now() - last >= setting_('EXCEL_SYNC_MINUTES') * 60000 - 30000) {
    withTxn_(() => enqueue_(Object.keys(EXPORTS_), 'Schedule'));
    props.setProperty('LAST_SYNC_AT', String(Date.now()));
  }
  runJobs_(Date.now() + 270000);
}

function graphRoutes_() {
  const admin = 'integration.manage';
  const audited = (action, detail) => withTxn_(() => audit_(action, 'INTEGRATION', 'graph', null, detail));
  return {
    'excel.status': { perm: admin, fn: () => {
      const p = gprops_(), jobs = newest_(Db_.all('Jobs')), ok = jobs.find(j => j.Status === 'SUCCESS');
      return {
        state: graphState_(p), tenant: p.GRAPH_TENANT || '', clientId: p.GRAPH_CLIENT_ID || '', hasSecret: !!p.GRAPH_CLIENT_SECRET, scope: p.GRAPH_SCOPE || GRAPH_SCOPES_[0], scopes: GRAPH_SCOPES_, workbook: p.GRAPH_WORKBOOK_NAME || '', workbookUrl: p.GRAPH_WORKBOOK_URL || '', redirectUri: redirectUri_(),
        tables: Object.keys(EXPORTS_), auto: setting_('EXCEL_SYNC_ENABLED'), lastSuccess: ok ? ok.EndedAt : '', queued: jobs.filter(j => j.Status === 'QUEUED').length, failed: jobs.filter(j => j.Status === 'FAILED').length, jobs: jobs.slice(0, 40)
      };
    } },
    'excel.config': { perm: admin, fn: p => {
      need_(p, { tenant: 'Directory (tenant) ID', clientId: 'Application (client) ID' });
      check_(/^[a-z0-9.-]{3,100}$/i.test(trim_(p.tenant)), 'The tenant ID is not valid.');
      check_(/^[0-9a-f-]{36}$/i.test(trim_(p.clientId)), 'The client ID should look like 00000000-0000-0000-0000-000000000000.');
      check_(GRAPH_SCOPES_.indexOf(p.scope) >= 0, 'Choose a permission from the list.');
      const old = gprops_();
      check_(trim_(p.secret) || old.GRAPH_CLIENT_SECRET, 'Client secret is required.');
      const o = { GRAPH_TENANT: trim_(p.tenant), GRAPH_CLIENT_ID: trim_(p.clientId), GRAPH_SCOPE: p.scope };
      if (trim_(p.secret)) o.GRAPH_CLIENT_SECRET = trim_(p.secret);
      if (old.GRAPH_TENANT !== o.GRAPH_TENANT || old.GRAPH_CLIENT_ID !== o.GRAPH_CLIENT_ID || (old.GRAPH_SCOPE && old.GRAPH_SCOPE !== o.GRAPH_SCOPE)) { o.GRAPH_REFRESH = null; CacheService.getScriptCache().remove('graph_token'); }
      setProps_(o);
      audited('graph.config', { tenant: o.GRAPH_TENANT, clientId: o.GRAPH_CLIENT_ID, scope: o.GRAPH_SCOPE, secretChanged: !!trim_(p.secret) });
    } },
    'excel.authUrl': { perm: admin, fn: (p, ctx) => {
      const g = gprops_();
      check_(graphState_(g) !== 'NOT CONFIGURED', 'Save the Microsoft Entra application details first.');
      const nonce = Utilities.getUuid(), verifier = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
      const challenge = Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, verifier)).replace(/=+$/, '');
      setProps_({ GRAPH_PENDING: JSON.stringify({ nonce: nonce, verifier: verifier, user: ctx.email, expires: Date.now() + 15 * 60000 }) });
      const state = ScriptApp.newStateToken().withMethod('graphCallback').withArgument('nonce', nonce).withTimeout(900).createToken();
      const q = { client_id: g.GRAPH_CLIENT_ID, response_type: 'code', redirect_uri: redirectUri_(), response_mode: 'query', scope: g.GRAPH_SCOPE, state: state, code_challenge: challenge, code_challenge_method: 'S256', prompt: 'select_account' };
      return { url: 'https://login.microsoftonline.com/' + encodeURIComponent(g.GRAPH_TENANT) + '/oauth2/v2.0/authorize?' + Object.keys(q).map(k => k + '=' + encodeURIComponent(q[k])).join('&') };
    } },
    'excel.workbook': { perm: admin, fn: p => {
      need_(p, { location: 'Workbook link or path' });
      const loc = trim_(p.location);
      const item = graph_('get', /^https:\/\//i.test(loc)
        ? '/shares/u!' + Utilities.base64EncodeWebSafe(loc).replace(/=+$/, '') + '/driveItem?$select=id,name,webUrl,parentReference'
        : '/me/drive/root:/' + loc.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/') + '?$select=id,name,webUrl,parentReference');
      check_(/\.xlsx$/i.test(item.name), 'Choose an .xlsx workbook. "' + item.name + '" is not supported.');
      setProps_({ GRAPH_DRIVE_ID: item.parentReference.driveId, GRAPH_ITEM_ID: item.id, GRAPH_WORKBOOK_NAME: item.name, GRAPH_WORKBOOK_URL: item.webUrl });
      audited('graph.workbook', { name: item.name });
      return { name: item.name };
    } },
    'excel.prepare': { perm: admin, fn: () => {
      const made = withSession_((base, s) => {
        const out = [];
        Object.keys(EXPORTS_).forEach(t => { if (ensureTable_(base, s, t, EXPORTS_[t].sheet, xcols_(EXPORTS_[t].cols))) out.push(t); });
        Object.keys(IMPORTS_).forEach(k => {
          const d = IMPORTS_[k], cols = d.required.concat(d.optional).map(h => ({ h: h, type: h === 'Quantity' || h === 'MinLevel' ? 'number' : h === 'AsOfDate' ? 'date' : 'text' }));
          if (ensureTable_(base, s, d.staging, 'Import - ' + d.label, cols)) out.push(d.staging);
        });
        return out;
      });
      audited('graph.prepare', { created: made });
      return { created: made };
    } },
    'excel.sync': { perm: admin, fn: p => {
      const tables = p.table ? [p.table] : Object.keys(EXPORTS_);
      tables.forEach(t => check_(EXPORTS_[t], 'Unknown table ' + t));
      book_();
      withTxn_(() => { enqueue_(tables, 'Manual'); audit_('excel.sync', 'INTEGRATION', tables.join(', '), null, { manual: true }); });
      return runJobs_(Date.now() + 240000);
    } },
    'excel.retry': { perm: admin, write: true, fn: p => {
      const j = Db_.must('Jobs', p.id, 'Job');
      check_(j.Status === 'FAILED', 'Only failed jobs can be queued again.');
      Db_.update('Jobs', j, { Status: 'QUEUED', Attempts: 0, NextAttemptAt: nowIso_() });
      audit_('excel.retry', 'Jobs', j.JobID, null, { table: j.TableName });
    } },
    'excel.reconcile': { perm: admin, fn: () => withSession_((base, s) => Object.keys(EXPORTS_).map(t => {
      if (!tableOrNull_(base, s, t)) return { table: t, source: EXPORTS_[t].rows().length, matched: 0, different: 0, missing: EXPORTS_[t].rows().length, unknown: 0, note: 'Table not created yet' };
      try { const d = diffTable_(EXPORTS_[t], tableRows_(base, s, t)), fresh = d.change.filter(c => c.isNew).length; return { table: t, source: d.source, matched: d.same, different: d.change.length - fresh, missing: d.add.length + fresh, unknown: d.unknown, note: '' }; }
      catch (e) { if (e.code !== 'VALIDATION') throw e; return { table: t, source: EXPORTS_[t].rows().length, matched: 0, different: 0, missing: 0, unknown: 0, note: e.message }; }
    })) },
    'excel.disconnect': { perm: admin, fn: () => {
      setProps_({ GRAPH_REFRESH: null, GRAPH_STATE: null });
      CacheService.getScriptCache().remove('graph_token');
      audited('graph.disconnect', {});
    } }
  };
}
