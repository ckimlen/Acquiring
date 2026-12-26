/**
 * SmartPOS application versions: register, UAT, pilot, approval, batches, results and rollback.
 * This records what the terminal management system (TMS) does. It never sends a package to a terminal.
 */
const LIVE_BATCH_ = ['PLANNED', 'IN PROGRESS'];

function versionOf_(assetId, app) { const r = Db_.get('TerminalApps', assetId + '|' + app); return r ? r.Version : ''; }
function setVersion_(assetId, app, version, date, ref) {
  const id = assetId + '|' + app, f = { KeyID: id, AssetID: assetId, AppName: app, Version: version, UpdatedDate: date, Reference: ref }, old = Db_.get('TerminalApps', id);
  if (old) Db_.update('TerminalApps', old, f); else Db_.insert('TerminalApps', f);
}
function releaseOf_(app, version) { return Db_.all('Releases').find(r => r.AppName === app && r.Version === version); }
function batchStats_(batchId) {
  const l = Db_.all('BatchTerminals').filter(x => x.BatchID === batchId), n = s => l.filter(x => x.Status === s).length, ok = n('SUCCESS'), bad = n('FAILED');
  return { Total: l.length, Success: ok, Failed: bad, Pending: n('PENDING'), Skipped: n('SKIPPED'), SuccessPct: ok + bad ? Math.round(ok / (ok + bad) * 1000) / 10 : '' };
}

function saveRelease_(p, ctx) {
  need_(p, { AppName: 'Application', Version: 'Version', VersionCode: 'Version code', ReleaseDate: 'Release date', Notes: 'Release notes', PackageRef: 'Package reference in the terminal system' });
  const known = Db_.all('Releases').find(r => r.AppName.toLowerCase() === trim_(p.AppName).toLowerCase()), app = known ? known.AppName : trim_(p.AppName), version = trim_(p.Version), code = qty_(p.VersionCode, 'Version code'), models = csv_(p.Models);
  check_(app.indexOf('|') < 0, 'The application name cannot contain |.');
  check_(/^[0-9A-Za-z][0-9A-Za-z._-]{0,29}$/.test(version), 'Version may only contain letters, numbers, dot, dash and underscore.');
  check_(models.length, 'Choose at least one supported terminal model.');
  models.forEach(m => check_(Db_.must('Items', m, 'Terminal model').TrackingType === 'SERIAL', m + ' is not a terminal.'));
  const old = p.ReleaseID ? Db_.must('Releases', p.ReleaseID, 'Release') : null;
  if (old) check_(old.Status === 'DRAFT', 'Only a draft release can be changed.');
  check_(!Db_.all('Releases').some(r => r !== old && r.AppName === app && (r.Version === version || r.VersionCode === code)), 'This version or version code is already registered for ' + app + '.');
  if (p.RollbackVersion) { const b = releaseOf_(app, trim_(p.RollbackVersion)); check_(!b || b.VersionCode < code, 'The rollback version must be older than this release.'); check_(trim_(p.RollbackVersion) !== version, 'The rollback version must be different.'); }
  const f = { AppName: app, Version: version, VersionCode: code, ReleaseDate: date_(p.ReleaseDate, 'Release date', true), Notes: trim_(p.Notes), PackageRef: trim_(p.PackageRef), Models: models.join(','), RollbackVersion: trim_(p.RollbackVersion) };
  const r = old ? Db_.update('Releases', old, f) : Db_.insert('Releases', Object.assign({ ReleaseID: nextId_('REL'), Status: 'DRAFT' }, f));
  if (!old) approval_('RELEASE', r.ReleaseID, 'REGISTER', 'DRAFT', '');
  audit_('release.save', 'Releases', r.ReleaseID, null, r);
  return { id: r.ReleaseID };
}

