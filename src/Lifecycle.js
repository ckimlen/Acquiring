/**
 * Merchant lifecycle: inactivity detection, reviews and termination.
 * A trigger only ever opens a REVIEW. A merchant becomes TERMINATED solely through finishTermination_().
 * Suspected-fraud reviews are restricted: only risk, approvers and the reporter can see that they exist.
 */
const TRIGGERS_ = {
  'INACTIVE 3-6 MONTHS': { stage: 'OFFICER REVIEW', days: 'REVIEW_DAYS' }, 'INACTIVE OVER 6 MONTHS': { stage: 'OFFICER REVIEW', days: 'REVIEW_DAYS' },
  'SUSPICIOUS MERCHANT': { stage: 'RISK REVIEW', days: 'RISK_REVIEW_DAYS' }, 'SUSPECTED FRAUD': { stage: 'RISK REVIEW', days: 'FRAUD_REVIEW_DAYS', restricted: true },
  'MERCHANT REQUEST': { stage: 'OFFICER REVIEW', days: 'REVIEW_DAYS' }, 'POLICY REASON': { stage: 'OFFICER REVIEW', days: 'REVIEW_DAYS' }
};
const STAGE_BY_ = { 'OFFICER REVIEW': 'OfficerBy', 'SUPERVISOR REVIEW': 'SupervisorBy', 'RISK REVIEW': 'RiskBy', APPROVAL: 'ApprovedBy' };

function addMonths_(iso, n) {
  const d = new Date(iso + 'T00:00:00Z'), day = d.getUTCDate();
  d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + n);
  d.setUTCDate(Math.min(day, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()));
  return d.toISOString().slice(0, 10);
}

/** ACTIVE, INACTIVE (3-6 months), LONG (over 6), NEVER, NO DATA, or STALE when the activity file is too old to judge. */
function activityOf_(m, today) {
  if (!m.ActivityAsOf) return 'NO DATA';
  if (daysBetween_(m.ActivityAsOf, today) > setting_('ACTIVITY_MAX_AGE')) return 'STALE';
  if (!m.LastTransactionDate) return 'NEVER';
  if (m.LastTransactionDate < addMonths_(today, -setting_('LONG_INACTIVE_MONTHS'))) return 'LONG';
  return m.LastTransactionDate <= addMonths_(today, -setting_('INACTIVE_MONTHS')) ? 'INACTIVE' : 'ACTIVE';
}

const LIVE_MERCHANT_ = ['ACTIVE', 'INACTIVE'];
/** Risk staff and approvers see everything on a restricted review; its reporter sees only that it exists. */
function fullReview_(ctx, r) { return !r.Restricted || !!(ctx.perms['risk.review'] || ctx.perms['lifecycle.approve']); }
function canReview_(ctx, r) {
  if (plainEmail_(r.CreatedBy) === ctx.email) return true;
  if (r.Restricted) return !!(ctx.perms['risk.review'] || ctx.perms['lifecycle.approve']) && canMerchant_(ctx, Db_.get('Merchants', r.MerchantID));
  return r.Officer === ctx.email || canMerchant_(ctx, Db_.get('Merchants', r.MerchantID));
}
function needReview_(ctx, id) {
  const r = Db_.must('Reviews', id, 'Review');
  if (!canReview_(ctx, r)) throw appError_('NOT_FOUND', 'Review "' + id + '" was not found.');   // never confirm a restricted review exists
  return r;
}
function reviewActors_(r, m) {
  if (r.Stage === 'OFFICER REVIEW') return [r.Officer];
  const perm = r.Stage === 'RISK REVIEW' ? 'risk.review' : r.Stage === 'APPROVAL' ? 'lifecycle.approve' : r.Restricted ? 'risk.review' : 'lifecycle.manage';
  return managersFor_(perm, m);
}
function canActReview_(ctx, r) {
  if (r.Stage === 'CLOSED') return false;
  if (r.Stage === 'OFFICER REVIEW') return r.Officer === ctx.email || !!ctx.perms['lifecycle.manage'];
  if (r.Stage === 'RISK REVIEW') return !!ctx.perms['risk.review'];
  if (r.Stage === 'APPROVAL') return !!ctx.perms['lifecycle.approve'];
  return !!ctx.perms[r.Restricted ? 'risk.review' : 'lifecycle.manage'];
}
function tellReview_(r, m) { notify_(reviewActors_(r, m), 'LIFECYCLE', r.Restricted ? 'Urgent restricted review ' + r.ReviewID + ' needs your action' : 'Review ' + r.ReviewID + ' for ' + m.DBAName + ' is at ' + r.Stage.toLowerCase(), 'REVIEW', r.ReviewID); }

