/** Merchant master, officer assignment, visits, KHQR deployment and targets. */

function mask_(ctx, m) { return ctx.perms['merchant.pii'] ? m : Object.assign({}, m, { ContactName: m.ContactName ? '(restricted)' : '', Phone: m.Phone ? '(restricted)' : '' }); }

function cleanMerchant_(p) {
  need_(p, { MerchantID: 'Merchant ID', DBAName: 'DBA name', Address: 'Address', Status: 'Status' });
  const id = trim_(p.MerchantID).toUpperCase();
  check_(/^[A-Z0-9][A-Z0-9_-]{2,39}$/.test(id), 'Merchant ID may only contain letters, numbers, dash and underscore (3-40 characters).');
  check_(!trim_(p.MCC) || /^\d{4}$/.test(trim_(p.MCC)), 'MCC must be 4 digits.');
  check_(!trim_(p.Phone) || /^[+\d][\d\s()-]{5,20}$/.test(trim_(p.Phone)), 'Phone number is not valid.');
  const officer = trim_(p.AssignedOfficer).toLowerCase();
  if (officer) { const u = Db_.get('Users', officer); check_(u && u.Active, 'Assigned officer ' + officer + ' is not an active user.'); }
  return {
    MerchantID: id, DBAName: trim_(p.DBAName), BusinessName: trim_(p.BusinessName), MCC: trim_(p.MCC), BranchCode: trim_(p.BranchCode) ? needLookup_('BRANCH', p.BranchCode, 'Branch') : '',
    ContactName: trim_(p.ContactName), Phone: trim_(p.Phone), Province: trim_(p.Province), District: trim_(p.District), Commune: trim_(p.Commune), Address: trim_(p.Address), Scheme: trim_(p.Scheme), Segment: trim_(p.Segment) ? needLookup_('SEGMENT', p.Segment, 'Segment') : '',
    Status: enum_(p.Status, 'MerchantStatus', 'Status'), AssignedOfficer: officer
  };
}

/** Termination only happens at the end of an approved review, never by editing or importing a merchant. */
function checkStatus_(old, status, importing) {
  check_(!old || (old.Status === 'TERMINATED') === (status === 'TERMINATED'), old && old.Status === 'TERMINATED' ? 'A terminated merchant cannot be reopened by editing.' : 'A merchant can only be terminated through an approved review.');
  check_(old || importing || status !== 'TERMINATED', 'A new merchant cannot start as terminated.');
}

function merchantRows_(ctx, f) {
  f = f || {};
  return Db_.all('Merchants').filter(m => canMerchant_(ctx, m) && (!f.branch || m.BranchCode === f.branch) && (!f.status || m.Status === f.status) && (!f.khqr || m.KHQRStatus === f.khqr) && (!f.pos || m.SmartPOSStatus === f.pos) &&
    (!f.officer || (f.officer === '-' ? !m.AssignedOfficer : m.AssignedOfficer === f.officer)) && (!f.province || m.Province === f.province) && (!f.segment || m.Segment === f.segment)).map(m => mask_(ctx, m));
}

function assign_(m, officer, remarks) {
  if (m.AssignedOfficer === officer) return false;
  Db_.insert('Assignments', { AssignmentID: Utilities.getUuid(), MerchantID: m.MerchantID, Officer: officer, PreviousOfficer: m.AssignedOfficer, AssignedBy: currentUser_(), AssignedAt: nowIso_(), Remarks: remarks || '' });
  Db_.update('Merchants', m, { AssignedOfficer: officer });
  return true;
}