function actOnRelease_(p, ctx) {
  const r = Db_.must('Releases', p.id, 'Release'), before = r.Status, all = Db_.all('AppBatches').filter(b => b.ReleaseID === r.ReleaseID);
  const step = (perm, statuses) => { if (!ctx.perms[perm]) throw appError_('DENIED', 'You do not have permission to do this.'); check_(statuses.indexOf(r.Status) >= 0, r.AppName + ' ' + r.Version + ' is ' + r.Status.toLowerCase() + '.'); };
  need_(p, { Comment: 'Comment' });
  const act = {
    UAT_START: () => { step('app.manage', ['DRAFT']); return { Status: 'UAT' }; },
    UAT_PASS: () => { step('app.test', ['UAT']); separate_(ctx, r.CreatedBy, 'The person who registered a release cannot sign off its testing.'); return { Status: 'PILOT', TestedBy: currentUser_(), TestedAt: nowIso_() }; },
    UAT_FAIL: () => { step('app.test', ['UAT']); return { Status: 'DRAFT' }; },
    APPROVE: () => {
      step('app.approve', ['PILOT']);
      separate_(ctx, [r.CreatedBy, r.TestedBy], 'The approver must be different from the person who registered or tested the release.');
      const pilots = all.filter(b => b.BatchType === 'PILOT');
      check_(pilots.length && pilots[pilots.length - 1].Status === 'COMPLETED', 'Finish a pilot batch before approving this release.');
      const last = batchStats_(pilots[pilots.length - 1].BatchID), min = setting_('PILOT_SUCCESS_PCT');
      check_(last.SuccessPct !== '' && last.SuccessPct >= min, 'The last pilot succeeded on ' + (last.SuccessPct === '' ? 0 : last.SuccessPct) + '% of terminals. At least ' + min + '% is required.');
      return { Status: 'APPROVED', ApprovedBy: currentUser_(), ApprovedAt: nowIso_() };
    },
    SUSPEND: () => { step('app.manage', ['PILOT', 'APPROVED']); all.filter(b => LIVE_BATCH_.indexOf(b.Status) >= 0).forEach(b => stopBatch_(b)); return { Status: 'SUSPENDED', ResumeTo: r.Status }; },
    RESUME: () => { step('app.approve', ['SUSPENDED']); return { Status: r.ResumeTo, ResumeTo: '' }; },
    RETIRE: () => { step('app.manage', ['APPROVED', 'SUSPENDED', 'DRAFT', 'ROLLED BACK']); check_(!all.some(b => LIVE_BATCH_.indexOf(b.Status) >= 0), 'Finish or stop the open batches first.'); return { Status: 'RETIRED' }; }
  };
  check_(Object.prototype.hasOwnProperty.call(act, p.action), 'Unknown action.');
  Db_.update('Releases', r, act[p.action]());
  approval_('RELEASE', r.ReleaseID, p.action, r.Status, trim_(p.Comment));
  audit_('release.' + p.action.toLowerCase(), 'Releases', r.ReleaseID, { status: before }, { status: r.Status });
  const next = { UAT: 'app.test', PILOT: 'app.manage', APPROVED: 'app.manage', DRAFT: 'app.manage', SUSPENDED: 'app.approve' }[r.Status];
  if (next) notify_(usersWith_(next), 'RELEASE', r.AppName + ' ' + r.Version + ' is now ' + r.Status.toLowerCase(), 'RELEASE', r.ReleaseID);
  return { id: r.ReleaseID, status: r.Status };
}

