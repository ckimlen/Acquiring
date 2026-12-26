/** Visit targets, schedules, cases, competitor, Telegram and insight. Run: node --test tests/field.test.js */
const test = require('node:test'), assert = require('node:assert/strict'), { create } = require('./harness');
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Phnom_Penh' }).format(new Date());
const add = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const O = 'owner@abc.test', SUP = 'sup@abc.test', SUP2 = 'sup2@abc.test', MSO = 'mso@abc.test', SRO = 'sro@abc.test', APP = 'app@abc.test', AUD = 'aud@abc.test';
const fails = (fn, re) => assert.throws(fn, e => { assert.match(e.message, re); return true; });
/** n merchants for each officer; every day is a working day so results do not depend on the test date. */
function setup(n = 45, days = '1,2,3,4,5,6,7') {
  const s = create(); s.call(O, 'system.install', { sample: true });
  [['sup', 'SUPERVISOR', 'BRANCH', 'PP01'], ['sup2', 'SUPERVISOR', 'BRANCH', 'SR01'], ['mso', 'MSO', 'OWN', 'PP01'], ['sro', 'SRO', 'OWN', 'PP01'], ['app', 'APPROVER', 'ALL', ''], ['aud', 'AUDITOR', 'ALL', '']].forEach(([k, r, sc, b]) => s.call(O, 'user.save', { Email: k + '@abc.test', Name: k, Role: r, Scope: sc, Branches: b, _new: true }));
  s.call(O, 'setting.save', { values: { WORKING_DAYS: days } });
  const csv = ['MerchantID,DBAName,Address,Status,BranchCode,AssignedOfficer'];
  for (let i = 1; i <= n; i++) { csv.push(`MA-${1000 + i},A${i},x,ACTIVE,PP01,${MSO}`); csv.push(`MB-${1000 + i},B${i},x,ACTIVE,PP01,${SRO}`); }
  const id = s.call(O, 'import.upload', { type: 'MERCHANTS', name: 'm.csv', data: Buffer.from(csv.join('\n')).toString('base64') }).id;
  s.call(O, 'import.submit', { id }); s.call(APP, 'import.decide', { id, approve: true });
  s.gen = (from, to, x) => s.call(SUP, 'schedule.generate', { from, to, officers: [MSO, SRO], Purpose: 'Routine visit', ...x });
  s.finish = (n, who = MSO) => { const v = s.rows('Visits').filter(v => v.Officer === who && v.Status === 'PLANNED').slice(0, n); v.forEach(x => s.call(who, 'visit.complete', { VisitID: x.VisitID, VisitDate: today, Outcome: 'Completed - no issue', Notes: 'ok' })); return v.map(x => x.VisitID); };
  return s;
}

test('Schedule gives 20 to an MSO and 15 to a Senior Officer, without repeating merchants too soon', () => {
  const s = setup(), p = { from: today, to: add(today, 2), officers: [MSO, SRO], Purpose: 'Routine visit' };
  const pre = s.call(SUP, 'schedule.preview', p); assert.equal(s.rows('Visits').length, 0, 'preview saves nothing');
  const r = s.call(SUP, 'schedule.generate', p); assert.deepEqual(r.rows, pre.rows);
  const n = (o, d) => s.rows('Visits').filter(v => v.Officer === o && v.PlannedDate === d).length;
  assert.deepEqual([n(MSO, today), n(MSO, add(today, 1)), n(MSO, add(today, 2))], [20, 20, 5], 'portfolio of 45 runs out');
  assert.deepEqual([n(SRO, today), n(SRO, add(today, 1)), n(SRO, add(today, 2))], [15, 15, 15]);
  assert.equal(r.short, 15); assert.equal(new Set(s.rows('Visits').map(v => v.MerchantID)).size, 90);
  fails(() => s.call(SUP, 'schedule.generate', p), /nothing to schedule/);
  assert.equal(s.raw(MSO, 'schedule.generate', p).code, 'DENIED');
  fails(() => s.call(SUP2, 'schedule.generate', p), /not an active officer/);
  fails(() => s.gen(add(today, -1), today), /today or later/);
});