// ---------- visits ----------
function saveVisit_(p, ctx) {
  need_(p, { MerchantID: 'Merchant', PlannedDate: 'Planned date', Purpose: 'Purpose' });
  const m = needMerchant_(ctx, p.MerchantID), officer = trim_(p.Officer).toLowerCase() || m.AssignedOfficer || ctx.email;
  if (officer !== ctx.email && !ctx.perms['visit.plan']) throw appError_('DENIED', 'You can only plan your own visits.');
  const u = Db_.must('Users', officer, 'Officer');
  check_(u.Active, 'The officer is inactive.');
  needLookup_('VISIT_PURPOSE', p.Purpose, 'Purpose');
  const f = { MerchantID: m.MerchantID, Officer: officer, PlannedDate: date_(p.PlannedDate, 'Planned date', true), Purpose: p.Purpose, Notes: trim_(p.Notes) };
  let v = null;
  if (p.VisitID) {
    v = needVisit_(ctx, p.VisitID);
    check_(v.Status === 'PLANNED', 'Only planned visits can be changed.');
  }
  if (!v || v.MerchantID !== f.MerchantID || v.Officer !== f.Officer || v.PlannedDate !== f.PlannedDate) f.Joint = checkSameDay_(ctx, v, f, !!p.Joint);
  if (v) {
    const before = Object.assign({}, v);
    Db_.update('Visits', v, f);
    audit_('visit.update', 'Visits', v.VisitID, before, v);
  } else {
    v = Db_.insert('Visits', Object.assign({ VisitID: nextId_('VIS'), Status: 'PLANNED', Source: p.TelegramID ? 'TELEGRAM' : 'MANUAL' }, f));
    linkTelegram_(ctx, p.TelegramID, 'VISIT', v.VisitID);
    audit_('visit.plan', 'Visits', v.VisitID, null, v);
  }
  notify_(officer, 'VISIT', 'Visit to ' + m.DBAName + ' planned for ' + f.PlannedDate, 'VISIT', v.VisitID);
  return { id: v.VisitID };
}
function visitDay_(v) { return v.Status === 'COMPLETED' ? v.VisitDate : v.PlannedDate; }
/** Returns a test for whether a completed visit reached the merchant and so counts towards the target. */
function visitRule_() {
  const skip = csv_(setting_('NO_COUNT_OUTCOMES')).map(x => x.toLowerCase());
  return v => v.Status === 'COMPLETED' && skip.indexOf(v.Outcome.toLowerCase()) < 0;
}
/** One visit per merchant per day, unless a supervisor plans a joint visit. A failed visit may be tried again. */
function checkSameDay_(ctx, v, f, joint) {
  const reached = visitRule_(), others = Db_.all('Visits').filter(x => x !== v && x.MerchantID === f.MerchantID && x.Status !== 'CANCELLED' && visitDay_(x) === f.PlannedDate && (x.Status !== 'COMPLETED' || reached(x)));
  const own = others.find(x => x.Officer === f.Officer);
  check_(!own, 'This officer already has a visit to ' + f.MerchantID + ' on ' + f.PlannedDate + ' (' + (own && own.VisitID) + ').');
  check_(!others.length || joint, f.MerchantID + ' already has a visit by another officer on ' + f.PlannedDate + '. A supervisor can plan it as a joint visit.');
  if (joint && !ctx.perms['visit.plan']) throw appError_('DENIED', 'Only a supervisor can plan a joint visit.');
  others.forEach(x => { if (!x.Joint) Db_.update('Visits', x, { Joint: true }); });
  return joint;
}
function closeCancel_(v, reason) { Db_.update('Visits', v, { Status: 'CANCELLED', Notes: trim_(v.Notes + ' Cancelled: ' + reason) }); }
function needVisit_(ctx, id) {
  const v = Db_.must('Visits', id, 'Visit');
  if (!canRecord_(ctx, v.Officer, v.MerchantID)) throw appError_('DENIED', 'You do not have access to this visit.');
  return v;
}
function visitRows_(ctx, f) {
  const today = today_();
  return newest_(Db_.all('Visits')).filter(v => canRecord_(ctx, v.Officer, v.MerchantID)).map(v => {
    const m = Db_.get('Merchants', v.MerchantID) || {};
    return Object.assign({}, v, { DBAName: m.DBAName, BranchCode: m.BranchCode, Segment: m.Segment, State: v.Status === 'PLANNED' && v.PlannedDate < today ? 'OVERDUE' : v.Status, Verification: verifyState_(v) });
  }).filter(v => (!f.status || (f.status === 'CANCEL REQUESTED' ? v.Status === 'PLANNED' && v.CancelReason : v.State === f.status)) && (!f.outcome || v.Outcome === f.outcome) && (!f.segment || v.Segment === f.segment) && (!f.verify || v.Verification === f.verify) && (!f.officer || v.Officer === f.officer) && (!f.branch || v.BranchCode === f.branch) && inRange_(v.VisitDate || v.PlannedDate, f));
}
function inRange_(d, f) { return (!f.from || d >= f.from) && (!f.to || d <= f.to); }

