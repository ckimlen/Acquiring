/**
 * Field operations: daily visit targets and schedules, visit verification, merchant cases
 * (complaints, SmartPOS and KHQR issues), competitor activity, Telegram records and management insight.
 *
 * The headline KPI is VERIFIED visits: distinct merchants per officer per day, completed and confirmed by a supervisor.
 */
const TARGET_ROLES_ = { MSO: 'TARGET_MSO', SRO: 'TARGET_SRO' };
const CASE_LISTS_ = { COMPLAINT: 'COMPLAINT_TYPE', 'SERVICE FEEDBACK': 'FEEDBACK_TYPE', SMARTPOS: 'SMARTPOS_ISSUE', KHQR: 'KHQR_ISSUE' };
const OPEN_CASE_ = ['OPEN', 'IN PROGRESS', 'PENDING MERCHANT', 'PENDING IT/VENDOR', 'REOPENED'];

function addDays_(iso, n) { return new Date(Date.parse(iso + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10); }
function daysBetween_(a, b) { return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000); }
function dateRange_(from, to, max) {
  from = date_(from, 'From date', true); to = date_(to, 'To date', true);
  check_(from <= to, 'The end date must be on or after the start date.');
  check_(daysBetween_(from, to) < max, 'Choose a period of ' + max + ' days or fewer.');
  const out = [];
  for (let d = from; d <= to; d = addDays_(d, 1)) out.push(d);
  return out;
}

// ---------- targets ----------
/** Returns target(officer, date): role target on working days, replaced by an approved exception. */
function targetLookup_() {
  const days = csv_(setting_('WORKING_DAYS')), holidays = csv_(setting_('HOLIDAYS')), base = {}, role = {}, since = {};
  Object.keys(TARGET_ROLES_).forEach(r => { base[r] = setting_(TARGET_ROLES_[r]); });
  Db_.all('Users').forEach(u => { role[u.Email] = u.Role; since[u.Email] = localDate_(u.CreatedAt); });
  const ex = group_(Db_.all('TargetExceptions').filter(x => x.Status === 'APPROVED'), 'Officer');
  const change = (officer, date) => (ex[officer] || []).filter(e => e.FromDate <= date && e.ToDate >= date).pop();
  const target = (officer, date) => {
    const weekday = String(new Date(date + 'T00:00:00Z').getUTCDay() || 7);
    if (days.indexOf(weekday) < 0 || holidays.indexOf(date) >= 0 || date < since[officer]) return 0;
    const x = change(officer, date);
    return x ? x.Target : base[role[officer]] || 0;
  };
  target.reason = (officer, date) => (change(officer, date) || {}).Reason || '';
  return target;
}

/** Officers with a daily target whom this user may see. */
function team_(ctx, f) {
  f = f || {};
  const portfolio = {};
  if (ctx.scope === 'BRANCH') Db_.all('Merchants').forEach(m => { if (m.AssignedOfficer && canMerchant_(ctx, m)) portfolio[m.AssignedOfficer] = true; });
  return Db_.all('Users').filter(u => u.Active && TARGET_ROLES_[u.Role] && (!f.officer || u.Email === f.officer) && (!f.branch || csv_(u.Branches).indexOf(f.branch) >= 0 || Db_.all('Merchants').some(m => m.AssignedOfficer === u.Email && m.BranchCode === f.branch)) &&
    (ctx.scope === 'ALL' || u.Email === ctx.email || (ctx.scope === 'BRANCH' && (portfolio[u.Email] || csv_(u.Branches).some(b => ctx.branches.indexOf(b) >= 0)))));
}
/** Target changes for officers in this user's team. */
function targetChanges_(ctx) {
  const mine = {};
  team_(ctx).forEach(u => { mine[u.Email] = true; });
  return newest_(Db_.all('TargetExceptions')).filter(x => mine[x.Officer] || canRecord_(ctx, x.Officer));
}
function needTeam_(ctx, email) {
  const u = team_(ctx).find(x => x.Email === trim_(email).toLowerCase());
  check_(u, trim_(email) + ' is not an active officer with a daily target in your team.');
  return u;
}
function verifyState_(v) { return v.Status === 'COMPLETED' ? v.VerifyStatus || 'PENDING' : ''; }

/** Visits with evidence attached to the visit itself or to a deployment made during it. */
function visitEvidence_() {
  const out = {};
  Db_.all('Attachments').forEach(a => {
    if (a.RefType === 'VISIT') out[a.RefID] = true;
    else if (a.RefType === 'DEPLOYMENT') { const d = Db_.get('Deployments', a.RefID); if (d && d.VisitID) out[d.VisitID] = true; }
  });
  return out;
}

/**
 * One row per officer and day; each merchant counts once a day.
 * Completed, pending and verified only include visits that reached the merchant (visitRule_).
 * A visit carried forward still shows as planned and not visited on its first date.
 */
function officerDays_(ctx, days, f) {
  Db_.load(['Users', 'Settings', 'Merchants', 'Visits', 'TargetExceptions', 'Attachments', 'Deployments']);
  const target = targetLookup_(), reached = visitRule_(), proof = visitEvidence_(), today = today_(), first = days[0], last = days[days.length - 1], cell = {}, size = o => Object.keys(o).length;
  const blank = () => ({ planned: {}, met: {}, failed: {}, done: {}, ok: {}, proof: {}, back: 0, no: 0 }), inside = d => d >= first && d <= last;
  const at = (o, d) => cell[o + '|' + d] = cell[o + '|' + d] || blank();
  Db_.all('Visits').forEach(v => {
    if (v.Status === 'CANCELLED') return;
    const s = verifyState_(v), good = reached(v) && s !== 'REJECTED', id = v.MerchantID;
    if (inside(v.PlannedDate)) { const c = at(v.Officer, v.PlannedDate); c.planned[id] = true; if (good) c.met[id] = true; else if (v.Status === 'COMPLETED' && s !== 'REJECTED') c.failed[id] = true; }
    if (v.OriginalDate && v.OriginalDate !== v.PlannedDate && inside(v.OriginalDate)) at(v.Officer, v.OriginalDate).planned[id] = true;
    if (v.Status !== 'COMPLETED' || !inside(v.VisitDate)) return;
    const c = at(v.Officer, v.VisitDate);
    if (s === 'REJECTED') { c.back++; return; }
    if (!good) { c.no++; return; }
    c.done[id] = true;
    if (proof[v.VisitID]) c.proof[id] = true;
    if (s === 'VERIFIED') c.ok[id] = true;
  });
  const out = [];
  team_(ctx, f).forEach(u => days.forEach(d => {
    const c = cell[u.Email + '|' + d] || blank(), done = size(c.done), ok = size(c.ok), missed = Object.keys(c.planned).filter(m => !c.met[m] && (d < today || c.failed[m])).length;
    out.push({ Officer: u.Email, Name: u.Name, Role: u.Role, Date: d, Target: target(u.Email, d), Planned: size(c.planned), PlanDone: size(c.met), NotVisited: missed, Completed: done, Pending: done - ok, Verified: ok, Rejected: c.back, Unsuccessful: c.no, WithEvidence: size(c.proof), TargetReason: target.reason(u.Email, d) });
  }));
  return out;
}