test('Weekends, holidays and approved exceptions change the target; nobody approves their own', () => {
  const s = setup(60, '1,2,3,4,5'); let mon = add(today, 1); while (new Date(mon + 'T00:00:00Z').getUTCDay() !== 1) mon = add(mon, 1);
  s.call(O, 'setting.save', { values: { HOLIDAYS: add(mon, 1) } });
  fails(() => s.call(O, 'setting.save', { values: { WORKING_DAYS: '1,9' } }), /Working days/);
  const x = s.call(MSO, 'exceptionday.request', { FromDate: add(mon, 2), ToDate: add(mon, 2), Target: 8, Reason: 'Training' }).id;
  const T = () => s.call(SUP, 'schedule.board', { from: mon, to: add(mon, 6) }).officers.find(o => o.Officer === MSO).days.map(d => d.Target);
  assert.deepEqual(T(), [20, 0, 20, 20, 20, 0, 0]);
  assert.equal(s.raw(MSO, 'exceptionday.decide', { id: x, approve: true }).code, 'DENIED');
  s.call(SUP, 'exceptionday.decide', { id: x, approve: true }); assert.deepEqual(T(), [20, 0, 8, 20, 20, 0, 0]);
  assert.deepEqual([s.rows('TargetExceptions')[0].OriginalTarget, s.rows('TargetExceptions')[0].Target], [20, 8]); const au = s.rows('AuditLog').find(a => a.Action === 'target.decide'); assert.deepEqual([JSON.parse(au.Before).target, JSON.parse(au.After).target], [20, 8]);
  // The officer's own profile has no branch, but their merchants are in the supervisor's branch.
  s.call(O, 'user.save', { Email: MSO, Name: 'mso', Role: 'MSO', Scope: 'OWN', Branches: '' });
  s.call(MSO, 'exceptionday.request', { FromDate: add(mon, 9), ToDate: add(mon, 9), Target: 0, Reason: 'Leave' });
  assert.equal(s.call(SUP, 'schedule.board', { from: mon, to: mon }).exceptions.length, 2); assert.equal(s.call(SUP2, 'schedule.board', { from: mon, to: mon }).exceptions.length, 0);
  assert.ok(s.call(SUP, 'dashboard.get').todo.some(t => t.label === 'target changes to approve'));
  const own = s.call(SUP, 'exceptionday.request', { Officer: MSO, FromDate: mon, ToDate: mon, Target: 5, Reason: 'x' }).id;
  assert.equal(s.raw(SUP, 'exceptionday.decide', { id: own, approve: true }).code, 'DENIED');
});

test('Only verified visits count; rejected visits go back and can be corrected', () => {
  const s = setup(); s.gen(today, today); const ids = s.finish(4);
  const k = () => s.call(AUD, 'insight.get', { from: today, to: today }).kpi;
  assert.deepEqual([k().target, k().verified, k().pending], [35, 0, 4]);
  assert.equal(s.raw(MSO, 'visit.verify', { ids, approve: true }).code, 'DENIED');
  assert.equal(s.raw(SUP2, 'visit.verify', { ids, approve: true }).code, 'DENIED');
  s.call(SUP, 'visit.verify', { ids: ids.slice(0, 3), approve: true }); fails(() => s.call(SUP, 'visit.verify', { ids: [ids[3]], approve: false }), /Reason/);
  s.call(SUP, 'visit.verify', { ids: [ids[3]], approve: false, Comment: 'no outcome detail' });
  assert.deepEqual([k().verified, k().pending], [3, 0]);
  fails(() => s.call(SUP, 'visit.verify', { ids: [ids[0]], approve: true }), /not waiting/);
  s.call(MSO, 'visit.complete', { VisitID: ids[3], VisitDate: today, Outcome: 'Follow-up required', Notes: 'ok' }); assert.equal(k().pending, 1);
  const m = s.rows('Visits').find(v => v.VisitID === ids[0]).MerchantID, again = s.call(MSO, 'visit.save', { MerchantID: m, PlannedDate: add(today, 1), Purpose: 'Training' }).id;
  fails(() => s.call(MSO, 'visit.complete', { VisitID: again, VisitDate: today, Outcome: 'Completed - no issue', Notes: 'ok' }), /already recorded/);
  const perf = s.call(SUP, 'report.run', { id: 'performance', filters: { from: today, to: today } }), row = perf.rows.find(r => r.includes(MSO)), at = h => row[perf.cols.findIndex(c => c.h === h)];
  assert.deepEqual([at('Target'), at('Completed'), at('Verified'), at('AchievementPct'), at('Portfolio'), at('Covered')], [20, 4, 3, 15, 45, 3]);
});