function openReview_(m, trigger, details, source) {
  const t = TRIGGERS_[trigger], stage = t.stage === 'OFFICER REVIEW' && !m.AssignedOfficer ? 'SUPERVISOR REVIEW' : t.stage;
  const r = Db_.insert('Reviews', { ReviewID: nextId_('REV'), MerchantID: m.MerchantID, Trigger: trigger, Restricted: !!t.restricted, Details: details, LastTransactionDate: m.LastTransactionDate, Stage: stage, Officer: t.restricted ? '' : m.AssignedOfficer, OpenedDate: today_(), DueDate: addDays_(today_(), setting_(t.days)), Source: source });
  approval_('REVIEW', r.ReviewID, 'OPENED', trigger, details);
  audit_('review.open', 'Reviews', r.ReviewID, null, t.restricted ? { restricted: true } : { merchant: m.MerchantID, trigger: trigger, source: source });
  return r;
}

/** Opens reviews for merchants whose own, recent activity data shows no transactions. Never changes merchant status. */
function scanInactive_() {
  Db_.load(['Merchants', 'Reviews', 'Settings', 'Users', 'Roles']);
  const today = today_(), by = group_(Db_.all('Reviews'), 'MerchantID'), made = [];
  Db_.all('Merchants').filter(m => LIVE_MERCHANT_.indexOf(m.Status) >= 0).forEach(m => {
    const a = activityOf_(m, today);
    if (a !== 'INACTIVE' && a !== 'LONG') return;
    const trigger = a === 'LONG' ? 'INACTIVE OVER 6 MONTHS' : 'INACTIVE 3-6 MONTHS', mine = by[m.MerchantID] || [], open = mine.find(r => r.Stage !== 'CLOSED' && !r.Restricted);
    if (open) {
      if (open.Trigger === 'INACTIVE 3-6 MONTHS' && a === 'LONG') { Db_.update('Reviews', open, { Trigger: trigger }); approval_('REVIEW', open.ReviewID, 'UPDATED', trigger, 'Now inactive for over ' + setting_('LONG_INACTIVE_MONTHS') + ' months'); }
      return;
    }
    // A merchant that was reviewed and kept is not raised again for a while, unless it has since become long-term inactive.
    if (mine.some(r => r.Outcome === 'RETAINED' && r.Trigger === trigger && daysBetween_(localDate_(r.ClosedAt), today) < setting_('RETAIN_DAYS'))) return;
    made.push(openReview_(m, trigger, 'No transactions since ' + m.LastTransactionDate + ' (activity data as of ' + m.ActivityAsOf + ')', 'AUTO'));
  });
  const g = group_(made.filter(r => r.Officer), 'Officer');
  Object.keys(g).forEach(o => notify_(o, 'LIFECYCLE', g[o].length + ' inactive merchant(s) need your review', 'REVIEW', ''));
  if (made.length) notify_(usersWith_('lifecycle.manage').filter(e => { const u = Db_.get('Users', e); return made.some(r => canMerchant_({ email: e, scope: u.Scope, branches: csv_(u.Branches) }, Db_.get('Merchants', r.MerchantID))); }), 'LIFECYCLE', 'New inactivity reviews were opened for your merchants', 'REVIEW', '');
  return made.length;
}

function createReview_(p, ctx) {
  need_(p, { MerchantID: 'Merchant', Trigger: 'Reason for review', Details: 'Details' });
  const m = needMerchant_(ctx, p.MerchantID);
  check_(TRIGGERS_[p.Trigger], 'Choose a reason for the review.');
  check_(m.Status !== 'TERMINATED', 'This merchant is already terminated.');
  noCard_(p.Details, 'Details');
  const dup = Db_.all('Reviews').find(r => r.MerchantID === m.MerchantID && r.Stage !== 'CLOSED' && canReview_(ctx, r) && (r.Restricted || !TRIGGERS_[p.Trigger].restricted));
  check_(!dup, 'Review ' + (dup && dup.ReviewID) + ' is already open for this merchant.');
  const r = openReview_(m, p.Trigger, trim_(p.Details), 'MANUAL');
  tellReview_(r, m);
  return { id: r.ReviewID, stage: r.Stage };
}