function performance_(ctx, days, f) {
  const rows = officerDays_(ctx, days, f), by = group_(rows, 'Officer'), seen = {}, mine = {}, reached = visitRule_(), pct = (n, of) => of ? Math.round(n / of * 100) : 0;
  Db_.all('Merchants').forEach(m => { if (m.Status === 'ACTIVE' && m.AssignedOfficer) mine[m.AssignedOfficer] = (mine[m.AssignedOfficer] || 0) + 1; });
  Db_.all('Visits').forEach(v => {
    const m = Db_.get('Merchants', v.MerchantID);
    if (verifyState_(v) === 'VERIFIED' && reached(v) && v.VisitDate >= days[0] && v.VisitDate <= days[days.length - 1] && m && m.Status === 'ACTIVE' && m.AssignedOfficer === v.Officer) (seen[v.Officer] = seen[v.Officer] || {})[v.MerchantID] = true;
  });
  return Object.keys(by).map(o => {
    const r = by[o], t = sum_(r, 'Target'), ok = sum_(r, 'Verified'), done = sum_(r, 'Completed'), planned = sum_(r, 'Planned'), covered = Object.keys(seen[o] || {}).length;
    return { Officer: o, Name: r[0].Name, Role: r[0].Role, WorkingDays: r.filter(x => x.Target).length, Target: t, Planned: planned, Completed: done, PlanCompletionPct: pct(sum_(r, 'PlanDone'), planned), NotVisited: sum_(r, 'NotVisited'), Unsuccessful: sum_(r, 'Unsuccessful'), Pending: sum_(r, 'Pending'), Rejected: sum_(r, 'Rejected'), Verified: ok, AchievementPct: pct(ok, t), EvidencePct: pct(sum_(r, 'WithEvidence'), done), Portfolio: mine[o] || 0, Covered: covered, CoveragePct: pct(covered, mine[o]) };
  }).sort((a, b) => b.AchievementPct - a.AchievementPct);
}

// ---------- schedule ----------
/**
 * Fills each officer's working days up to target from their own active merchants.
 * Order: overdue visits (carried forward), due follow-ups and open cases, KHQR replacement due, then longest unvisited.
 */
function generateSchedule_(p, ctx) {
  const today = today_(), days = dateRange_(p.from, p.to, 31);
  check_(days[0] >= today, 'Schedules can only be created for today or later.');
  need_(p, { Purpose: 'Purpose' });
  needLookup_('VISIT_PURPOSE', p.Purpose, 'Purpose');
  if (p.Segment) needLookup_('SEGMENT', p.Segment, 'Segment');
  check_(Array.isArray(p.officers) && p.officers.length, 'Choose at least one officer.');
  Db_.load(['Users', 'Settings', 'Merchants', 'Visits', 'TargetExceptions', 'Cases']);
  const target = targetLookup_(), gap = setting_('MIN_REVISIT_DAYS'), visits = group_(Db_.all('Visits'), 'Officer'), out = [], hot = {};
  Db_.all('Cases').forEach(c => { if (OPEN_CASE_.indexOf(c.Status) >= 0) hot[c.MerchantID] = true; });
  const lastBy = {}, plannedBy = {}, busy = {}, reached = visitRule_();
  Db_.all('Visits').forEach(v => {
    if (v.Status !== 'CANCELLED') busy[v.MerchantID + '|' + visitDay_(v)] = true;
    if (reached(v) && v.VisitDate > (lastBy[v.MerchantID] || '')) lastBy[v.MerchantID] = v.VisitDate;
    if (v.Status === 'PLANNED') plannedBy[v.MerchantID] = true;
  });
  let created = 0, moved = 0;
  p.officers.filter((o, i, a) => a.indexOf(o) === i).forEach(email => {
    const u = needTeam_(ctx, email), mine = visits[u.Email] || [];
    const late = p.carry === false ? [] : mine.filter(v => v.Status === 'PLANNED' && !v.CancelReason && v.PlannedDate < today).sort((a, b) => a.PlannedDate < b.PlannedDate ? -1 : 1);
    const pool = Db_.all('Merchants').filter(m => m.AssignedOfficer === u.Email && m.Status === 'ACTIVE' && (!p.Segment || m.Segment === p.Segment) && canMerchant_(ctx, m) && !plannedBy[m.MerchantID]).map(m => {
      const last = lastBy[m.MerchantID] || m.LastVisitDate || '';
      return { id: m.MerchantID, last: last, follow: m.FollowUpDate, hot: !!hot[m.MerchantID], rank: hot[m.MerchantID] ? 0 : m.KHQRStatus === 'REPLACEMENT DUE' ? 1 : 2, area: [m.Province, m.District, m.Commune].join('|') };
    });
    days.forEach(d => {
      const want = target(u.Email, d), have = mine.filter(v => (v.Status === 'PLANNED' || reached(v)) && visitDay_(v) === d).length;
      let room = Math.max(want - have, 0), n = 0, m = 0;
      if (want) while (room) {
        const i = late.findIndex(v => !busy[v.MerchantID + '|' + d]);
        if (i < 0) break;
        const v = late.splice(i, 1)[0];
        busy[v.MerchantID + '|' + d] = true;
        if (!p.preview) Db_.update('Visits', v, { PlannedDate: d, OriginalDate: v.OriginalDate || v.PlannedDate });
        room--; m++;
      }
      const due = x => x.follow && x.follow <= d;
      pool.filter(x => !busy[x.id + '|' + d] && (due(x) || !x.last || daysBetween_(x.last, d) >= gap))
        .sort((a, b) => (due(a) ? 0 : a.rank) - (due(b) ? 0 : b.rank) || (a.last < b.last ? -1 : a.last > b.last ? 1 : 0) || (a.area < b.area ? -1 : a.area > b.area ? 1 : 0))
        .slice(0, room).forEach(x => {
          x.last = d; x.follow = ''; x.rank = 2; n++; room--;
          if (!p.preview) Db_.insert('Visits', { VisitID: nextId_('VIS'), MerchantID: x.id, Officer: u.Email, PlannedDate: d, Purpose: p.Purpose, Status: 'PLANNED', Source: 'SCHEDULE' });
        });
      created += n; moved += m;
      check_(created <= 3000, 'This schedule is larger than 3,000 visits. Choose fewer officers or days.');
      out.push({ Officer: u.Email, Name: u.Name, Date: d, Target: want, Existing: have, Moved: m, Added: n, Short: room });
    });
  });
  if (!p.preview) {
    check_(created + moved, 'There is nothing to schedule. Assign more merchants to these officers or choose other dates.');
    audit_('schedule.generate', 'Visits', p.from + ' to ' + p.to, null, { officers: p.officers, created: created, moved: moved });
    p.officers.forEach(o => { const n = sum_(out.filter(x => x.Officer === o), x => x.Added + x.Moved); if (n) notify_(o, 'VISIT', n + ' visit(s) scheduled from ' + p.from + ' to ' + p.to, 'VISIT', ''); });
  }
  return { created: created, moved: moved, short: sum_(out, 'Short'), rows: out };
}