test('Overdue visits are carried forward and urgent merchants come first', () => {
  const s = setup(30); s.call(MSO, 'case.create', { MerchantID: 'MA-1030', Category: 'COMPLAINT', SubType: 'Fees or MDR', Severity: 'HIGH', Channel: 'PHONE', Description: 'x', ReportedDate: today });
  s.call(MSO, 'visit.save', { MerchantID: 'MA-1029', PlannedDate: add(today, -3), Purpose: 'Training' });
  const r = s.gen(today, today); assert.equal(r.moved, 1);
  const v = s.rows('Visits').filter(x => x.Officer === MSO); assert.equal(v.length, 20);
  const late = v.find(x => x.MerchantID === 'MA-1029'); assert.deepEqual([late.PlannedDate, late.OriginalDate], [today, add(today, -3)]);
  assert.ok(v.some(x => x.MerchantID === 'MA-1030'), 'merchant with an open case is scheduled first');
});

test('Case lifecycle: due date, assignment, escalation, resolution, separate closure', () => {
  const s = setup(3), p = { MerchantID: 'MA-1001', Category: 'SMARTPOS', SubType: 'Printer or paper', Severity: 'HIGH', Channel: 'PHONE', Description: 'No receipt', ReportedDate: today };
  fails(() => s.call(MSO, 'case.create', { ...p, SubType: 'Fees or MDR' }), /approved list/); fails(() => s.call(MSO, 'case.create', { ...p, Identifier: 'SN-1' }), /not recorded as deployed/);
  assert.equal(s.raw(MSO, 'case.create', { ...p, MerchantID: 'MB-1001' }).code, 'DENIED');
  const id = s.call(MSO, 'case.create', p).id, act = (u, action, x) => s.call(u, 'case.act', { id, action, ...x });
  assert.equal(s.rows('Cases')[0].DueDate, add(today, 2)); assert.equal(s.raw(SRO, 'case.get', { id }).code, 'DENIED'); assert.equal(s.raw(SUP2, 'case.get', { id }).code, 'DENIED');
  assert.equal(s.raw(MSO, 'case.act', { id, action: 'ASSIGN', AssignedTo: MSO, DueDate: today }).code, 'DENIED');
  fails(() => act(SUP, 'ASSIGN', { AssignedTo: SRO, DueDate: add(today, 9) }), /later/); act(SUP, 'ASSIGN', { AssignedTo: SRO, DueDate: add(today, 1) });
  act(SRO, 'START'); act(SRO, 'ESCALATE', { EscalatedTo: APP, Comment: 'vendor' }); act(APP, 'RESOLVE', { Comment: 'Replaced' });
  assert.equal(s.raw(APP, 'case.act', { id, action: 'CLOSE' }).code, 'DENIED'); act(SUP, 'CLOSE'); fails(() => act(SUP, 'RESOLVE', { Comment: 'x' }), /closed/);
  act(SUP, 'REOPEN', { Comment: 'again' }); assert.equal(s.rows('Cases')[0].Status, 'REOPENED'); assert.equal(s.rows('CaseEvents').length, 7);
  act(SRO, 'WAIT', { WaitingFor: 'PENDING IT/VENDOR', Comment: 'part ordered' }); assert.equal(s.rows('Cases')[0].Status, 'PENDING IT/VENDOR'); assert.equal(s.call(SUP, 'case.list', { status: 'PENDING IT/VENDOR' }).total, 1); act(SRO, 'START'); assert.equal(s.rows('Cases')[0].Status, 'IN PROGRESS');
  fails(() => s.call(MSO, 'case.create', { ...p, Channel: '' }), /How it was reported/); assert.equal(s.call(SUP, 'case.list', { channel: 'PHONE' }).total, 1);
  const late = s.call(MSO, 'case.create', { ...p, ReportedDate: add(today, -10) }).id;
  s.ctx.scheduledDaily({ triggerUid: 'trg-scheduledDaily' }); assert.equal(s.rows('Cases').find(c => c.CaseID === late).EscalationLevel, 1);
  assert.ok(s.rows('Notifications').some(n => n.Email === MSO && /overdue/.test(n.Title))); assert.deepEqual(s.state.errors, []);
  assert.equal(s.call(AUD, 'insight.get').smartpos[0].label, 'Printer or paper');
});