function liabilities_(merchantId) {
  return {
    assets: Db_.all('Assets').filter(a => a.MerchantID === merchantId && a.Status === 'DEPLOYED').map(a => a.Identifier),
    refunds: Db_.all('Refunds').filter(r => r.MerchantID === merchantId && OPEN_REFUND_.indexOf(r.Status) >= 0).map(r => r.RefundID),
    disputes: Db_.all('Disputes').filter(d => d.MerchantID === merchantId && d.Status !== 'CLOSED').map(d => d.DisputeID),
    cases: Db_.all('Cases').filter(c => c.MerchantID === merchantId && OPEN_CASE_.indexOf(c.Status) >= 0).map(c => c.CaseID)
  };
}

/** An inactive merchant that has started trading again must not be terminated for inactivity. */
function checkInactive_(r, m) { check_(r.Trigger.indexOf('INACTIVE') !== 0 || activityOf_(m, today_()) !== 'ACTIVE', 'This merchant has traded again (last transaction ' + m.LastTransactionDate + '). Keep the merchant instead.'); }

/** decision: TERMINATE or RETAIN (a recommendation until APPROVAL), or RETURN. */
function decideReview_(p, ctx) {
  const r = needReview_(ctx, p.id), m = Db_.must('Merchants', r.MerchantID, 'Merchant'), stage = r.Stage, by = STAGE_BY_[stage];
  check_(by, 'This review is at ' + stage.toLowerCase() + '.');
  if (!canActReview_(ctx, r)) throw appError_('DENIED', 'You cannot act on this review at ' + stage.toLowerCase() + '.');
  separate_(ctx, [r.OfficerBy, r.SupervisorBy, r.RiskBy].concat(stage === 'APPROVAL' && r.Source === 'MANUAL' ? r.CreatedBy : []), 'Each step of a review must be done by a different person.');
  need_(p, { Comment: 'Findings' });
  noCard_(p.Comment, 'Findings');
  check_(['TERMINATE', 'RETAIN', 'RETURN'].indexOf(p.decision) >= 0, 'Choose a decision.');
  if (p.decision === 'TERMINATE') checkInactive_(r, m);
  const f = {};
  if (p.decision === 'RETURN') {
    const back = stage === 'SUPERVISOR REVIEW' && r.OfficerBy ? 'OFFICER REVIEW' : stage === 'RISK REVIEW' && r.SupervisorBy ? 'SUPERVISOR REVIEW' : stage === 'APPROVAL' ? (r.RiskBy ? 'RISK REVIEW' : 'SUPERVISOR REVIEW') : '';
    check_(back, 'There is no earlier step to return this review to.');
    f.Stage = back; f[STAGE_BY_[back]] = '';
  } else {
    f[by] = currentUser_(); f.Recommendation = p.decision;
    if (stage === 'OFFICER REVIEW') f.Stage = 'SUPERVISOR REVIEW';
    else if (stage === 'RISK REVIEW') f.Stage = 'APPROVAL';
    else if (p.decision === 'RETAIN') Object.assign(f, { Stage: 'CLOSED', Outcome: 'RETAINED', ClosedAt: nowIso_() });
    else if (stage === 'APPROVAL') f.Stage = 'NOTIFICATION';
    else { const l = liabilities_(m.MerchantID); f.Stage = p.NeedRisk || l.disputes.length || l.refunds.length ? 'RISK REVIEW' : 'APPROVAL'; }
  }
  Db_.update('Reviews', r, f);
  approval_('REVIEW', r.ReviewID, stage, p.decision, trim_(p.Comment));
  audit_('review.decide', 'Reviews', r.ReviewID, { stage: stage }, { stage: r.Stage, decision: p.decision });
  if (r.Stage !== 'CLOSED') tellReview_(r, m);
  return { id: r.ReviewID, stage: r.Stage };
}