function verifyVisits_(p, ctx) {
  check_(Array.isArray(p.ids) && p.ids.length && p.ids.length <= 200, 'Select between 1 and 200 visits.');
  if (!p.approve) need_(p, { Comment: 'Reason' });
  p.ids.forEach(id => {
    const v = needVisit_(ctx, id);
    check_(verifyState_(v) === 'PENDING', id + ' is not waiting for verification.');
    separate_(ctx, v.Officer, 'You cannot verify your own visit (' + id + ').');
    Db_.update('Visits', v, { VerifyStatus: p.approve ? 'VERIFIED' : 'REJECTED', VerifiedBy: currentUser_(), VerifiedAt: nowIso_(), VerifyComment: trim_(p.Comment) });
    approval_('VISIT', id, 'VERIFY', v.VerifyStatus, trim_(p.Comment));
    if (!p.approve) notify_(v.Officer, 'VISIT', 'Visit ' + id + ' was sent back: ' + trim_(p.Comment), 'VISIT', id);
  });
  audit_('visit.verify', 'Visits', p.ids.length === 1 ? p.ids[0] : p.ids.length + ' visits', null, { ids: p.ids, approved: !!p.approve, comment: p.Comment });
  return { count: p.ids.length };
}

// ---------- merchant cases ----------
function canCase_(ctx, c) {
  return ctx.scope === 'ALL' || plainEmail_(c.CreatedBy) === ctx.email || c.AssignedTo === ctx.email || c.EscalatedTo === ctx.email || canMerchant_(ctx, Db_.get('Merchants', c.MerchantID));
}
function needCase_(ctx, id) {
  const c = Db_.must('Cases', id, 'Case');
  if (!canCase_(ctx, c)) throw appError_('DENIED', 'You do not have access to this case.');
  return c;
}
function caseEvent_(id, action, comment) { Db_.insert('CaseEvents', { EventID: Utilities.getUuid(), CaseID: id, At: nowIso_(), By: currentUser_(), Action: action, Comment: trim_(comment) }); }
function managersFor_(perm, merchant) {
  return usersWith_(perm).filter(e => { const u = Db_.get('Users', e); return canMerchant_({ email: e, scope: u.Scope, branches: csv_(u.Branches) }, merchant); });
}
function activeUser_(email, label) { const u = Db_.must('Users', trim_(email).toLowerCase(), label); check_(u.Active, label + ' is inactive.'); return u.Email; }

function createCase_(p, ctx) {
  need_(p, { MerchantID: 'Merchant', Category: 'Category', Severity: 'Priority', Description: 'Description', ReportedDate: 'Reported date' });
  const m = needMerchant_(ctx, p.MerchantID), category = enum_(p.Category, 'CaseCategory', 'Category'), severity = enum_(p.Severity, 'Severity', 'Priority'), date = date_(p.ReportedDate, 'Reported date', true);
  check_(date <= today_(), 'Reported date cannot be in the future.');
  if (CASE_LISTS_[category]) { need_(p, { SubType: 'Issue type' }); needLookup_(CASE_LISTS_[category], p.SubType, 'Issue type'); }
  const channel = p.VisitID ? 'VISIT' : p.TelegramID ? 'TELEGRAM' : trim_(p.Channel);
  need_({ Channel: channel }, { Channel: 'How it was reported' });
  if (p.VisitID) check_(needVisit_(ctx, p.VisitID).MerchantID === m.MerchantID, 'The visit belongs to a different merchant.');
  const serial = trim_(p.Identifier).toUpperCase();
  if (serial) { const a = Db_.get('Assets', assetKey_(serial)); check_(a && a.MerchantID === m.MerchantID, serial + ' is not recorded as deployed at this merchant.'); }
  const to = p.AssignedTo && ctx.perms['case.manage'] ? activeUser_(p.AssignedTo, 'Assigned person') : m.AssignedOfficer || ctx.email;
  const c = Db_.insert('Cases', { CaseID: nextId_('CAS'), MerchantID: m.MerchantID, VisitID: trim_(p.VisitID), TelegramID: trim_(p.TelegramID), Category: category, SubType: CASE_LISTS_[category] ? trim_(p.SubType) : '', Severity: severity, Description: trim_(p.Description), Identifier: serial, ReportedDate: date, DueDate: addDays_(date, setting_('SLA_' + severity)), AssignedTo: to, Status: 'OPEN', Channel: enum_(channel, 'CaseChannel', 'How it was reported') });
  linkTelegram_(ctx, p.TelegramID, 'CASE', c.CaseID);
  caseEvent_(c.CaseID, 'CREATED', '');
  audit_('case.create', 'Cases', c.CaseID, null, c);
  notify_(managersFor_('case.manage', m).concat(to), 'CASE', 'New ' + severity.toLowerCase() + ' priority case ' + c.CaseID + ' for ' + m.DBAName, 'CASE', c.CaseID);
  return { id: c.CaseID, status: c.Status };
}