test('Competitor names stay consistent and records respect branch access', () => {
  const s = setup(2), p = { ObservedDate: today, Competitor: 'Rival Bank', OfferType: 'MDR PROMOTION', Source: 'MERCHANT REPORTED', Offer: '0.5%', Details: '3 months', MerchantID: 'MA-1001', Impact: 'HIGH' };
  s.call(MSO, 'competitor.create', p); s.call(SUP, 'competitor.create', { ...p, Competitor: 'rival  bank', OfferType: 'TERMINAL OFFER' });
  assert.deepEqual(s.call(MSO, 'competitor.names'), ['Rival Bank']); assert.equal(s.call(MSO, 'competitor.list').total, 1); assert.equal(s.call(SUP, 'competitor.list').total, 2); assert.equal(s.call(SUP2, 'competitor.list').total, 0);
  fails(() => s.call(MSO, 'competitor.create', { ...p, StartDate: today, EndDate: add(today, -1) }), /end date/); assert.equal(s.call(AUD, 'insight.get').offers.length, 2);
  const [a, b] = s.rows('Competitors'), level = id => s.call(APP, 'competitor.list').rows.find(r => r.RecordID === id).Confidence; assert.equal(level(a.RecordID), 'MERCHANT-REPORTED');
  s.call(MSO, 'attachment.add', { refType: 'COMPETITOR', refId: a.RecordID, url: 'https://example.com/x.jpg', category: 'Photo' }); assert.equal(level(a.RecordID), 'EVIDENCE ATTACHED');
  assert.equal(s.raw(MSO, 'competitor.review', { id: a.RecordID, approve: true, Comment: 'x' }).code, 'DENIED'); fails(() => s.call(APP, 'competitor.review', { id: a.RecordID, approve: true }), /checked/);
  s.call(APP, 'competitor.review', { id: a.RecordID, approve: true, Comment: 'Public rate card' }); s.call(APP, 'competitor.review', { id: b.RecordID, approve: false, Comment: 'No source' }); assert.deepEqual([level(a.RecordID), level(b.RecordID)], ['MANAGER-VERIFIED', 'NOT CONFIRMED']);
  fails(() => s.call(MSO, 'competitor.create', { ...p, Source: '' }), /came from/);
});

test('Telegram: approved groups only, no duplicates, each message becomes one record', () => {
  const s = setup(2), g = s.call(APP, 'telegram.saveGroup', { GroupName: 'PP Ops', Purpose: 'Operations', BranchCode: 'PP01' }).id;
  assert.equal(s.raw(MSO, 'telegram.saveGroup', { GroupName: 'x', Purpose: 'x' }).code, 'DENIED');
  const p = { GroupID: g, MessageDate: today, RecordType: 'SMARTPOS INCIDENT', Message: 'POS offline', MessageRef: 'https://t.me/c/1/5', MerchantID: 'MA-1001', Sender: 'Dara' }, id = s.call(MSO, 'telegram.create', p).id;
  fails(() => s.call(MSO, 'telegram.create', { ...p, Message: 'other text' }), /already recorded/);
  const c = { TelegramID: id, MerchantID: 'MA-1001', Category: 'SMARTPOS', SubType: 'No network or SIM', Severity: 'MEDIUM', Description: 'offline', ReportedDate: today };
  assert.equal(s.raw(MSO, 'case.create', c).code, 'DENIED'); assert.equal(s.rows('Cases').length, 0); assert.equal(s.raw(MSO, 'telegram.review', { id }).code, 'DENIED'); assert.equal(s.raw(SUP2, 'telegram.review', { id }).code, 'DENIED');
  assert.ok(s.call(SUP, 'dashboard.get').todo.some(x => x.label === 'Telegram records to review')); s.call(SUP, 'telegram.review', { id });
  const k = s.call(MSO, 'case.create', c).id; assert.equal(s.rows('Telegram')[0].ReviewedBy, SUP); assert.equal(s.rows('Cases')[0].Channel, 'TELEGRAM');
  const t = s.rows('Telegram')[0]; assert.deepEqual([t.Status, t.LinkedType, t.LinkedID, t.Source], ['ACTIONED', 'CASE', k, 'MANUAL']);
  fails(() => s.call(MSO, 'case.create', c), /already handled/); assert.equal(s.rows('Cases').length, 1);
  const f = s.call(MSO, 'telegram.create', { ...p, MessageRef: '', Message: 'send stickers', RecordType: 'STOCK REQUEST' }).id;
  s.call(MSO, 'request.save', { TelegramID: f, MerchantID: 'MA-1001', Purpose: 'Replacement', RequiredDate: today, submit: true, lines: [{ ItemCode: 'KHQR-STK', Qty: 1 }] }); assert.equal(s.rows('Telegram')[1].LinkedType, 'REQUEST');
  assert.equal(s.call(SRO, 'telegram.list').total, 0); assert.equal(s.call(SUP, 'telegram.list').total, 2); assert.equal(s.call(AUD, 'telegram.list').rows[1].Sender, '(restricted)');
  s.call(APP, 'telegram.saveGroup', { GroupID: g, GroupName: 'PP Ops', Purpose: 'Operations', Active: false }); fails(() => s.call(MSO, 'telegram.create', { ...p, MessageRef: 'z' }), /not approved/);
});