// ---------- deployments ----------
function pendingDeploy_(requestLineId, exceptId) {
  return sum_(Db_.all('DeploymentLines').filter(l => {
    if (l.RequestLineID !== requestLineId || l.DeploymentID === exceptId) return false;
    return ['DRAFT', 'PENDING'].indexOf(Db_.get('Deployments', l.DeploymentID).Status) >= 0;
  }), 'Qty');
}
function needDeployment_(ctx, id, statuses) {
  const d = Db_.must('Deployments', id, 'Deployment');
  if (!canRecord_(ctx, d.Officer, d.MerchantID)) throw appError_('DENIED', 'You do not have access to this deployment.');
  if (statuses) check_(statuses.indexOf(d.Status) >= 0, id + ' is already ' + d.Status.toLowerCase() + '.');
  return d;
}
function checkMaterials_(ctx, deploymentId, requestId, owner, lines) {
  return lines.map(l => {
    const r = Db_.must('RequestLines', l.RequestLineID, 'Request line');
    check_(r.RequestID === requestId, 'The material is not on request ' + requestId + '.');
    const item = Db_.must('Items', r.ItemCode, 'Item'), left = Math.min(r.QtyReceived, r.QtyIssued - r.QtyReturned) - r.QtyDeployed - pendingDeploy_(r.LineID, deploymentId);
    const ids = isAsset_(item) ? parseEntries_(item, l.Identifiers).map(e => e.id) : [];
    const q = isAsset_(item) ? ids.length : qty_(l.Qty, item.ItemCode + ': quantity');
    check_(q > 0, item.ItemCode + ': enter the identifiers that were deployed.');
    check_(q <= left, item.ItemCode + ': only ' + Math.max(left, 0) + ' received and not yet used.');
    takeAssets_(item.ItemCode, ids, ['ISSUED']).forEach(a => {
      check_(a.LastReference === requestId && a.Custodian === owner, a.Identifier + ' was not issued to ' + owner + ' on ' + requestId + '.');
      check_(!Db_.all('DeploymentLines').some(x => x.DeploymentID !== deploymentId && x.Identifiers.split(', ').indexOf(a.Identifier) >= 0 && ['DRAFT', 'PENDING'].indexOf(Db_.get('Deployments', x.DeploymentID).Status) >= 0), a.Identifier + ' is already on another open deployment.');
    });
    return { r: r, item: item, qty: q, ids: ids };
  });
}

function createDeployment_(p, ctx) {
  need_(p, { MerchantID: 'Merchant', DeployDate: 'Deployment date', DeployType: 'Type' });
  const m = needMerchant_(ctx, p.MerchantID), date = date_(p.DeployDate, 'Deployment date', true);
  check_(date <= today_(), 'Deployment date cannot be in the future.');
  check_(['NEW', 'REPLACEMENT'].indexOf(p.DeployType) >= 0, 'Choose new deployment or replacement.');
  if (p.VisitID) check_(needVisit_(ctx, p.VisitID).MerchantID === m.MerchantID, 'The visit belongs to a different merchant.');
  let mats = [], sticker = 0, standee = 0;
  if (p.RequestID) {
    const r = needRequest_(ctx, p.RequestID);
    check_(plainEmail_(r.Requester) === ctx.email, 'Only the person who received the materials can record their deployment.');
    check_(!r.MerchantID || r.MerchantID === m.MerchantID, 'Request ' + r.RequestID + ' is for merchant ' + r.MerchantID + '.');
    mats = checkMaterials_(ctx, '', r.RequestID, ctx.email, (p.lines || []).filter(l => Number(l.Qty) > 0 || (l.Identifiers && l.Identifiers.length)));
    check_(mats.length, 'Enter the materials that were deployed.');
    mats.forEach(x => { if (x.item.KHQRMaterial === 'STICKER') sticker += x.qty; if (x.item.KHQRMaterial === 'STANDEE') standee += x.qty; });
  } else {
    need_(p, { NonStockNote: 'A stock request, or a description of the approved non-stock materials,' });
    sticker = qty_(p.StickerQty || 0, 'Sticker quantity', true); standee = qty_(p.StandeeQty || 0, 'Standee quantity', true);
  }
  const currency = sticker + standee || trim_(p.Currency) ? enum_(p.Currency, 'Currency', 'KHQR currency') : '';
  const d = Db_.insert('Deployments', { DeploymentID: nextId_('DEP'), MerchantID: m.MerchantID, VisitID: trim_(p.VisitID), RequestID: trim_(p.RequestID), Officer: ctx.email, DeployDate: date, DeployType: p.DeployType, StickerQty: sticker, StandeeQty: standee, Currency: currency, NonStockNote: trim_(p.NonStockNote), Remarks: trim_(p.Remarks), FollowUpDate: date_(p.FollowUpDate, 'Follow-up date'), Status: 'DRAFT' });
  mats.forEach(x => Db_.insert('DeploymentLines', { LineID: Utilities.getUuid(), DeploymentID: d.DeploymentID, RequestLineID: x.r.LineID, ItemCode: x.item.ItemCode, Qty: x.qty, Identifiers: x.ids.join(', ') }));
  audit_('deploy.create', 'Deployments', d.DeploymentID, null, d);
  return { id: d.DeploymentID, status: d.Status };
}