function actOnCase_(p, ctx) {
  const c = needCase_(ctx, p.id), manage = !!ctx.perms['case.manage'], worker = manage || c.AssignedTo === ctx.email || c.EscalatedTo === ctx.email, before = pick_(c, ['Status', 'AssignedTo', 'DueDate', 'EscalationLevel']);
  const allow = (ok, statuses) => { if (!ok) throw appError_('DENIED', 'You cannot do this on case ' + c.CaseID + '.'); if (statuses) check_(statuses.indexOf(c.Status) >= 0, c.CaseID + ' is ' + c.Status.toLowerCase() + '.'); };
  if (p.action !== 'START' && p.action !== 'ASSIGN' && p.action !== 'CLOSE') need_(p, { Comment: p.action === 'RESOLVE' ? 'Resolution' : 'Comment' });
  const act = {
    COMMENT: () => { allow(worker || plainEmail_(c.CreatedBy) === ctx.email); return {}; },
    START: () => { allow(worker, OPEN_CASE_.filter(x => x !== 'IN PROGRESS')); return { Status: 'IN PROGRESS' }; },
    WAIT: () => { allow(worker, OPEN_CASE_); return { Status: enum_(p.WaitingFor, 'CaseWait', 'Waiting for') }; },
    ASSIGN: () => { allow(manage, OPEN_CASE_); const due = date_(p.DueDate, 'Due date', true); check_(due >= c.ReportedDate, 'Due date cannot be before the reported date.'); check_(due <= c.DueDate || trim_(p.Comment), 'Explain why the due date is later.'); return { AssignedTo: activeUser_(p.AssignedTo, 'Assigned person'), DueDate: due }; },
    ESCALATE: () => { allow(worker, OPEN_CASE_); const to = activeUser_(p.EscalatedTo, 'Escalate to'); check_(managersFor_('case.manage', Db_.get('Merchants', c.MerchantID)).indexOf(to) >= 0, 'Escalate to someone who can manage cases for this merchant.'); return { EscalatedTo: to, EscalationLevel: c.EscalationLevel + 1 }; },
    RESOLVE: () => { allow(worker, OPEN_CASE_); return { Status: 'RESOLVED', Resolution: trim_(p.Comment), ResolvedBy: currentUser_(), ResolvedAt: nowIso_() }; },
    CLOSE: () => { allow(manage, ['RESOLVED']); separate_(ctx, c.ResolvedBy, 'Someone other than the person who resolved the case must close it.'); return { Status: 'CLOSED', ClosedBy: currentUser_(), ClosedAt: nowIso_() }; },
    REOPEN: () => { allow(manage || plainEmail_(c.CreatedBy) === ctx.email, ['RESOLVED', 'CLOSED']); return { Status: 'REOPENED', ResolvedBy: '', ResolvedAt: '', ClosedBy: '', ClosedAt: '' }; }
  };
  check_(Object.prototype.hasOwnProperty.call(act, p.action), 'Unknown action.');
  Db_.update('Cases', c, act[p.action]());
  caseEvent_(c.CaseID, p.action, p.Comment);
  audit_('case.' + p.action.toLowerCase(), 'Cases', c.CaseID, before, pick_(c, Object.keys(before)));
  if (p.action !== 'START') notify_([c.AssignedTo, c.EscalatedTo, c.CreatedBy].concat(p.action === 'RESOLVE' ? managersFor_('case.manage', Db_.get('Merchants', c.MerchantID)) : []), 'CASE', 'Case ' + c.CaseID + ': ' + { COMMENT: 'new comment', WAIT: c.Status === 'PENDING MERCHANT' ? 'waiting for the merchant' : 'waiting for IT or the vendor', ASSIGN: 'assigned to ' + c.AssignedTo, ESCALATE: 'escalated to ' + c.EscalatedTo, RESOLVE: 'resolved, waiting to be closed', CLOSE: 'closed', REOPEN: 'reopened' }[p.action], 'CASE', c.CaseID);
  return { id: c.CaseID, status: c.Status };
}

function caseRows_(ctx, f) {
  const today = today_();
  return newest_(Db_.all('Cases')).filter(c => canCase_(ctx, c)).map(c => {
    const m = Db_.get('Merchants', c.MerchantID) || {}, open = OPEN_CASE_.indexOf(c.Status) >= 0;
    return Object.assign({}, c, { DBAName: m.DBAName, BranchCode: m.BranchCode, Segment: m.Segment, Overdue: open && c.DueDate < today ? 'Yes' : '', DaysOpen: Math.max(daysBetween_(c.ReportedDate, c.ResolvedAt ? localDate_(c.ResolvedAt) : today), 0) });
  }).filter(c => (!f.status || (f.status === 'OVERDUE' ? c.Overdue : c.Status === f.status)) && (!f.category || c.Category === f.category) && (!f.channel || c.Channel === f.channel) && (!f.segment || c.Segment === f.segment) && (!f.officer || c.AssignedTo === f.officer) && (!f.branch || c.BranchCode === f.branch) && (!f.mine || c.AssignedTo === ctx.email || c.EscalatedTo === ctx.email) && inRange_(c.ReportedDate, f));
}