test('One visit per merchant per day unless a supervisor plans a joint visit', () => {
  const s = setup(3), p = { MerchantID: 'MA-1001', PlannedDate: today, Purpose: 'Training' }, id = s.call(MSO, 'visit.save', p).id;
  fails(() => s.call(MSO, 'visit.save', p), /already has a visit/); fails(() => s.call(SUP, 'visit.save', { ...p, Officer: SRO }), /joint visit/); assert.equal(s.raw(MSO, 'visit.save', { ...p, VisitID: id, Officer: SRO }).code, 'DENIED');
  s.call(MSO, 'visit.save', { ...p, VisitID: id, Purpose: 'Routine visit' });
  const other = s.call(SUP, 'visit.save', { ...p, PlannedDate: add(today, 1), Officer: SRO }).id; fails(() => s.call(SUP, 'visit.save', { ...p, VisitID: other, Officer: SRO }), /joint visit/);
  s.call(SUP, 'visit.save', { ...p, VisitID: other, Officer: SRO, Joint: true }); assert.deepEqual(s.rows('Visits').map(v => v.Joint), [true, true]);
  // The generator never doubles a merchant, even one another officer already visits that day.
  s.call(SUP, 'visit.save', { MerchantID: 'MA-1002', PlannedDate: today, Officer: SRO, Purpose: 'Training' }); s.gen(today, today);
  const key = s.rows('Visits').filter(v => !v.Joint).map(v => v.MerchantID + v.PlannedDate); assert.equal(new Set(key).size, key.length);
});

test('Failed visits do not count, can be tried again, and need findings', () => {
  const s = setup(3), id = s.call(MSO, 'visit.save', { MerchantID: 'MA-1001', PlannedDate: today, Purpose: 'Training' }).id, c = x => s.call(MSO, 'visit.complete', { VisitID: id, VisitDate: today, ...x });
  fails(() => c({}), /Outcome, Findings/); fails(() => c({ Outcome: 'Merchant refused', Notes: ' ' }), /Findings/); c({ Outcome: 'Merchant not available', Notes: 'Shop closed' });
  s.call(SUP, 'visit.verify', { ids: [id], approve: true }); assert.equal(s.rows('Merchants').find(m => m.MerchantID === 'MA-1001').LastVisitDate, '');
  const row = () => s.call(AUD, 'insight.get', { from: today, to: today }).officers.find(o => o.Officer === MSO), pick = r => [r.Planned, r.Completed, r.Verified, r.Unsuccessful, r.NotVisited, r.PlanCompletionPct, r.EvidencePct];
  assert.deepEqual(pick(row()), [1, 0, 0, 1, 1, 0, 0]);
  const again = s.call(MSO, 'visit.save', { MerchantID: 'MA-1001', PlannedDate: today, Purpose: 'Training' }).id; s.call(MSO, 'visit.complete', { VisitID: again, VisitDate: today, Outcome: 'Completed - no issue', Notes: 'ok' });
  s.call(MSO, 'attachment.add', { refType: 'VISIT', refId: again, url: 'https://example.com/x.jpg', category: 'Photo' }); s.call(SUP, 'visit.verify', { ids: [again], approve: true });
  assert.deepEqual(pick(row()), [1, 1, 1, 1, 0, 100, 100]);
  s.call(O, 'setting.save', { values: { NO_COUNT_OUTCOMES: 'Completed - no issue' } }); assert.equal(row().Verified, 1); assert.equal(row().Unsuccessful, 1, 'the bank can change which outcomes count');
});