function verifyDeployment_(p, ctx) {
  const d = needDeployment_(ctx, p.id, ['PENDING']);
  separate_(ctx, d.Officer, 'You cannot verify your own deployment.');
  if (p.approve) {
    const lines = Db_.all('DeploymentLines').filter(l => l.DeploymentID === d.DeploymentID);
    const mats = checkMaterials_(ctx, d.DeploymentID, d.RequestID, plainEmail_(d.Officer), lines.map(l => ({ RequestLineID: l.RequestLineID, Qty: l.Qty, Identifiers: l.Identifiers ? l.Identifiers.split(', ') : [] })));
    const terminals = [].concat.apply([], mats.filter(x => x.item.TrackingType === 'SERIAL').map(x => x.ids));
    mats.forEach(x => {
      Db_.update('RequestLines', x.r, { QtyDeployed: x.r.QtyDeployed + x.qty });
      x.ids.forEach(id => Db_.update('Assets', Db_.get('Assets', assetKey_(id)), Object.assign({ Status: 'DEPLOYED', MerchantID: d.MerchantID, LastReference: d.DeploymentID }, x.item.TrackingType === 'SIM' && terminals.length === 1 ? { LinkedAssetID: assetKey_(terminals[0]) } : {})));
    });
    const m = Db_.must('Merchants', d.MerchantID, 'Merchant'), before = pick_(m, ['KHQRStatus', 'KHQRCurrency', 'SmartPOSStatus', 'FollowUpDate']);
    Db_.update('Merchants', m, Object.assign({ FollowUpDate: d.FollowUpDate }, d.StickerQty + d.StandeeQty ? { KHQRStatus: 'DEPLOYED', KHQRCurrency: d.Currency, KHQRDeployedDate: d.DeployDate } : {}, terminals.length ? { SmartPOSStatus: 'DEPLOYED' } : {}));
    audit_('merchant.deployment', 'Merchants', m.MerchantID, before, pick_(m, Object.keys(before)));
  } else need_(p, { Comment: 'Reason' });
  Db_.update('Deployments', d, { Status: p.approve ? 'VERIFIED' : 'REJECTED', VerifiedBy: currentUser_(), VerifiedAt: nowIso_(), VerifyComment: trim_(p.Comment) });
  approval_('DEPLOYMENT', d.DeploymentID, 'VERIFY', d.Status, trim_(p.Comment));
  audit_('deploy.verify', 'Deployments', d.DeploymentID, null, { status: d.Status, comment: p.Comment });
  notify_(d.Officer, 'DEPLOYMENT', 'Deployment ' + d.DeploymentID + ' was ' + d.Status.toLowerCase(), 'DEPLOYMENT', d.DeploymentID);
  return { id: d.DeploymentID, status: d.Status };
}
function deploymentRows_(ctx, f) {
  return newest_(Db_.all('Deployments')).filter(d => canRecord_(ctx, d.Officer, d.MerchantID)).map(d => { const m = Db_.get('Merchants', d.MerchantID) || {}; return Object.assign({}, d, { DBAName: m.DBAName, BranchCode: m.BranchCode }); })
    .filter(d => (!f.status || d.Status === f.status) && (!f.deployType || d.DeployType === f.deployType) && (!f.officer || d.Officer === f.officer) && (!f.branch || d.BranchCode === f.branch) && inRange_(d.DeployDate, f));
}