// ---------- competitor activity ----------
function saveCompetitor_(p, ctx) {
  need_(p, { ObservedDate: 'Date observed', Competitor: 'Competitor', OfferType: 'Offer type', Source: 'Where this came from', Details: 'Details' });
  const date = date_(p.ObservedDate, 'Date observed', true), start = date_(p.StartDate, 'Offer start'), end = date_(p.EndDate, 'Offer end');
  check_(date <= today_(), 'Date observed cannot be in the future.');
  check_(!start || !end || start <= end, 'The offer end date must be after its start date.');
  const m = p.MerchantID ? needMerchant_(ctx, p.MerchantID) : null;
  if (p.VisitID) check_(m && needVisit_(ctx, p.VisitID).MerchantID === m.MerchantID, 'The visit belongs to a different merchant.');
  if (p.BranchCode) needLookup_('BRANCH', p.BranchCode, 'Branch');
  // Reuse the spelling already on file so trends are not split by capitalisation.
  const name = trim_(p.Competitor).replace(/\s+/g, ' '), known = Db_.all('Competitors').find(x => x.Competitor.toLowerCase() === name.toLowerCase());
  const r = Db_.insert('Competitors', { RecordID: nextId_('CMP'), ObservedDate: date, Competitor: known ? known.Competitor : name, OfferType: enum_(p.OfferType, 'OfferType', 'Offer type'), Offer: trim_(p.Offer), Details: trim_(p.Details), StartDate: start, EndDate: end, Impact: enum_(p.Impact || 'MEDIUM', 'Impact', 'Impact'), MerchantID: m ? m.MerchantID : '', BranchCode: m ? m.BranchCode : trim_(p.BranchCode), VisitID: trim_(p.VisitID), TelegramID: trim_(p.TelegramID), Source: enum_(p.Source, 'OfferSource', 'Where this came from') });
  linkTelegram_(ctx, p.TelegramID, 'COMPETITOR', r.RecordID);
  audit_('competitor.create', 'Competitors', r.RecordID, null, r);
  if (r.Impact === 'HIGH') notify_(usersWith_('insight.view').filter(e => { const u = Db_.get('Users', e); return u.Scope === 'ALL' || csv_(u.Branches).indexOf(r.BranchCode) >= 0; }), 'COMPETITOR', 'High-impact competitor offer reported, not yet verified: ' + r.Competitor, 'COMPETITOR', r.RecordID);
  return { id: r.RecordID };
}
function canCompetitor_(ctx, r) { return ctx.scope === 'ALL' || plainEmail_(r.CreatedBy) === ctx.email || (ctx.scope === 'BRANCH' && ctx.branches.indexOf(r.BranchCode) >= 0); }
/** Records stay labelled as unverified until a manager reviews them. */
function confidence_() {
  const proof = {};
  Db_.all('Attachments').forEach(a => { if (a.RefType === 'COMPETITOR') proof[a.RefID] = true; });
  return r => r.ReviewStatus || (proof[r.RecordID] ? 'EVIDENCE ATTACHED' : r.Source === 'MERCHANT REPORTED' ? 'MERCHANT-REPORTED' : 'UNVERIFIED');
}
function reviewCompetitor_(p, ctx) {
  need_(p, { Comment: 'How this was checked' });
  const r = Db_.must('Competitors', p.id, 'Competitor record');
  if (!canCompetitor_(ctx, r)) throw appError_('DENIED', 'You do not have access to this record.');
  check_(r.ReviewStatus !== 'MANAGER-VERIFIED', 'This record is already verified.');
  separate_(ctx, r.CreatedBy, 'You cannot verify your own record.');
  Db_.update('Competitors', r, { ReviewStatus: p.approve ? 'MANAGER-VERIFIED' : 'NOT CONFIRMED', ReviewedBy: currentUser_(), ReviewedAt: nowIso_(), ReviewComment: trim_(p.Comment) });
  approval_('COMPETITOR', r.RecordID, 'VERIFY', r.ReviewStatus, r.ReviewComment);
  audit_('competitor.review', 'Competitors', r.RecordID, null, pick_(r, ['ReviewStatus', 'ReviewComment']));
  notify_(r.CreatedBy, 'COMPETITOR', 'Competitor record ' + r.RecordID + ' was ' + (p.approve ? 'verified' : 'not confirmed'), 'COMPETITOR', r.RecordID);
}
function competitorRows_(ctx, f) {
  const level = confidence_();
  return newest_(Db_.all('Competitors')).filter(r => canCompetitor_(ctx, r) && (!f.offerType || r.OfferType === f.offerType) && (!f.branch || r.BranchCode === f.branch) && (!f.officer || plainEmail_(r.CreatedBy) === f.officer) && inRange_(r.ObservedDate, f)).map(r => { const m = Db_.get('Merchants', r.MerchantID) || {}; return Object.assign({ DBAName: m.DBAName || '', Segment: m.Segment || '', Confidence: level(r) }, r); }).filter(r => (!f.confidence || r.Confidence === f.confidence) && (!f.toReview || (!r.ReviewStatus && plainEmail_(r.CreatedBy) !== ctx.email)) && (!f.segment || r.Segment === f.segment));
}