test('A visit moved to a later day still shows as missed on its first day', () => {
  const s = setup(3), y = add(today, -1); s.call(MSO, 'visit.save', { MerchantID: 'MA-1001', PlannedDate: y, Purpose: 'Training' }); s.gen(today, today);
  const r = s.call(SUP, 'schedule.board', { from: y, to: today }).officers.find(o => o.Officer === MSO).days; assert.deepEqual(r.map(d => [d.Planned, d.NotVisited]), [[1, 1], [3, 0]]);
});

test('Officers ask to cancel; a supervisor decides', () => {
  const s = setup(3), id = s.call(MSO, 'visit.save', { MerchantID: 'MA-1001', PlannedDate: today, Purpose: 'Training' }).id, st = () => s.rows('Visits')[0].Status;
  assert.equal(s.call(MSO, 'visit.cancel', { VisitID: id, Reason: 'Road closed' }).cancelled, false); assert.equal(st(), 'PLANNED'); assert.equal(s.raw(MSO, 'visit.cancelDecide', { VisitID: id, approve: true }).code, 'DENIED'); assert.equal(s.raw(SUP2, 'visit.cancelDecide', { VisitID: id, approve: true }).code, 'DENIED');
  assert.ok(s.call(SUP, 'dashboard.get').todo.some(x => x.label === 'visit cancellations to approve')); assert.equal(s.call(SUP, 'visit.list', { status: 'CANCEL REQUESTED' }).total, 1);
  s.call(SUP, 'visit.cancelDecide', { VisitID: id, approve: false, Comment: 'Use the other road' }); fails(() => s.call(SUP, 'visit.cancelDecide', { VisitID: id, approve: true }), /no cancellation/);
  s.call(MSO, 'visit.cancel', { VisitID: id, Reason: 'Still closed' }); s.call(SUP, 'visit.cancelDecide', { VisitID: id, approve: true }); assert.equal(st(), 'CANCELLED'); assert.equal(s.rows('Approvals').filter(a => a.Step === 'CANCEL').length, 2);
});

test('Merchant segments can be saved, filtered and scheduled', () => {
  const s = setup(3); s.call(SUP, 'merchant.save', { MerchantID: 'MA-1002', DBAName: 'A2', Address: 'x', Status: 'ACTIVE', BranchCode: 'PP01', Segment: 'Retail' });
  fails(() => s.call(SUP, 'merchant.save', { MerchantID: 'MA-1003', DBAName: 'A3', Address: 'x', Status: 'ACTIVE', BranchCode: 'PP01', Segment: 'Nope' }), /approved list/); assert.equal(s.call(SUP, 'merchant.list', { segment: 'Retail' }).total, 1);
  s.call(SUP, 'schedule.generate', { from: today, to: today, officers: [MSO], Purpose: 'Routine visit', Segment: 'Retail' }); assert.deepEqual(s.rows('Visits').map(v => v.MerchantID), ['MA-1002']); assert.equal(s.call(SUP, 'report.run', { id: 'visits', filters: { segment: 'Retail' } }).total, 1);
});

test('Version 3 database gains the new lists and columns; removed permissions stay removed', () => {
  const s = setup(2); s.call(MSO, 'visit.save', { MerchantID: 'MA-1001', PlannedDate: today, Purpose: 'Training' });
  Object.entries({ TargetExceptions: 1, Merchants: 1, Visits: 3, Cases: 1, Competitors: 5, Telegram: 2 }).forEach(([t, n]) => { s.sheets[t].rows = s.sheets[t].rows.map(r => r.slice(0, s.sheets[t].rows[0].length - n)); });
  s.sheets.Lookups.rows = s.sheets.Lookups.rows.filter(r => r[1] !== 'SEGMENT' && !/refused|Rescheduled|Unable|Duplicate/.test(r[2])); s.sheets.Settings.rows = s.sheets.Settings.rows.filter(r => r[0] !== 'NO_COUNT_OUTCOMES');
  s.sheets.Roles.rows = s.sheets.Roles.rows.map(r => r[0] === 'SUPERVISOR' ? [r[0], r[1], 'visit.plan,merchant.view'] : r); s.props.SCHEMA_VERSION = '3';
  const b = s.call(SUP, 'system.boot'); assert.deepEqual(b.perms.sort(), ['merchant.view', 'telegram.review', 'visit.plan']); assert.equal(b.lookups.VISIT_OUTCOME.length, 9); assert.equal(b.lookups.SEGMENT.length, 6);
  assert.equal(s.sheets.Visits.rows[0].slice(-1)[0], 'CancelBy'); assert.equal(s.rows('Visits').length, 1); assert.equal(s.props.SCHEMA_VERSION, '4');
});