function openLines_() {
  const live = {}, busy = {};
  Db_.all('AppBatches').forEach(b => { if (LIVE_BATCH_.indexOf(b.Status) >= 0) live[b.BatchID] = true; });
  Db_.all('BatchTerminals').forEach(l => { if (live[l.BatchID]) busy[l.AssetID] = l.BatchID; });
  return busy;
}
/** Deployed terminals of a supported model that are not already on this version, a newer one, or in another open batch. */
function eligible_(r, f, ctx) {
  const models = csv_(r.Models), busy = openLines_(), codes = {}, ids = f.merchants && f.merchants.length ? f.merchants : null;
  Db_.all('Releases').forEach(x => { if (x.AppName === r.AppName) codes[x.Version] = x.VersionCode; });
  return Db_.all('Assets').filter(a => {
    if (a.AssetType !== 'SERIAL' || a.Status !== 'DEPLOYED' || models.indexOf(a.ItemCode) < 0 || busy[a.AssetID]) return false;
    const v = versionOf_(a.AssetID, r.AppName), m = Db_.get('Merchants', a.MerchantID);
    return v !== r.Version && !(codes[v] > r.VersionCode) && canMerchant_(ctx, m) && (!ids || ids.indexOf(a.MerchantID) >= 0) && (!f.branch || m.BranchCode === f.branch);
  });
}
function createBatch_(p, ctx) {
  const r = Db_.must('Releases', p.ReleaseID, 'Release'), type = p.BatchType, mine = Db_.all('AppBatches').filter(b => b.ReleaseID === r.ReleaseID);
  need_(p, { PlannedDate: 'Planned date' });
  const date = date_(p.PlannedDate, 'Planned date', true), max = setting_('BATCH_MAX');
  check_(date >= today_(), 'Planned date cannot be in the past.');
  let list, to = r.Version;
  if (type === 'ROLLBACK') {
    if (!ctx.perms['app.approve']) throw appError_('DENIED', 'Only a release approver can order a rollback.');
    need_(p, { Comment: 'Reason' });
    check_(r.RollbackVersion, 'This release has no rollback version.');
    check_(['PILOT', 'APPROVED', 'SUSPENDED', 'ROLLED BACK'].indexOf(r.Status) >= 0, 'This release has not been installed on any terminal.');
    mine.filter(b => LIVE_BATCH_.indexOf(b.Status) >= 0 && b.BatchType !== 'ROLLBACK').forEach(b => stopBatch_(b));
    to = r.RollbackVersion;
    const busy = openLines_();
    list = Db_.all('Assets').filter(a => a.Status === 'DEPLOYED' && versionOf_(a.AssetID, r.AppName) === r.Version && !busy[a.AssetID]);
    check_(list.length, 'No terminal is running this version.');
  } else {
    if (!ctx.perms['app.manage']) throw appError_('DENIED', 'You do not have permission to plan batches.');
    check_(type === 'PILOT' || type === 'ROLLOUT', 'Choose pilot or rollout.');
    check_(r.Status === (type === 'PILOT' ? 'PILOT' : 'APPROVED'), type === 'PILOT' ? 'Testing must be passed before a pilot.' : 'The release must be approved before rollout.');
    check_(!mine.some(b => LIVE_BATCH_.indexOf(b.Status) >= 0), 'Finish the open batch before planning another.');
    const last = mine.filter(b => b.BatchType === 'ROLLOUT').pop(), min = setting_('ROLLOUT_SUCCESS_PCT');
    if (type === 'ROLLOUT' && last) { const s = batchStats_(last.BatchID); check_(s.SuccessPct === '' || s.SuccessPct >= min || (p.Override && ctx.perms['app.approve'] && trim_(p.Comment)), 'The last batch succeeded on ' + s.SuccessPct + '% of terminals, below ' + min + '%. A release approver must allow the next batch and give a reason.'); }
    if (type === 'PILOT') check_(Array.isArray(p.merchants) && p.merchants.length, 'Choose at least one pilot merchant.');
    const size = qty_(p.Size || max, 'Batch size');
    check_(size <= max, 'A batch can have at most ' + max + ' terminals.');
    list = eligible_(r, p, ctx).slice(0, size);
    check_(list.length, 'No matching terminals need this version.');
  }
  const b = Db_.insert('AppBatches', { BatchID: nextId_('BAT'), ReleaseID: r.ReleaseID, BatchNo: mine.length + 1, BatchType: type, ToVersion: to, PlannedDate: date, Status: 'PLANNED', Remarks: trim_(p.Comment) });
  list.forEach(a => Db_.insert('BatchTerminals', { LineID: Utilities.getUuid(), BatchID: b.BatchID, AssetID: a.AssetID, MerchantID: a.MerchantID, FromVersion: versionOf_(a.AssetID, r.AppName), ToVersion: to, Status: 'PENDING' }));
  if (type === 'ROLLBACK' && r.Status !== 'ROLLED BACK') { Db_.update('Releases', r, { Status: 'ROLLED BACK' }); notify_(usersWith_('app.manage'), 'RELEASE', 'Rollback ordered for ' + r.AppName + ' ' + r.Version, 'RELEASE', r.ReleaseID); }
  approval_('RELEASE', r.ReleaseID, type, 'BATCH ' + b.BatchNo, trim_(p.Comment));
  audit_('batch.create', 'AppBatches', b.BatchID, null, { release: r.ReleaseID, type: type, terminals: list.length });
  return { id: b.BatchID, terminals: list.length };
}
function stopBatch_(b) {
  Db_.all('BatchTerminals').filter(l => l.BatchID === b.BatchID && l.Status === 'PENDING').forEach(l => Db_.update('BatchTerminals', l, { Status: 'SKIPPED', ResultAt: nowIso_() }));
  Db_.update('AppBatches', b, { Status: 'STOPPED', ClosedAt: nowIso_() });
}
function needBatch_(id, statuses) { const b = Db_.must('AppBatches', id, 'Batch'); check_(statuses.indexOf(b.Status) >= 0, b.BatchID + ' is ' + b.Status.toLowerCase() + '.'); return b; }