// ---------- Telegram (manual capture; Source and MessageRef are ready for a bot) ----------
function canTelegram_(ctx, r) {
  if (ctx.scope === 'ALL' || plainEmail_(r.CreatedBy) === ctx.email || r.AssignedTo === ctx.email) return true;
  if (r.MerchantID && canMerchant_(ctx, Db_.get('Merchants', r.MerchantID))) return true;
  return ctx.scope === 'BRANCH' && ctx.branches.indexOf((Db_.get('TelegramGroups', r.GroupID) || {}).BranchCode) >= 0;
}
function needTelegram_(ctx, id) {
  const r = Db_.must('Telegram', id, 'Telegram record');
  if (!canTelegram_(ctx, r)) throw appError_('DENIED', 'You do not have access to this Telegram record.');
  return r;
}
function saveTelegram_(p, ctx) {
  need_(p, { GroupID: 'Telegram group', MessageDate: 'Message date', RecordType: 'Type', Message: 'Message' });
  const g = Db_.must('TelegramGroups', p.GroupID, 'Telegram group'), date = date_(p.MessageDate, 'Message date', true), ref = trim_(p.MessageRef), text = trim_(p.Message);
  check_(g.Active, 'This Telegram group is not approved for capture.');
  check_(date <= today_(), 'Message date cannot be in the future.');
  check_(text.length <= 4096, 'Messages can be up to 4,096 characters.');
  const m = p.MerchantID ? needMerchant_(ctx, p.MerchantID) : null;
  const dup = Db_.all('Telegram').find(r => r.GroupID === g.GroupID && (ref ? r.MessageRef === ref : r.MessageDate === date && r.Message === text));
  check_(!dup, 'This message is already recorded as ' + (dup && dup.RecordID) + '.');
  const r = Db_.insert('Telegram', { RecordID: nextId_('TGM'), GroupID: g.GroupID, MessageDate: date, Sender: trim_(p.Sender), MessageRef: ref, RecordType: enum_(p.RecordType, 'TelegramType', 'Type'), Message: text, MerchantID: m ? m.MerchantID : '', AssignedTo: m && m.AssignedOfficer || ctx.email, Status: 'NEW', Source: 'MANUAL' });
  audit_('telegram.capture', 'Telegram', r.RecordID, null, pick_(r, ['GroupID', 'RecordType', 'MerchantID', 'MessageRef']));
  notify_(r.AssignedTo, 'TELEGRAM', 'New Telegram record ' + r.RecordID + ': ' + r.RecordType.toLowerCase(), 'TELEGRAM', r.RecordID);
  if (TG_CASE_.indexOf(r.RecordType) >= 0) notify_(usersWith_('telegram.review').filter(e => { const u = Db_.get('Users', e); return e !== r.AssignedTo && canTelegram_({ email: e, scope: u.Scope, branches: csv_(u.Branches) }, r); }), 'TELEGRAM', 'Telegram record ' + r.RecordID + ' needs review', 'TELEGRAM', r.RecordID);
  return { id: r.RecordID };
}
const TG_CASE_ = ['MERCHANT COMPLAINT', 'SMARTPOS INCIDENT', 'DEPLOYMENT ISSUE', 'OTHER'];
function reviewTelegram_(ctx, r) {
  if (!ctx.perms['telegram.review']) throw appError_('DENIED', 'A supervisor must review this Telegram record before it becomes a case.');
  separate_(ctx, r.CreatedBy, 'Someone other than the person who recorded this message must review it.');
  Db_.update('Telegram', r, { ReviewedBy: currentUser_(), ReviewedAt: nowIso_() });
  approval_('TELEGRAM', r.RecordID, 'REVIEW', 'REVIEWED', '');
}
/** Called by the records that can be created from a Telegram message, in the same transaction. */
function linkTelegram_(ctx, id, type, refId) {
  if (!id) return;
  const r = needTelegram_(ctx, id);
  check_(r.Status === 'NEW', 'Telegram record ' + id + ' is already handled.');
  if (type === 'CASE' && !r.ReviewedBy) reviewTelegram_(ctx, r);
  Db_.update('Telegram', r, { Status: 'ACTIONED', LinkedType: type, LinkedID: refId });
}
function telegramRows_(ctx, f) {
  const pii = ctx.perms['merchant.pii'];
  return newest_(Db_.all('Telegram')).filter(r => canTelegram_(ctx, r)).map(r => { const m = Db_.get('Merchants', r.MerchantID) || {}, g = Db_.get('TelegramGroups', r.GroupID) || {}; return Object.assign({}, r, { DBAName: m.DBAName || '', BranchCode: m.BranchCode || g.BranchCode, GroupName: g.GroupName, Sender: r.Sender && !pii ? '(restricted)' : r.Sender }); })
    .filter(r => (!f.status || (f.status === 'TO REVIEW' ? r.Status === 'NEW' && !r.ReviewedBy && TG_CASE_.indexOf(r.RecordType) >= 0 : r.Status === f.status)) && (!f.recordType || r.RecordType === f.recordType) && (!f.group || r.GroupID === f.group) && (!f.branch || r.BranchCode === f.branch) && (!f.officer || r.AssignedTo === f.officer) && inRange_(r.MessageDate, f));
}

// ---------- management insight ----------
function overdueRows_(ctx, f) {
  const today = today_(), out = [], ok = r => (!f.branch || r.Branch === f.branch) && (!f.officer || r.Officer === f.officer);
  Db_.all('Merchants').filter(m => m.FollowUpDate && m.FollowUpDate < today && canMerchant_(ctx, m)).forEach(m => out.push({ Type: 'Follow-up visit', Reference: m.MerchantID, Merchant: m.DBAName, Branch: m.BranchCode, Officer: m.AssignedOfficer, DueDate: m.FollowUpDate }));
  caseRows_(ctx, { status: 'OVERDUE' }).forEach(c => out.push({ Type: 'Case: ' + ({ SMARTPOS: 'SmartPOS', KHQR: 'KHQR' }[c.Category] || c.Category.toLowerCase()), Reference: c.CaseID, Merchant: c.DBAName, Branch: c.BranchCode, Officer: c.AssignedTo, DueDate: c.DueDate }));
  visitRows_(ctx, { status: 'OVERDUE' }).forEach(v => out.push({ Type: 'Planned visit', Reference: v.VisitID, Merchant: v.DBAName, Branch: v.BranchCode, Officer: v.Officer, DueDate: v.PlannedDate }));
  return out.filter(ok).map(r => Object.assign(r, { DaysLate: daysBetween_(r.DueDate, today) })).sort((a, b) => b.DaysLate - a.DaysLate);
}
function tally_(rows, key) { const g = group_(rows, key); return Object.keys(g).map(k => ({ label: k, n: g[k].length, rows: g[k] })).sort((a, b) => b.n - a.n); }
function solved_(rows) { const r = rows.filter(c => c.ResolvedAt); return { resolved: r.length, avgDays: r.length ? Math.round(sum_(r, 'DaysOpen') / r.length * 10) / 10 : '' }; }