test('A version 1 database upgrades once, keeps its data and custom roles', () => {
  const s = setup(2); s.call(MSO, 'visit.save', { MerchantID: 'MA-1001', PlannedDate: today, Purpose: 'Training' }); const vid = s.finish(1)[0];
  ['TargetExceptions', 'Cases', 'CaseEvents', 'Competitors', 'TelegramGroups', 'Telegram', 'Reviews', 'Refunds', 'Disputes', 'SchemeRules', 'Releases', 'AppBatches', 'BatchTerminals', 'TerminalApps'].forEach(t => delete s.sheets[t]);
  s.sheets.Merchants.rows = s.sheets.Merchants.rows.map(r => r.slice(0, 24)); s.sheets.Visits.rows = s.sheets.Visits.rows.map(r => r.slice(0, 14)); s.sheets.Users.rows = s.sheets.Users.rows.filter(r => r[2] !== 'SRO');
  s.sheets.Roles.rows = s.sheets.Roles.rows.filter(r => r[0] !== 'SRO').map(r => r[0] === 'MSO' ? ['MSO', 'Field team', 'visit.record,merchant.view'] : r);
  s.sheets.Settings.rows = s.sheets.Settings.rows.filter(r => !/^(TARGET|SLA)/.test(r[0])); s.sheets.Lookups.rows = s.sheets.Lookups.rows.filter(r => r[1] !== 'SMARTPOS_ISSUE'); delete s.props.SCHEMA_VERSION;
  const b = s.call(MSO, 'system.boot'); assert.ok(b.perms.includes('case.create')); assert.ok(!b.perms.includes('stock.view'), 'custom role kept'); assert.equal(b.lookups.SMARTPOS_ISSUE.length, 9);
  assert.equal(s.rows('Roles').filter(r => r.Role === 'SRO').length, 1); assert.equal(s.rows('Merchants').length, 7); assert.equal(s.sheets.Visits.rows[0][14], 'Source'); assert.equal(s.props.SCHEMA_VERSION, '4'); assert.ok(s.rows('Releases'));
  s.call(SUP, 'visit.verify', { ids: [vid], approve: true }); assert.equal(s.rows('Visits')[0].VerifyStatus, 'VERIFIED');
  const n = s.rows('AuditLog').filter(a => a.Action === 'system.upgrade').length; s.call(MSO, 'system.boot'); assert.equal(n, 1);
});

test('Anonymous visitors to a public link get nothing', () => {
  const s = setup(1); ['system.boot', 'merchant.list', 'insight.get', 'telegram.list', 'schedule.board'].forEach(a => { const r = s.raw('', a); assert.equal(r.code, 'AUTH'); assert.equal(r.data, undefined); });
  assert.equal(create().raw('', 'system.install').code, 'DENIED');
});

test('All new reports, dashboards and pages run for each role; speed with a month of visits', () => {
  const s = setup(300); s.gen(today, add(today, 29), { carry: true }); assert.ok(s.rows('Visits').length >= 1000);
  [O, SUP, APP, AUD].forEach(u => s.call(u, 'report.menu').forEach(r => s.call(u, 'report.run', { id: r.id, filters: {} })));
  const t = Date.now(); s.call(AUD, 'insight.get', { from: today, to: add(today, 29) }); assert.ok(Date.now() - t < 3000);
  [O, SUP, MSO, SRO, APP, AUD].forEach(u => { s.call(u, 'dashboard.get'); s.call(u, 'system.boot'); }); assert.deepEqual(s.state.errors, []);
});