/** p.results: text, one per line: serial, SUCCESS or FAILED, error. Failed terminals can be reported again after a retry. */
function recordResults_(p, ctx) {
  const b = needBatch_(p.id, ['IN PROGRESS']), r = Db_.must('Releases', b.ReleaseID), seen = {};
  const rows = String(p.results || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean).map(x => x.split(/[,\t;]/).map(y => y.trim()));
  check_(rows.length, 'Enter at least one result.');
  rows.forEach((x, i) => {
    const id = trim_(x[0]).toUpperCase(), s = trim_(x[1]).toUpperCase(), at = 'Line ' + (i + 1) + ': ';
    const l = Db_.all('BatchTerminals').find(y => y.BatchID === b.BatchID && y.AssetID === assetKey_(id));
    check_(l, at + id + ' is not in this batch.');
    check_(!seen[id], at + id + ' is listed twice.'); seen[id] = true;
    check_(s === 'SUCCESS' || s === 'FAILED', at + 'the result must be SUCCESS or FAILED.');
    check_(l.Status !== 'SUCCESS', at + id + ' was already updated successfully.');
    check_(s === 'SUCCESS' || trim_(x[2]), at + 'give the error for a failed update.');
    Db_.update('BatchTerminals', l, { Status: s, Attempts: l.Attempts + 1, Error: s === 'FAILED' ? x.slice(2).join(', ').slice(0, 300) : '', ResultAt: nowIso_(), RecordedBy: currentUser_() });
    if (s === 'SUCCESS') setVersion_(l.AssetID, r.AppName, l.ToVersion, today_(), b.BatchID);
  });
  audit_('batch.results', 'AppBatches', b.BatchID, null, { count: rows.length, reference: p.TmsReference });
  Db_.update('AppBatches', b, { TmsReference: trim_(p.TmsReference) || b.TmsReference });
  return batchStats_(b.BatchID);
}
function batchRows_(f) {
  return newest_(Db_.all('AppBatches')).map(b => { const r = Db_.get('Releases', b.ReleaseID) || {}; return Object.assign({}, b, { AppName: r.AppName, Version: r.Version }, batchStats_(b.BatchID)); })
    .filter(b => (!f.release || b.ReleaseID === f.release) && (!f.status || b.Status === f.status) && inRange_(b.PlannedDate, f));
}
/** One row per terminal per batch. */
function updateRows_(ctx, f) {
  const b = {};
  batchRows_({ from: f.from, to: f.to }).forEach(x => { b[x.BatchID] = x; });
  return newest_(Db_.all('BatchTerminals')).filter(l => b[l.BatchID]).map(l => Object.assign({}, pick_(b[l.BatchID], ['PlannedDate', 'BatchType', 'AppName']), l, { Identifier: l.AssetID.replace('AST-', ''), m: Db_.get('Merchants', l.MerchantID) || {} }))
    .filter(l => canMerchant_(ctx, l.m) && (!f.branch || l.m.BranchCode === f.branch)).map(l => { const o = Object.assign(l, { BranchCode: l.m.BranchCode }); delete o.m; return o; });
}
/** Installed version of every deployed terminal, against the newest approved release for its model. */
function versionRows_(ctx, f) {
  const newest = {};
  Db_.all('Releases').filter(r => r.Status === 'APPROVED').forEach(r => csv_(r.Models).forEach(m => { const k = m + '|' + r.AppName; if (!newest[k] || newest[k].VersionCode < r.VersionCode) newest[k] = r; }));
  const apps = {}, have = group_(Db_.all('TerminalApps'), 'AssetID');
  Db_.all('Releases').forEach(r => { apps[r.AppName] = true; });
  const out = [];
  Db_.all('Assets').filter(a => a.AssetType === 'SERIAL' && a.Status === 'DEPLOYED' && canMerchant_(ctx, Db_.get('Merchants', a.MerchantID))).forEach(a => {
    const m = Db_.get('Merchants', a.MerchantID) || {}, mine = {};
    (have[a.AssetID] || []).forEach(t => { mine[t.AppName] = t; });
    Object.keys(Object.assign({}, apps, mine)).forEach(app => {
      const t = mine[app], n = newest[a.ItemCode + '|' + app];
      if (!t && !Db_.all('Releases').some(r => r.AppName === app && csv_(r.Models).indexOf(a.ItemCode) >= 0)) return;
      out.push({ Identifier: a.Identifier, Model: a.ItemCode, MerchantID: a.MerchantID, DBAName: m.DBAName, BranchCode: m.BranchCode, AppName: app, Installed: t ? t.Version : 'Unknown', UpdatedDate: t ? t.UpdatedDate : '', Latest: n ? n.Version : '', State: !t ? 'UNKNOWN' : !n ? 'NO RELEASE' : t.Version === n.Version ? 'CURRENT' : ((releaseOf_(app, t.Version) || {}).VersionCode || 0) > n.VersionCode ? 'NEWER' : 'OUTDATED' });
    });
  });
  return out.filter(x => (!f.branch || x.BranchCode === f.branch) && (!f.state || x.State === f.state) && (!f.app || x.AppName === f.app));
}