function insight_(p, ctx) {
  const today = today_(), f = { from: p.from || today.slice(0, 8) + '01', to: p.to || today, branch: p.branch, officer: p.officer }, days = dateRange_(f.from, f.to, 366);
  Db_.load(['Users', 'Settings', 'Merchants', 'Visits', 'TargetExceptions', 'Cases', 'Competitors', 'Telegram', 'TelegramGroups']);
  const rows = officerDays_(ctx, days, f), officers = performance_(ctx, days, f), series = key => {
    const g = {};
    rows.forEach(r => { const k = key(r.Date), x = g[k] = g[k] || { label: k, verified: 0, pending: 0, target: 0 }; x.verified += r.Verified; x.pending += r.Pending; x.target += r.Target; });
    return Object.keys(g).sort().map(k => g[k]);
  };
  const cases = caseRows_(ctx, f), pos = cases.filter(c => c.Category === 'SMARTPOS'), comp = competitorRows_(ctx, f), tg = telegramRows_(ctx, f), late = overdueRows_(ctx, f), target = sum_(rows, 'Target'), verified = sum_(rows, 'Verified');
  const active = merchantRows_(ctx, { branch: f.branch, officer: f.officer, status: 'ACTIVE' }), ids = {}, seen = {}, reached = visitRule_();
  active.forEach(m => { ids[m.MerchantID] = true; });
  Db_.all('Visits').forEach(v => { if (ids[v.MerchantID] && verifyState_(v) === 'VERIFIED' && reached(v) && inRange_(v.VisitDate, f)) seen[v.MerchantID] = true; });
  return {
    from: f.from, to: f.to,
    kpi: { target: target, verified: verified, pending: sum_(rows, 'Pending'), planned: sum_(rows, 'Planned'), planDone: sum_(rows, 'PlanDone'), notVisited: sum_(rows, 'NotVisited'), pct: target ? Math.round(verified / target * 100) : null, covered: Object.keys(seen).length, merchants: active.length, openCases: cases.filter(c => OPEN_CASE_.indexOf(c.Status) >= 0).length, overdue: late.length, competitor: comp.length, telegramNew: tg.filter(r => r.Status === 'NEW').length },
    daily: series(d => d), monthly: series(d => d.slice(0, 7)), officers: officers,
    cases: tally_(cases, 'Category').map(x => Object.assign({ label: x.label, n: x.n, open: x.rows.filter(c => OPEN_CASE_.indexOf(c.Status) >= 0).length }, solved_(x.rows))),
    smartpos: tally_(pos, 'SubType').map(x => Object.assign({ label: x.label, n: x.n, open: x.rows.filter(c => OPEN_CASE_.indexOf(c.Status) >= 0).length }, solved_(x.rows))),
    offers: tally_(comp, 'OfferType').map(x => ({ label: x.label, n: x.n, verified: x.rows.filter(c => c.Confidence === 'MANAGER-VERIFIED').length, who: tally_(x.rows, 'Competitor').map(c => c.label + ' (' + c.n + ')').join(', ') })),
    offerMonths: tally_(comp.map(r => ({ m: r.ObservedDate.slice(0, 7) })), 'm').map(x => ({ label: x.label, n: x.n })).sort((a, b) => a.label < b.label ? -1 : 1),
    telegram: tally_(tg, 'RecordType').map(x => ({ label: x.label, n: x.n, open: x.rows.filter(r => r.Status === 'NEW').length })),
    overdue: late.slice(0, 15)
  };
}

/** Daily reminders: one summary per person, not one message per record. */
function fieldAlerts_() {
  const today = today_(), all = { scope: 'ALL', email: '', branches: [], perms: { 'merchant.pii': true } };
  Db_.load(['Users', 'Roles', 'Settings', 'Visits', 'Merchants', 'Cases', 'TargetExceptions', 'CaseEvents']);
  const tell = (rows, key, text, type) => { const g = group_(rows, key); Object.keys(g).filter(Boolean).forEach(e => notify_(e, type, g[e].length + ' ' + text, type, '')); };
  tell(Db_.all('Visits').filter(v => v.Status === 'PLANNED' && v.PlannedDate < today), 'Officer', 'planned visit(s) are overdue', 'VISIT');
  tell(Db_.all('Merchants').filter(m => m.FollowUpDate && m.FollowUpDate < today), 'AssignedOfficer', 'merchant follow-up(s) are overdue', 'VISIT');
  const late = caseRows_(all, { status: 'OVERDUE' });
  tell(late, 'AssignedTo', 'merchant case(s) are overdue', 'CASE');
  const yesterday = officerDays_(all, [addDays_(today, -1)], {}).filter(r => r.Target && r.Completed < r.Target);
  Db_.all('Users').filter(u => u.Active).forEach(u => {
    const role = Db_.get('Roles', u.Role), perms = {}; csv_(role && role.Permissions).forEach(x => { perms[x] = true; });
    const who = { email: u.Email, scope: u.Scope, branches: csv_(u.Branches), perms: perms };
    if (perms['case.manage']) { const n = late.filter(c => c.AssignedTo !== u.Email && canCase_(who, c)).length; if (n) notify_(u.Email, 'CASE', n + ' case(s) in your team are overdue', 'CASE', ''); }
    if (perms['visit.verify']) {
      const wait = Db_.all('Visits').filter(v => verifyState_(v) === 'PENDING' && v.Officer !== u.Email && canRecord_(who, v.Officer, v.MerchantID)).length, mine = {};
      if (wait) notify_(u.Email, 'VISIT', wait + ' completed visit(s) are waiting for verification', 'VISIT', '');
      if (yesterday.length) team_(who).forEach(t => { mine[t.Email] = true; });
      const below = yesterday.filter(r => mine[r.Officer]);
      if (below.length) notify_(u.Email, 'VISIT', below.length + ' officer(s) were below target yesterday: ' + below.slice(0, 5).map(r => r.Name + ' ' + r.Completed + '/' + r.Target).join(', '), 'INSIGHT', '');
    }
  });
  // Cases still open past their due date are escalated once automatically.
  Db_.all('Cases').filter(c => OPEN_CASE_.indexOf(c.Status) >= 0 && c.DueDate < today && !c.EscalationLevel).forEach(c => {
    Db_.update('Cases', c, { EscalationLevel: 1 });
    caseEvent_(c.CaseID, 'ESCALATE', 'Escalated automatically: past the due date');
  });
}

