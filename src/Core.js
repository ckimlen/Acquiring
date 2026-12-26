/** Web entry points, authentication, authorisation, audit and notifications. */

let CTX_ = null;

function doGet() {
  const t = HtmlService.createTemplateFromFile('Index');
  return t.evaluate().setTitle('ABC Bank | Acquiring Stock & Merchant Management')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

function include_(name) { return HtmlService.createHtmlOutputFromFile(name).getContent(); }

/**
 * The only function the browser calls. Every other function ends in "_" (private to the server)
 * or is a trigger/callback that checks its own caller.
 * Routes: { perm: permission or list (any of), write: runs in a transaction, fn(payload, ctx) }
 */
function api(action, payloadJson, opId) {
  let ctx = null;
  try {
    const payload = JSON.parse(payloadJson || '{}');
    if (action === 'system.boot') return ok_(boot_(payload));
    if (action === 'system.install') return ok_(install_(payload));
    upgrade_();
    Db_.reset();
    ctx = authenticate_(payload._actAs);
    const route = Object.prototype.hasOwnProperty.call(routes_(), action) ? routes_()[action] : null;
    if (!route) throw appError_('NOT_FOUND', 'Unknown action: ' + action);
    if (route.perm && ![].concat(route.perm).some(p => ctx.perms[p])) throw appError_('DENIED', 'You do not have permission to do this.');
    if (!route.write) return ok_(route.fn(payload, ctx));

    const cache = CacheService.getScriptCache();
    const opKey = opId ? 'op:' + ctx.email + ':' + String(opId).slice(0, 80) : null;
    return withTxn_(() => {
      // A repeated click or a browser retry returns the first result instead of posting twice.
      const done = opKey && cache.get(opKey);
      if (done) return done;
      const out = ok_(route.fn(payload, ctx));
      if (opKey) { Db_.commit(); if (out.length < 90000) cache.put(opKey, out, 600); }
      return out;
    });
  } catch (e) {
    if (e.code === 'DENIED') logDenied_(ctx, action, e.message);
    if (!e.isApp) console.error(action + ': ' + (e.stack || e));
    return JSON.stringify({ ok: false, code: e.code || 'ERROR', message: e.isApp ? e.message : 'Something went wrong: ' + e.message });
  }
}

function ok_(data) { return JSON.stringify({ ok: true, data: data === undefined ? null : data }); }

let routeCache_ = null;
function routes_() {
  if (!routeCache_) routeCache_ = Object.assign({}, coreRoutes_(), masterRoutes_(), stockRoutes_(), requestRoutes_(), merchantRoutes_(), fieldRoutes_(), lifecycleRoutes_(), paymentRoutes_(), releaseRoutes_(), boardRoutes_(), importRoutes_(), graphRoutes_(), reportRoutes_());
  return routeCache_;
}

function appError_(code, message) { const e = new Error(message); e.code = code; e.isApp = true; return e; }
/** While an import row is being validated, COLLECT_ gathers every problem instead of stopping at the first. */
let COLLECT_ = null;
function check_(cond, message) {
  if (cond) return;
  if (COLLECT_) { COLLECT_.push(message); return; }
  throw appError_('VALIDATION', message);
}
function need_(p, fields) {
  Object.keys(fields).forEach(k => check_(p[k] !== undefined && p[k] !== null && String(p[k]).trim() !== '', fields[k] + ' is required.'));
}

// ---------- identity ----------
function activeEmail_() { return String(Session.getActiveUser().getEmail() || '').toLowerCase(); }
function isOwner_() { const a = activeEmail_(); return !!a && a === String(Session.getEffectiveUser().getEmail() || '').toLowerCase(); }
function currentUser_() { return CTX_ ? CTX_.stamp : 'system'; }

function authenticate_(actAs) {
  CTX_ = null;
  const real = activeEmail_();
  if (!real) throw appError_('AUTH', 'Your Google account could not be identified. Sign in with an account in the same Google Workspace organisation as this application.');
  Db_.load(['Users', 'Roles', 'Settings']);
  const domain = String(setting_('ALLOWED_DOMAIN') || '').toLowerCase().replace(/^@/, '');
  if (domain && real.split('@')[1] !== domain && !isOwner_()) throw appError_('AUTH', 'Your email domain is not permitted.');
  let email = real;
  if (actAs && String(actAs).toLowerCase() !== real) {
    if (!setting_('UAT_MODE') || !isOwner_()) throw appError_('DENIED', 'Acting as another user is only available to the owner in UAT mode.');
    email = String(actAs).toLowerCase();
  }
  const user = Db_.get('Users', email);
  if (!user || !user.Active) throw appError_('AUTH', email + ' is not an active user of this system. Ask an administrator for access.');
  const role = Db_.get('Roles', user.Role);
  const perms = {};
  String(role ? role.Permissions : '').split(',').filter(Boolean).forEach(p => { perms[p] = true; });
  CTX_ = {
    email: email, name: user.Name, role: user.Role, perms: perms, scope: user.Scope || 'OWN',
    branches: csv_(user.Branches), locations: csv_(user.Locations),
    stamp: email === real ? email : email + ' (UAT: ' + real + ')'
  };
  return CTX_;
}

/** Maker-checker: the person who made the record may not approve it. */
function separate_(ctx, makers, message) {
  if (!setting_('ENFORCE_SOD')) return;
  if ([].concat(makers).filter(Boolean).some(m => plainEmail_(m) === ctx.email)) throw appError_('DENIED', message);
}
function plainEmail_(stamp) { return String(stamp).split(' (UAT:')[0]; }

function canLocation_(ctx, code) { return !ctx.locations.length || ctx.locations.indexOf(code) >= 0; }
function needLocation_(ctx, code) {
  const loc = Db_.must('Locations', code, 'Location');
  check_(loc.Active, 'Location ' + code + ' is inactive.');
  if (!canLocation_(ctx, code)) throw appError_('DENIED', 'You do not have access to location ' + code + '.');
  return loc;
}
function canMerchant_(ctx, m) {
  if (!m) return false;
  if (ctx.scope === 'ALL') return true;
  if (ctx.scope === 'BRANCH') return ctx.branches.indexOf(m.BranchCode) >= 0;
  return m.AssignedOfficer === ctx.email;
}
function needMerchant_(ctx, id) {
  const m = Db_.must('Merchants', id, 'Merchant');
  if (!canMerchant_(ctx, m)) throw appError_('DENIED', 'Merchant ' + id + ' is outside your portfolio.');
  return m;
}
/** Whether a record belonging to `owner` (and optionally a merchant) is visible to this user. */
function canRecord_(ctx, owner, merchantId) {
  if (ctx.scope === 'ALL' || plainEmail_(owner) === ctx.email) return true;
  if (ctx.scope === 'OWN') return false;
  if (merchantId) return canMerchant_(ctx, Db_.get('Merchants', merchantId));
  const u = Db_.get('Users', plainEmail_(owner));
  return !!u && csv_(u.Branches).some(b => ctx.branches.indexOf(b) >= 0);
}

// ---------- settings ----------
function setting_(key) {
  const def = DEFAULT_SETTINGS_[key], row = Db_.get('Settings', key);
  if (!row) return def[0];
  return def[2] === 'bool' ? row.Value === 'true' : def[2] === 'number' ? Number(row.Value) : row.Value;
}

// ---------- audit and notifications ----------
function audit_(action, type, id, before, after, result) {
  const s = v => { const t = v ? JSON.stringify(v) : ''; return t.length > 8000 ? t.slice(0, 8000) + '...' : t; };
  Db_.insert('AuditLog', { AuditID: Utilities.getUuid(), At: nowIso_(), User: currentUser_(), Action: action, EntityType: type, EntityID: id, Before: s(before), After: s(after), Result: result || 'OK' });
}
function logDenied_(ctx, action, message) {
  try { withTxn_(() => audit_(action, 'SECURITY', ctx ? ctx.email : activeEmail_(), null, { message: message }, 'DENIED')); }
  catch (e) { console.error('Could not log denied action: ' + e); }
}
function approval_(refType, refId, step, decision, comments) {
  Db_.insert('Approvals', { ApprovalID: Utilities.getUuid(), RefType: refType, RefID: refId, Step: step, Decision: decision, By: currentUser_(), At: nowIso_(), Comments: comments || '' });
}

function usersWith_(perm) {
  const roles = {};
  Db_.all('Roles').forEach(r => { roles[r.Role] = r.Permissions.split(',').indexOf(perm) >= 0; });
  return Db_.all('Users').filter(u => u.Active && roles[u.Role]).map(u => u.Email);
}
function notify_(emails, type, title, refType, refId) {
  const seen = {};
  [].concat(emails).map(plainEmail_).filter(e => e && e !== (CTX_ && CTX_.email) && !seen[e] && (seen[e] = true)).forEach(e => {
    Db_.insert('Notifications', { NotificationID: Utilities.getUuid(), At: nowIso_(), Email: e, Type: type, Title: title, RefType: refType || '', RefID: refId || '', ReadAt: '' });
    if (setting_('EMAIL_NOTIFICATIONS')) {
      try { MailApp.sendEmail(e, '[Acquiring] ' + title, title + (refId ? '\nReference: ' + refId : '') + '\n\nOpen the system: ' + ScriptApp.getService().getUrl()); }
      catch (err) { console.error('Email failed: ' + err); }
    }
  });
}

// ---------- helpers ----------
function nowIso_() { return new Date().toISOString(); }
function today_() { return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd'); }
function localDate_(iso) { return iso ? Utilities.formatDate(new Date(iso), Session.getScriptTimeZone(), 'yyyy-MM-dd') : ''; }
function csv_(s) { return String(s || '').split(',').map(x => x.trim()).filter(Boolean); }
function trim_(v) { return v === undefined || v === null ? '' : String(v).trim(); }
function date_(v, label, required) {
  const s = trim_(v);
  if (!s && !required) return '';
  const d = new Date(s + 'T00:00:00Z');
  check_(/^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(d) && d.toISOString().slice(0, 10) === s, label + ' must be a valid date (YYYY-MM-DD).');
  return s;
}
function qty_(v, label, allowZero) {
  const n = Number(v);
  check_(v !== '' && v !== null && Number.isInteger(n) && (allowZero ? n >= 0 : n > 0), (label || 'Quantity') + ' must be a ' + (allowZero ? 'whole number, 0 or more.' : 'whole number greater than 0.'));
  return n;
}
function enum_(v, name, label) {
  const s = trim_(v).toUpperCase();
  check_(ENUMS_[name].indexOf(s) >= 0, label + ' must be one of: ' + ENUMS_[name].join(', ') + '.');
  return s;
}
function pick_(o, keys) { const r = {}; keys.forEach(k => { r[k] = o[k]; }); return r; }
function group_(rows, key) { const g = {}; rows.forEach(r => { (g[r[key]] = g[r[key]] || []).push(r); }); return g; }
function sum_(rows, f) { return rows.reduce((t, r) => t + (typeof f === 'function' ? f(r) : r[f]), 0); }

/** Search + newest first + paging for list screens. */
function page_(rows, p, searchCols) {
  const q = trim_(p.q).toLowerCase();
  if (q) rows = rows.filter(r => searchCols.some(c => String(r[c] || '').toLowerCase().indexOf(q) >= 0));
  const size = Math.min(Number(p.size) || 50, 200), page = Math.max(Number(p.page) || 0, 0);
  return { total: rows.length, page: page, size: size, rows: rows.slice(page * size, (page + 1) * size) };
}
function newest_(rows) { return rows.slice().reverse(); }

// ---------- boot ----------
function boot_(p) {
  if (!PropertiesService.getScriptProperties().getProperty('DB_ID')) return { needsSetup: true, isOwner: isOwner_(), email: activeEmail_() };
  upgrade_();
  Db_.reset();
  const ctx = authenticate_(p._actAs);
  Db_.load(['Items', 'Locations', 'Lookups', 'Notifications']);
  const lookups = {};
  Db_.all('Lookups').filter(l => l.Active).forEach(l => (lookups[l.Type] = lookups[l.Type] || []).push(l.Code === l.Name ? l.Name : { v: l.Code, t: l.Code + ' - ' + l.Name }));
  const uat = setting_('UAT_MODE') && isOwner_();
  return {
    user: { email: ctx.email, name: ctx.name, role: ctx.role, roleName: (Db_.get('Roles', ctx.role) || {}).Name, scope: ctx.scope },
    perms: Object.keys(ctx.perms), today: today_(), enums: ENUMS_, lookups: lookups,
    items: Db_.all('Items').map(i => pick_(i, ['ItemCode', 'ItemName', 'Category', 'UOM', 'TrackingType', 'KHQRMaterial', 'Active'])),
    locations: Db_.all('Locations').filter(l => canLocation_(ctx, l.LocationCode)).map(l => pick_(l, ['LocationCode', 'LocationName', 'Type', 'BranchCode', 'Active'])),
    allLocations: Db_.all('Locations').filter(l => l.Active).map(l => pick_(l, ['LocationCode', 'LocationName'])),
    officers: Db_.all('Users').filter(u => u.Active && ['MSO', 'SRO', 'KHQR', 'SUPERVISOR'].indexOf(u.Role) >= 0).map(u => ({ v: u.Email, t: u.Name })),
    unread: Db_.all('Notifications').filter(n => n.Email === ctx.email && !n.ReadAt).length,
    uat: uat, uatUsers: uat ? Db_.all('Users').filter(u => u.Active).map(u => ({ v: u.Email, t: u.Name + ' - ' + u.Role })) : []
  };
}

// ---------- notifications and attachments ----------
const ATTACH_TYPES_ = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'];

function needRef_(ctx, type, id, writing) {
  const deny = () => { throw appError_('DENIED', 'You do not have access to this record.'); };
  if (type === 'REQUEST') { const r = Db_.must('Requests', id, 'Request'); if (!canRecord_(ctx, r.Requester, r.MerchantID)) deny(); }
  else if (type === 'VISIT') { const r = Db_.must('Visits', id, 'Visit'); if (!canRecord_(ctx, r.Officer, r.MerchantID)) deny(); }
  else if (type === 'DEPLOYMENT') {
    const r = Db_.must('Deployments', id, 'Deployment');
    if (!canRecord_(ctx, r.Officer, r.MerchantID)) deny();
    check_(!writing || r.Status !== 'VERIFIED', 'A verified deployment can no longer be changed.');
  }
  else if (type === 'CASE') { const r = needCase_(ctx, id); check_(!writing || r.Status !== 'CLOSED', 'A closed case can no longer be changed.'); }
  else if (type === 'COMPETITOR') { if (!canCompetitor_(ctx, Db_.must('Competitors', id, 'Competitor record'))) deny(); }
  else if (type === 'TELEGRAM') needTelegram_(ctx, id);
  else if (type === 'REVIEW') { const r = needReview_(ctx, id); check_(!writing || r.Stage !== 'CLOSED', 'A closed review can no longer be changed.'); }
  else if (type === 'REFUND' || type === 'DISPUTE') {
    if (!seesPayments_(ctx)) deny();
    const r = needPay_(ctx, type === 'REFUND' ? 'Refunds' : 'Disputes', id, 'Record');
    check_(!writing || (type === 'REFUND' ? ['REJECTED', 'CANCELLED', 'FAILED'] : ['CLOSED']).indexOf(r.Status) < 0, 'This record is closed and can no longer be changed.');
  }
  else if (type === 'RELEASE') { if (!['app.view', 'app.manage', 'app.test', 'app.approve'].slice(writing ? 1 : 0).some(x => ctx.perms[x])) deny(); Db_.must('Releases', id, 'Release'); }
  else if (type === 'DOC') { const r = Db_.must('StockDocs', id, 'Document'); if (!canDoc_(ctx, r)) deny(); }
  else throw appError_('VALIDATION', 'Unknown record type.');
}

/** Someone who reported a restricted review sees only the files they added themselves. */
function canFile_(ctx, a) { return a.RefType !== 'REVIEW' || plainEmail_(a.UploadedBy) === ctx.email || fullReview_(ctx, Db_.must('Reviews', a.RefID)); }

function coreRoutes_() {
  return {
    'notification.list': { fn: (p, ctx) => newest_(Db_.all('Notifications').filter(n => n.Email === ctx.email)).slice(0, 60) },
    'notification.read': { write: true, fn: (p, ctx) => {
      Db_.all('Notifications').filter(n => n.Email === ctx.email && !n.ReadAt && (!p.id || n.NotificationID === p.id)).forEach(n => Db_.update('Notifications', n, { ReadAt: nowIso_() }));
    } },
    'attachment.list': { fn: (p, ctx) => {
      needRef_(ctx, p.refType, p.refId);
      return Db_.all('Attachments').filter(a => a.RefType === p.refType && a.RefID === p.refId && canFile_(ctx, a)).map(a => pick_(a, ['AttachmentID', 'Category', 'FileName', 'Size', 'Url', 'UploadedBy', 'UploadedAt']));
    } },
    // Uploads happen outside the transaction lock so a slow file never blocks stock posting.
    'attachment.add': { fn: (p, ctx) => {
      needRef_(ctx, p.refType, p.refId, true);
      let file = { id: '', size: 0 };
      if (p.url) check_(/^https:\/\/\S+$/i.test(p.url), 'The link must start with https://');
      else {
        need_(p, { name: 'File name', data: 'File' });
        check_(ATTACH_TYPES_.indexOf(p.mime) >= 0, 'Only PDF, JPG, PNG, WEBP, XLSX and DOCX files can be attached.');
        const bytes = Utilities.base64Decode(p.data);
        check_(bytes.length <= 10 * 1024 * 1024, 'Files must be 10 MB or smaller.');
        const folder = PropertiesService.getScriptProperties().getProperty('ATTACH_FOLDER_ID');
        file = { id: Drive.Files.create({ name: p.refId + ' - ' + p.name, parents: [folder] }, Utilities.newBlob(bytes, p.mime, p.name)).id, size: bytes.length };
      }
      withTxn_(() => {
        needRef_(ctx, p.refType, p.refId, true);
        const a = Db_.insert('Attachments', { AttachmentID: nextId_('ATT'), RefType: p.refType, RefID: p.refId, Category: p.category || 'Other', FileName: p.name || p.url, MimeType: p.mime || '', Size: file.size, DriveFileID: file.id, Url: p.url || '', UploadedBy: currentUser_(), UploadedAt: nowIso_() });
        audit_('attachment.add', p.refType, p.refId, null, pick_(a, ['AttachmentID', 'FileName', 'Category']));
      });
    } },
    'attachment.get': { fn: (p, ctx) => {
      const a = Db_.must('Attachments', p.id, 'Attachment');
      needRef_(ctx, a.RefType, a.RefID);
      if (!canFile_(ctx, a)) throw appError_('DENIED', 'You do not have access to this file.');
      const res = UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' + a.DriveFileID + '?alt=media', { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true });
      check_(res.getResponseCode() === 200, 'The file could not be opened from Google Drive.');
      return { name: a.FileName, mime: a.MimeType, data: Utilities.base64Encode(res.getBlob().getBytes()) };
    } }
  };
}