function recordNotice_(p, ctx) {
  const r = needReview_(ctx, p.id);
  check_(r.Stage === 'NOTIFICATION', 'This review is at ' + r.Stage.toLowerCase() + '.');
  if (!canActReview_(ctx, r)) throw appError_('DENIED', 'You cannot record this notice.');
  need_(p, { NoticeDate: 'Notice date', NoticeMethod: 'How the merchant was notified', EffectiveDate: 'Termination date' });
  const sent = date_(p.NoticeDate, 'Notice date', true), eff = date_(p.EffectiveDate, 'Termination date', true), days = setting_('NOTICE_DAYS');
  check_(sent <= today_(), 'Notice date cannot be in the future.');
  check_(eff >= sent, 'The termination date cannot be before the notice.');
  // Merchant requests and restricted cases may end sooner, but the reason is recorded.
  if (daysBetween_(sent, eff) < days) {
    check_(r.Restricted || r.Trigger === 'MERCHANT REQUEST' || r.Trigger === 'SUSPICIOUS MERCHANT', 'The merchant must have at least ' + days + ' days of notice.');
    need_(p, { Comment: 'A reason for the shorter notice' });
  }
  Db_.update('Reviews', r, { Stage: 'TERMINATION', NoticeDate: sent, NoticeMethod: trim_(p.NoticeMethod), NoticeReference: trim_(p.NoticeReference), EffectiveDate: eff, DueDate: eff });
  approval_('REVIEW', r.ReviewID, 'NOTIFICATION', 'NOTICE SENT', trim_(p.Comment));
  audit_('review.notice', 'Reviews', r.ReviewID, null, pick_(r, ['NoticeDate', 'NoticeMethod', 'EffectiveDate']));
  return { id: r.ReviewID, stage: r.Stage };
}

function finishTermination_(p, ctx) {
  const r = needReview_(ctx, p.id), m = Db_.must('Merchants', r.MerchantID, 'Merchant');
  check_(r.Stage === 'TERMINATION', 'This review is at ' + r.Stage.toLowerCase() + '.');
  if (!canActReview_(ctx, r)) throw appError_('DENIED', 'You cannot complete this termination.');
  check_(p.stop || today_() >= r.EffectiveDate, 'The termination date is ' + r.EffectiveDate + '. It cannot be completed earlier.');
  if (p.stop) {
    need_(p, { Comment: 'Reason' });
    Db_.update('Reviews', r, { Stage: 'CLOSED', Outcome: 'RETAINED', ClosedAt: nowIso_() });
  } else {
    checkInactive_(r, m);
    const was = m.Status, l = liabilities_(m.MerchantID), open = Object.keys(l).filter(k => l[k].length).map(k => l[k].length + ' ' + { assets: 'terminal(s) or SIM(s) not returned', refunds: 'open refund(s)', disputes: 'open dispute(s)', cases: 'open case(s)' }[k]);
    check_(!open.length || trim_(p.Comment), 'Still outstanding: ' + open.join(', ') + '. Clear these first, or explain in the comment how they will be handled.');
    Db_.update('Merchants', m, { Status: 'TERMINATED', TerminatedDate: today_(), FollowUpDate: '' });
    Db_.all('Visits').filter(v => v.MerchantID === m.MerchantID && v.Status === 'PLANNED').forEach(v => Db_.update('Visits', v, { Status: 'CANCELLED', Notes: trim_(v.Notes + ' Cancelled: merchant terminated') }));
    Db_.update('Reviews', r, { Stage: 'CLOSED', Outcome: 'TERMINATED', ClosedAt: nowIso_(), Outstanding: open.join(', ') });
    audit_('merchant.terminate', 'Merchants', m.MerchantID, { Status: was }, { Status: 'TERMINATED', review: r.ReviewID, outstanding: open });
    if (Db_.all('Reviews').some(x => x.MerchantID === m.MerchantID && x.Stage !== 'CLOSED')) notify_(managersFor_('risk.review', m), 'LIFECYCLE', 'A merchant with an open review was terminated (' + m.MerchantID + ')', 'REVIEW', '');
  }
  approval_('REVIEW', r.ReviewID, 'TERMINATION', r.Outcome, trim_(p.Comment));
  audit_('review.close', 'Reviews', r.ReviewID, null, { outcome: r.Outcome });
  return { id: r.ReviewID, outcome: r.Outcome };
}