function fieldRoutes_() {
  const seeCases = ['case.create', 'case.manage', 'insight.view'], seeComp = ['competitor.record', 'insight.view'], seeTg = ['telegram.capture', 'telegram.manage', 'insight.view'];
  return {
    'schedule.board': { perm: ['schedule.manage', 'schedule.approve', 'visit.record', 'insight.view'], fn: (p, ctx) => {
      const rows = officerDays_(ctx, dateRange_(p.from, p.to, 31), p), by = group_(rows, 'Officer');
      return { officers: Object.keys(by).map(o => ({ Officer: o, Name: by[o][0].Name, Role: by[o][0].Role, days: by[o] })), exceptions: targetChanges_(ctx).slice(0, 50), targets: { MSO: setting_('TARGET_MSO'), SRO: setting_('TARGET_SRO') } };
    } },
    'schedule.team': { perm: 'schedule.manage', fn: (p, ctx) => team_(ctx).map(u => ({ v: u.Email, t: u.Name + ' (' + setting_(TARGET_ROLES_[u.Role]) + ' a day)' })) },
    'schedule.preview': { perm: 'schedule.manage', fn: (p, ctx) => generateSchedule_(Object.assign({}, p, { preview: true }), ctx) },
    'schedule.generate': { perm: 'schedule.manage', write: true, fn: (p, ctx) => generateSchedule_(Object.assign({}, p, { preview: false }), ctx) },
    'exceptionday.request': { perm: ['schedule.manage', 'visit.record'], write: true, fn: (p, ctx) => {
      need_(p, { FromDate: 'From date', ToDate: 'To date', Reason: 'Reason' });
      const officer = ctx.perms['schedule.manage'] && p.Officer ? trim_(p.Officer).toLowerCase() : ctx.email, u = needTeam_(ctx, officer);
      dateRange_(p.FromDate, p.ToDate, 92);
      const x = Db_.insert('TargetExceptions', { ExceptionID: nextId_('TEX'), Officer: u.Email, FromDate: p.FromDate, ToDate: p.ToDate, Target: qty_(p.Target, 'Adjusted daily target', true), OriginalTarget: setting_(TARGET_ROLES_[u.Role]), Reason: trim_(p.Reason), Status: 'PENDING' });
      audit_('target.exception', 'TargetExceptions', x.ExceptionID, null, x);
      notify_(usersWith_('schedule.approve').filter(e => { const a = Db_.get('Users', e); return e !== u.Email && team_({ email: e, scope: a.Scope, branches: csv_(a.Branches) }, { officer: u.Email }).length; }), 'VISIT', 'Daily target change for ' + u.Name + ' needs approval', 'SCHEDULE', x.ExceptionID);
      return { id: x.ExceptionID };
    } },
    'exceptionday.decide': { perm: 'schedule.approve', write: true, fn: (p, ctx) => {
      const x = Db_.must('TargetExceptions', p.id, 'Target change');
      needTeam_(ctx, x.Officer);
      check_(x.Status === 'PENDING', 'This change is already ' + x.Status.toLowerCase() + '.');
      separate_(ctx, [x.CreatedBy, x.Officer], 'You cannot approve your own request.');
      if (!p.approve) need_(p, { Comment: 'Reason' });
      Db_.update('TargetExceptions', x, { Status: p.approve ? 'APPROVED' : 'REJECTED', DecidedBy: currentUser_(), DecidedAt: nowIso_(), Comment: trim_(p.Comment) });
      approval_('TARGET', x.ExceptionID, 'APPROVE', x.Status, trim_(p.Comment));
      audit_('target.decide', 'TargetExceptions', x.ExceptionID, { target: x.OriginalTarget }, { target: p.approve ? x.Target : x.OriginalTarget, status: x.Status });
      notify_([x.Officer, x.CreatedBy], 'VISIT', 'Daily target change ' + x.ExceptionID + ' was ' + x.Status.toLowerCase(), 'SCHEDULE', x.ExceptionID);
    } },
    'visit.verify': { perm: 'visit.verify', write: true, fn: verifyVisits_ },
    'case.list': { perm: seeCases, fn: (p, ctx) => page_(caseRows_(ctx, p), p, ['CaseID', 'MerchantID', 'DBAName', 'SubType', 'Description', 'AssignedTo', 'Identifier']) },
    'case.get': { perm: seeCases, fn: (p, ctx) => {
      const c = needCase_(ctx, p.id), m = Db_.get('Merchants', c.MerchantID);
      return { case: caseRows_(ctx, {}).find(x => x.CaseID === c.CaseID), events: newest_(Db_.all('CaseEvents').filter(e => e.CaseID === c.CaseID)), managers: managersFor_('case.manage', m).map(e => ({ v: e, t: Db_.get('Users', e).Name })) };
    } },
    'case.create': { perm: 'case.create', write: true, fn: createCase_ },
    'case.act': { perm: seeCases, write: true, fn: actOnCase_ },
    'competitor.list': { perm: seeComp, fn: (p, ctx) => page_(competitorRows_(ctx, p), p, ['RecordID', 'Competitor', 'Details', 'Offer', 'MerchantID', 'DBAName']) },
    'competitor.names': { perm: seeComp, fn: () => tally_(Db_.all('Competitors'), 'Competitor').map(x => x.label) },
    'competitor.create': { perm: 'competitor.record', write: true, fn: saveCompetitor_ },
    'competitor.review': { perm: 'competitor.review', write: true, fn: reviewCompetitor_ },
    'telegram.list': { perm: seeTg, fn: (p, ctx) => page_(telegramRows_(ctx, p), p, ['RecordID', 'GroupName', 'Message', 'MerchantID', 'DBAName', 'LinkedID']) },
    'telegram.create': { perm: 'telegram.capture', write: true, fn: saveTelegram_ },
    'telegram.review': { perm: 'telegram.review', write: true, fn: (p, ctx) => {
      const r = needTelegram_(ctx, p.id);
      check_(r.Status === 'NEW' && !r.ReviewedBy, 'This record is already reviewed or handled.');
      reviewTelegram_(ctx, r);
      audit_('telegram.review', 'Telegram', r.RecordID, null, { reviewedBy: r.ReviewedBy });
      notify_([r.AssignedTo, r.CreatedBy], 'TELEGRAM', 'Telegram record ' + r.RecordID + ' was reviewed and can become a case', 'TELEGRAM', r.RecordID);
    } },
    'telegram.dismiss': { perm: ['telegram.capture', 'telegram.manage'], write: true, fn: (p, ctx) => {
      need_(p, { Comment: 'Reason' });
      const r = needTelegram_(ctx, p.id);
      check_(r.Status === 'NEW', 'This record is already handled.');
      Db_.update('Telegram', r, { Status: 'NO ACTION', Comment: trim_(p.Comment) });
      audit_('telegram.dismiss', 'Telegram', r.RecordID, null, { reason: p.Comment });
    } },
    'telegram.groups': { perm: seeTg, fn: () => Db_.all('TelegramGroups') },
    'telegram.saveGroup': { perm: 'telegram.manage', write: true, fn: p => {
      need_(p, { GroupName: 'Group name', Purpose: 'Purpose' });
      const isNew = !p.GroupID, id = p.GroupID || nextId_('TGG', true);
      check_(!Db_.all('TelegramGroups').some(g => g.GroupID !== id && g.GroupName.toLowerCase() === trim_(p.GroupName).toLowerCase()), 'A group with this name already exists.');
      save_('TelegramGroups', id, { GroupID: id, GroupName: trim_(p.GroupName), Purpose: trim_(p.Purpose), BranchCode: trim_(p.BranchCode) ? needLookup_('BRANCH', p.BranchCode, 'Branch') : '', Active: p.Active !== false }, isNew, 'telegram.group');
      return { id: id };
    } },
    'insight.get': { perm: 'insight.view', fn: insight_ }
  };
}