function releaseRoutes_() {
  const see = ['app.view', 'app.manage', 'app.test', 'app.approve'];
  return {
    'release.list': { perm: see, fn: p => page_(newest_(Db_.all('Releases')).filter(r => !p.status || r.Status === p.status), p, ['ReleaseID', 'AppName', 'Version', 'Notes']) },
    'release.get': { perm: see, fn: p => { const r = Db_.must('Releases', p.id, 'Release'); return { release: r, batches: batchRows_({ release: r.ReleaseID }), events: Db_.all('Approvals').filter(a => a.RefType === 'RELEASE' && a.RefID === r.ReleaseID) }; } },
    'release.save': { perm: 'app.manage', write: true, fn: saveRelease_ },
    'release.act': { perm: ['app.manage', 'app.test', 'app.approve'], write: true, fn: actOnRelease_ },
    'batch.preview': { perm: 'app.manage', fn: (p, ctx) => { const l = eligible_(Db_.must('Releases', p.ReleaseID, 'Release'), p, ctx); return { terminals: l.length, merchants: Object.keys(group_(l, 'MerchantID')).length }; } },
    'batch.create': { perm: ['app.manage', 'app.approve'], write: true, fn: createBatch_ },
    'batch.get': { perm: see, fn: (p, ctx) => { const b = Db_.must('AppBatches', p.id, 'Batch'); return { batch: batchRows_({}).find(x => x.BatchID === b.BatchID), lines: Db_.all('BatchTerminals').filter(l => l.BatchID === b.BatchID && canMerchant_(ctx, Db_.get('Merchants', l.MerchantID))).map(l => Object.assign({}, l, { Identifier: l.AssetID.replace('AST-', ''), DBAName: (Db_.get('Merchants', l.MerchantID) || {}).DBAName })) }; } },
    'batch.start': { perm: 'app.manage', write: true, fn: p => {
      need_(p, { TmsReference: 'Terminal system job reference' });
      const b = needBatch_(p.id, ['PLANNED']), r = Db_.must('Releases', b.ReleaseID);
      check_(r.Status === { PILOT: 'PILOT', ROLLOUT: 'APPROVED', ROLLBACK: 'ROLLED BACK' }[b.BatchType], 'The release is ' + r.Status.toLowerCase() + '.');
      Db_.update('AppBatches', b, { Status: 'IN PROGRESS', TmsReference: trim_(p.TmsReference), StartedAt: nowIso_() });
      audit_('batch.start', 'AppBatches', b.BatchID, null, { reference: b.TmsReference });
    } },
    'batch.results': { perm: 'app.manage', write: true, fn: recordResults_ },
    'batch.finish': { perm: 'app.manage', write: true, fn: p => {
      const b = needBatch_(p.id, p.stop ? LIVE_BATCH_ : ['IN PROGRESS']), s = batchStats_(b.BatchID);
      if (p.stop) { need_(p, { Comment: 'Reason' }); stopBatch_(b); }
      else { check_(!s.Pending, s.Pending + ' terminal(s) have no result yet. Record them, or stop the batch.'); Db_.update('AppBatches', b, { Status: 'COMPLETED', ClosedAt: nowIso_() }); }
      approval_('RELEASE', b.ReleaseID, 'BATCH ' + b.BatchNo, b.Status, trim_(p.Comment));
      audit_('batch.finish', 'AppBatches', b.BatchID, null, { status: b.Status, success: s.Success, failed: s.Failed });
      return { status: b.Status };
    } },
    'version.list': { perm: see, fn: (p, ctx) => page_(versionRows_(ctx, p), p, ['Identifier', 'MerchantID', 'DBAName', 'Installed', 'Model']) }
  };
}