function reviewRows_(ctx, f) {
  const today = today_();
  return newest_(Db_.all('Reviews')).filter(r => canReview_(ctx, r)).map(r => {
    const m = Db_.get('Merchants', r.MerchantID) || {}, open = r.Stage !== 'CLOSED';
    if (!fullReview_(ctx, r)) r = Object.assign({}, r, { Stage: open ? 'RESTRICTED' : 'CLOSED', Outcome: open ? '' : 'CLOSED', Recommendation: '', RiskBy: '', ApprovedBy: '', NoticeDate: '', EffectiveDate: '', Outstanding: '' });
    return Object.assign({}, r, { DBAName: m.DBAName, BranchCode: m.BranchCode, State: open ? r.Stage : r.Outcome, Overdue: open && r.DueDate < today ? 'Yes' : '', MyTurn: open && canActReview_(ctx, r) && (r.Stage !== 'OFFICER REVIEW' || r.Officer === ctx.email) });
  }).filter(r => (!f.stage || (f.stage === 'OPEN' ? r.Stage !== 'CLOSED' : f.stage === 'OVERDUE' ? r.Overdue : r.State === f.stage)) && (!f.trigger || r.Trigger === f.trigger) && (!f.mine || r.MyTurn) && (!f.branch || r.BranchCode === f.branch) && (!f.officer || r.Officer === f.officer) && inRange_(r.OpenedDate, f));
}
function activityRows_(ctx, f) {
  const today = today_(), label = { ACTIVE: 'Active', INACTIVE: 'No transactions 3-6 months', LONG: 'No transactions over 6 months', NEVER: 'Never transacted', 'NO DATA': 'No activity data', STALE: 'Activity data too old' };
  return Db_.all('Merchants').filter(m => LIVE_MERCHANT_.indexOf(m.Status) >= 0 && canMerchant_(ctx, m) && (!f.branch || m.BranchCode === f.branch) && (!f.officer || m.AssignedOfficer === f.officer))
    .map(m => Object.assign({}, m, { Activity: label[activityOf_(m, today)], DaysInactive: m.LastTransactionDate ? Math.max(daysBetween_(m.LastTransactionDate, today), 0) : '' }));
}

function lifecycleRoutes_() {
  const see = ['lifecycle.view', 'lifecycle.manage', 'risk.review', 'lifecycle.approve'];
  return {
    'review.list': { perm: see, fn: (p, ctx) => page_(reviewRows_(ctx, p), p, ['ReviewID', 'MerchantID', 'DBAName', 'Trigger', 'Officer']) },
    'review.get': { perm: see, fn: (p, ctx) => {
      const r = needReview_(ctx, p.id), full = fullReview_(ctx, r);
      if (!full) return { review: Object.assign({}, r, { DBAName: Db_.get('Merchants', r.MerchantID).DBAName, State: r.Stage === 'CLOSED' ? 'CLOSED' : 'WITH RISK TEAM', Outcome: '', Recommendation: '', RiskBy: '', ApprovedBy: '', Stage: r.Stage === 'CLOSED' ? 'CLOSED' : 'RESTRICTED' }), canAct: false, events: [], outstanding: { assets: [], refunds: [], disputes: [], cases: [] } };
      return { review: reviewRows_(ctx, {}).find(x => x.ReviewID === r.ReviewID), canAct: canActReview_(ctx, r), events: Db_.all('Approvals').filter(a => a.RefType === 'REVIEW' && a.RefID === r.ReviewID), outstanding: liabilities_(r.MerchantID), noticeDays: setting_('NOTICE_DAYS') };
    } },
    'review.create': { perm: ['lifecycle.view', 'lifecycle.manage', 'risk.review'], write: true, fn: createReview_ },
    'review.decide': { perm: see, write: true, fn: decideReview_ },
    'review.notice': { perm: ['lifecycle.manage', 'risk.review'], write: true, fn: recordNotice_ },
    'review.finish': { perm: ['lifecycle.manage', 'risk.review'], write: true, fn: finishTermination_ },
    'review.scan': { perm: 'lifecycle.manage', write: true, fn: () => { const n = scanInactive_(); audit_('review.scan', 'Reviews', 'scan', null, { opened: n }); return { opened: n }; } }
  };
}