function merchantRoutes_() {
  return {
    'merchant.list': { perm: 'merchant.view', fn: (p, ctx) => page_(merchantRows_(ctx, p), p, ['MerchantID', 'DBAName', 'BusinessName', 'BranchCode', 'KHQRStatus', 'Province']) },
    'merchant.get': { perm: 'merchant.view', fn: (p, ctx) => {
      Db_.load(['Merchants', 'Visits', 'Deployments', 'Assets', 'Assignments', 'Requests']);
      const m = needMerchant_(ctx, p.id), mine = t => newest_(Db_.all(t).filter(x => x.MerchantID === m.MerchantID)).slice(0, 30);
      return { merchant: mask_(ctx, m), visits: mine('Visits'), deployments: mine('Deployments'), assets: mine('Assets'), assignments: mine('Assignments'), requests: mine('Requests'), cases: caseRows_(ctx, {}).filter(c => c.MerchantID === m.MerchantID).slice(0, 30), competitors: competitorRows_(ctx, {}).filter(c => c.MerchantID === m.MerchantID).slice(0, 30),
        reviews: ctx.perms['lifecycle.view'] ? reviewRows_(ctx, {}).filter(c => c.MerchantID === m.MerchantID).slice(0, 30) : [], refunds: seesPayments_(ctx) ? refundRows_(ctx, {}).filter(c => c.MerchantID === m.MerchantID).slice(0, 30) : [], disputes: seesPayments_(ctx) ? disputeRows_(ctx, {}).filter(c => c.MerchantID === m.MerchantID).slice(0, 30) : [] };
    } },
    'merchant.save': { perm: 'merchant.manage', write: true, fn: (p, ctx) => {
      const old = Db_.get('Merchants', trim_(p.MerchantID).toUpperCase());
      if (old) needMerchant_(ctx, old.MerchantID);
      const f = cleanMerchant_(Object.assign({}, p, { AssignedOfficer: old ? old.AssignedOfficer : p.AssignedOfficer }));
      checkStatus_(old, f.Status);
      if (!canMerchant_(ctx, f)) throw appError_('DENIED', 'You can only save merchants in your own branch.');
      if (!ctx.perms['merchant.pii'] && old) { delete f.ContactName; delete f.Phone; }
      if (!old) { f.KHQRStatus = 'NOT DEPLOYED'; f.SmartPOSStatus = 'NOT DEPLOYED'; }
      save_('Merchants', f.MerchantID, f, p._new, 'merchant.save');
    } },
    'merchant.assign': { perm: 'merchant.assign', write: true, fn: (p, ctx) => {
      check_(Array.isArray(p.ids) && p.ids.length, 'Select at least one merchant.');
      const u = Db_.must('Users', trim_(p.Officer).toLowerCase(), 'Officer');
      check_(u.Active, 'The officer is inactive.');
      const done = p.ids.filter(id => assign_(needMerchant_(ctx, id), u.Email, trim_(p.Remarks)));
      audit_('merchant.assign', 'Merchants', done.join(', ').slice(0, 500), null, { officer: u.Email, count: done.length });
      if (done.length) notify_(u.Email, 'MERCHANT', done.length + ' merchant(s) assigned to you', 'MERCHANT', done[0]);
      return { assigned: done.length };
    } },
    'merchant.flagReplacement': { perm: ['merchant.manage', 'visit.record'], write: true, fn: (p, ctx) => {
      const m = needMerchant_(ctx, p.id);
      check_(m.KHQRStatus === 'DEPLOYED', 'Only a merchant with KHQR deployed can be marked for replacement.');
      Db_.update('Merchants', m, { KHQRStatus: 'REPLACEMENT DUE' });
      audit_('merchant.flagReplacement', 'Merchants', m.MerchantID, { KHQRStatus: 'DEPLOYED' }, { KHQRStatus: 'REPLACEMENT DUE' });
    } },
    'visit.list': { perm: ['visit.plan', 'visit.record', 'report.view'], fn: (p, ctx) => page_(visitRows_(ctx, p), p, ['VisitID', 'MerchantID', 'DBAName', 'Officer', 'Outcome']) },
    'visit.save': { perm: ['visit.plan', 'visit.record'], write: true, fn: saveVisit_ },
    'visit.complete': { perm: 'visit.record', write: true, fn: (p, ctx) => {
      const missing = [['VisitDate', 'Visit date'], ['Outcome', 'Outcome'], ['Notes', 'Findings']].filter(x => !trim_(p[x[0]])).map(x => x[1]);
      check_(!missing.length, 'Complete these fields first: ' + missing.join(', ') + '.');
      const v = needVisit_(ctx, p.VisitID);
      check_(v.Status === 'PLANNED' || verifyState_(v) === 'REJECTED', 'This visit is already ' + v.Status.toLowerCase() + '.');
      if (v.Officer !== ctx.email && !ctx.perms['visit.plan']) throw appError_('DENIED', 'Only the assigned officer can complete this visit.');
      const date = date_(p.VisitDate, 'Visit date', true), next = date_(p.FollowUpDate, 'Follow-up date');
      check_(date <= today_(), 'Visit date cannot be in the future.');
      const reached = visitRule_(), counts = reached({ Status: 'COMPLETED', Outcome: trim_(p.Outcome) });
      check_(!counts || !Db_.all('Visits').some(x => x !== v && reached(x) && x.VisitDate === date && x.MerchantID === v.MerchantID && x.Officer === v.Officer), 'You already recorded a visit to this merchant on that date.');
      check_(!next || next >= date, 'Follow-up date must be after the visit.');
      needLookup_('VISIT_OUTCOME', p.Outcome, 'Outcome');
      Db_.update('Visits', v, { Status: 'COMPLETED', VisitDate: date, Outcome: p.Outcome, Notes: trim_(p.Notes), FollowUpDate: next, VerifyStatus: 'PENDING', VerifiedBy: '', VerifiedAt: '', CancelReason: '', CancelBy: '' });
      Db_.update('Merchants', Db_.must('Merchants', v.MerchantID), Object.assign({ FollowUpDate: next }, counts ? { LastVisitDate: date } : {}));
      audit_('visit.complete', 'Visits', v.VisitID, null, v);
    } },
    'visit.cancel': { perm: ['visit.plan', 'visit.record'], write: true, fn: (p, ctx) => {
      need_(p, { Reason: 'Reason' });
      const v = needVisit_(ctx, p.VisitID);
      check_(v.Status === 'PLANNED', 'Only planned visits can be cancelled.');
      if (ctx.perms['visit.plan']) {
        closeCancel_(v, p.Reason);
        audit_('visit.cancel', 'Visits', v.VisitID, null, { reason: p.Reason });
        notify_(v.Officer, 'VISIT', 'Visit ' + v.VisitID + ' was cancelled: ' + trim_(p.Reason), 'VISIT', v.VisitID);
        return { cancelled: true };
      }
      check_(!v.CancelReason, 'A supervisor has already been asked to cancel this visit.');
      Db_.update('Visits', v, { CancelReason: trim_(p.Reason), CancelBy: currentUser_() });
      audit_('visit.cancelRequest', 'Visits', v.VisitID, null, { reason: p.Reason });
      notify_(managersFor_('visit.plan', Db_.get('Merchants', v.MerchantID)), 'VISIT', 'Visit ' + v.VisitID + ': approval needed to cancel', 'VISIT', v.VisitID);
      return { cancelled: false };
    } },
    'visit.cancelDecide': { perm: 'visit.plan', write: true, fn: (p, ctx) => {
      const v = needVisit_(ctx, p.VisitID), reason = v.CancelReason, by = v.CancelBy;
      check_(v.Status === 'PLANNED' && reason, 'There is no cancellation request for this visit.');
      separate_(ctx, by, 'You cannot approve your own request.');
      if (!p.approve) need_(p, { Comment: 'Reason' });
      if (p.approve) closeCancel_(v, reason); else Db_.update('Visits', v, { CancelReason: '', CancelBy: '' });
      approval_('VISIT', v.VisitID, 'CANCEL', p.approve ? 'APPROVED' : 'REJECTED', trim_(p.Comment));
      audit_('visit.cancelDecide', 'Visits', v.VisitID, { reason: reason, requestedBy: by }, { approved: !!p.approve, comment: p.Comment });
      notify_([v.Officer, by], 'VISIT', 'Cancelling visit ' + v.VisitID + ' was ' + (p.approve ? 'approved' : 'not approved: ' + trim_(p.Comment)), 'VISIT', v.VisitID);
    } },
    'deploy.list': { perm: ['deploy.record', 'deploy.verify', 'report.view'], fn: (p, ctx) => page_(deploymentRows_(ctx, p), p, ['DeploymentID', 'MerchantID', 'DBAName', 'Officer', 'RequestID']) },
    'deploy.get': { perm: ['deploy.record', 'deploy.verify', 'report.view'], fn: (p, ctx) => {
      const d = needDeployment_(ctx, p.id);
      return { deployment: Object.assign({}, d, { DBAName: (Db_.get('Merchants', d.MerchantID) || {}).DBAName }), lines: Db_.all('DeploymentLines').filter(l => l.DeploymentID === d.DeploymentID).map(l => Object.assign({ ItemName: (Db_.get('Items', l.ItemCode) || {}).ItemName }, l)), evidence: Db_.all('Attachments').filter(a => a.RefType === 'DEPLOYMENT' && a.RefID === d.DeploymentID).length };
    } },
    'deploy.create': { perm: 'deploy.record', write: true, fn: createDeployment_ },
    'deploy.submit': { perm: 'deploy.record', write: true, fn: (p, ctx) => {
      const d = needDeployment_(ctx, p.id, ['DRAFT']);
      if (plainEmail_(d.Officer) !== ctx.email) throw appError_('DENIED', 'Only the officer who recorded this deployment can submit it.');
      check_(!setting_('REQUIRE_DEPLOY_EVIDENCE') || Db_.all('Attachments').some(a => a.RefType === 'DEPLOYMENT' && a.RefID === d.DeploymentID), 'Attach deployment evidence before submitting.');
      Db_.update('Deployments', d, { Status: 'PENDING' });
      audit_('deploy.submit', 'Deployments', d.DeploymentID, null, { status: 'PENDING' });
      notify_(usersWith_('deploy.verify'), 'DEPLOYMENT', 'Deployment ' + d.DeploymentID + ' is waiting for verification', 'DEPLOYMENT', d.DeploymentID);
      return { id: d.DeploymentID, status: d.Status };
    } },
    'deploy.discard': { perm: 'deploy.record', write: true, fn: (p, ctx) => {
      const d = needDeployment_(ctx, p.id, ['DRAFT']);
      if (plainEmail_(d.Officer) !== ctx.email) throw appError_('DENIED', 'Only the officer who recorded this deployment can discard it.');
      Db_.update('Deployments', d, { Status: 'DISCARDED' });
      audit_('deploy.discard', 'Deployments', d.DeploymentID, null, { status: 'DISCARDED' });
    } },
    'deploy.verify': { perm: 'deploy.verify', write: true, fn: verifyDeployment_ },
    'target.list': { perm: ['target.manage', 'report.view'], fn: () => newest_(Db_.all('Targets')) },
    'target.save': { perm: 'target.manage', write: true, fn: p => {
      check_(/^\d{4}-(0[1-9]|1[0-2])$/.test(p.Period || ''), 'Choose a month.');
      const branch = trim_(p.BranchCode), officer = trim_(p.Officer).toLowerCase(), id = [p.Period, branch || '*', officer || '*'].join('|');
      if (branch) needLookup_('BRANCH', branch, 'Branch');
      save_('Targets', id, { TargetID: id, Period: p.Period, BranchCode: branch, Officer: officer, NewTarget: qty_(p.NewTarget || 0, 'New target', true), ReplacementTarget: qty_(p.ReplacementTarget || 0, 'Replacement target', true) }, !Db_.get('Targets', id), 'target.save');
    } }
  };
}
