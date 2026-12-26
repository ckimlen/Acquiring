/** Merchant reviews, refunds, disputes, SmartPOS releases and dashboards. Run: node --test tests/ops.test.js */
const test = require('node:test'), assert = require('node:assert/strict'), { create } = require('./harness');
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Phnom_Penh' }).format(new Date());
const add = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const E = k => k + '@abc.test', O = E('owner'), SUP = E('sup'), SUP2 = E('sup2'), MSO = E('mso'), APP = E('app'), APP2 = E('app2'), RISK = E('risk'), PAY = E('pay'), PAY2 = E('pay2'), DEV = E('dev'), AUD = E('aud');
const fails = (fn, re) => assert.throws(fn, e => { assert.match(e.message, re); return true; });
function setup() {
  const s = create(); s.call(O, 'system.install', { sample: true });
  [['sup', 'SUPERVISOR', 'BRANCH', 'PP01'], ['sup2', 'SUPERVISOR', 'BRANCH', 'SR01'], ['mso', 'MSO', 'OWN', 'PP01'], ['app', 'APPROVER', 'ALL', ''], ['app2', 'APPROVER', 'ALL', ''], ['risk', 'RISK', 'ALL', ''], ['pay', 'PAYOPS', 'ALL', ''], ['pay2', 'PAYOPS', 'ALL', ''], ['dev', 'APPSUPPORT', 'ALL', ''], ['aud', 'AUDITOR', 'ALL', '']].forEach(([k, r, sc, b]) => s.call(O, 'user.save', { Email: E(k), Name: k, Role: r, Scope: sc, Branches: b, _new: true }));
  s.load = (type, lines) => { const id = s.call(PAY, 'import.upload', { type, name: 'x.csv', data: Buffer.from(lines.join('\n')).toString('base64') }).id, r = s.call(PAY, 'import.get', { id }); if (r.batch.ValidRows) { s.call(PAY, 'import.submit', { id }); s.call(APP, 'import.decide', { id, approve: true }); } return r; };
  s.load('MERCHANTS', ['MerchantID,DBAName,Address,Status,BranchCode,AssignedOfficer'].concat(Array.from({ length: 8 }, (_, i) => `M-${101 + i},Shop ${i + 1},x,ACTIVE,PP01,${MSO}`)));
  s.activity = rows => s.load('ACTIVITY', ['MerchantID,LastTransactionDate,AsOfDate'].concat(rows.map(r => r.join(','))));
  s.m = id => s.rows('Merchants').find(m => m.MerchantID === id); s.rv = id => s.rows('Reviews').find(m => m.ReviewID === id);
  s.decide = (who, id, decision, x) => s.call(who, 'review.decide', { id, decision, Comment: 'ok', ...x });
  s.evidence = (who, refType, refId) => s.call(who, 'attachment.add', { refType, refId, url: 'https://example.test/e' });
  return s;
}

test('Inactivity opens a review by age of the last transaction and never changes the merchant', () => {
  const s = setup(); s.activity([['M-101', add(today, -10), today], ['M-102', add(today, -120), today], ['M-103', add(today, -250), today], ['M-104', '', today]]);
  assert.deepEqual(s.rows('Reviews').map(r => [r.MerchantID, r.Trigger, r.Stage, r.Officer]), [['M-102', 'INACTIVE 3-6 MONTHS', 'OFFICER REVIEW', MSO], ['M-103', 'INACTIVE OVER 6 MONTHS', 'OFFICER REVIEW', MSO]]);
  assert.ok(s.rows('Merchants').every(m => m.Status === 'ACTIVE'));
  assert.equal(s.call(SUP, 'review.scan').opened, 0, 'no duplicate reviews');
  assert.equal(s.raw(MSO, 'review.scan').code, 'DENIED');
  const b = Object.fromEntries(s.call(AUD, 'board.get', { board: 'termination' }).kpi.map(k => [k[0], k[1]]));
  assert.deepEqual([b['No transactions 3-6 months'], b['No transactions over 6 months'], b['Never transacted'], b['Open reviews'], b.Terminated], [1, 1, 1, 2, 0]);
  const bad = s.activity([['M-101', add(today, 1), today], ['M-102', add(today, -300), today], ['NOPE', today, today], ['M-103', add(today, -5), add(today, -40)]]);
  assert.match(bad.rows.map(r => r.errors).join(' '), /after the as-of date.*later transaction.*not found.*Newer activity/s);
});

test('Old activity data is never used to judge a merchant', () => {
  const s = setup(); s.activity([['M-101', add(today, -200), add(today, -60)]]); assert.equal(s.rows('Reviews').length, 0);
});

test('Termination needs officer, supervisor, approver, notice and the end date; people cannot double up', () => {
  const s = setup(); s.activity([['M-102', add(today, -250), today]]); const id = s.rows('Reviews')[0].ReviewID;
  assert.equal(s.raw(APP, 'review.decide', { id, decision: 'TERMINATE', Comment: 'x' }).code, 'DENIED');
  fails(() => s.call(MSO, 'review.decide', { id, decision: 'TERMINATE' }), /Findings/);
  s.decide(MSO, id, 'TERMINATE'); assert.equal(s.rv(id).Stage, 'SUPERVISOR REVIEW');
  assert.equal(s.raw(SUP2, 'review.decide', { id, decision: 'RETAIN', Comment: 'x' }).code, 'NOT_FOUND', 'other branch');
  s.decide(SUP, id, 'RETURN'); s.decide(MSO, id, 'TERMINATE');
  s.decide(SUP, id, 'TERMINATE', { NeedRisk: true }); assert.equal(s.rv(id).Stage, 'RISK REVIEW');
  s.decide(RISK, id, 'TERMINATE'); assert.equal(s.rv(id).Stage, 'APPROVAL');
  s.decide(APP, id, 'TERMINATE'); assert.equal(s.rv(id).Stage, 'NOTIFICATION'); assert.equal(s.m('M-102').Status, 'ACTIVE');
  const n = { id, NoticeDate: today, NoticeMethod: 'Letter' };
  fails(() => s.call(SUP, 'review.notice', { ...n, EffectiveDate: add(today, 5), Comment: 'quick' }), /30 days/);
  s.call(SUP, 'review.notice', { ...n, EffectiveDate: add(today, 30) });
  fails(() => s.call(SUP, 'review.finish', { id }), /cannot be completed earlier/); assert.equal(s.m('M-102').Status, 'ACTIVE');
  const c = s.sheets.Reviews.rows[0].indexOf('EffectiveDate'); s.sheets.Reviews.rows.find(r => r[0] === id)[c] = today;
  s.call(MSO, 'visit.save', { MerchantID: 'M-102', PlannedDate: today, Purpose: 'Training' });
  s.call(MSO, 'case.create', { MerchantID: 'M-102', Category: 'COMPLAINT', SubType: 'Slow support', Severity: 'LOW', Channel: 'PHONE', Description: 'x', ReportedDate: today });
  fails(() => s.call(SUP, 'review.finish', { id }), /Still outstanding: 1 open case/);
  s.call(SUP, 'review.finish', { id, Comment: 'case will be closed by phone' });
  assert.equal(s.m('M-102').Status, 'TERMINATED'); assert.equal(s.m('M-102').TerminatedDate, today); assert.equal(s.rows('Visits')[0].Status, 'CANCELLED');
});

test('A merchant that trades again cannot be terminated for inactivity; a kept merchant is not raised again', () => {
  const s = setup(); s.activity([['M-102', add(today, -250), today], ['M-103', add(today, -100), today]]); const [a, b] = s.rows('Reviews').map(r => r.ReviewID);
  s.activity([['M-102', today, today]]); fails(() => s.decide(MSO, a, 'TERMINATE'), /traded again/);
  s.decide(MSO, b, 'RETAIN'); s.decide(SUP, b, 'RETAIN'); assert.deepEqual([s.rv(b).Stage, s.rv(b).Outcome], ['CLOSED', 'RETAINED']); assert.equal(s.call(SUP, 'review.scan').opened, 0);
});

test('Editing or importing cannot terminate or reopen a merchant', () => {
  const s = setup(), m = s.m('M-101'); fails(() => s.call(SUP, 'merchant.save', { ...m, Status: 'TERMINATED' }), /approved review/);
  fails(() => s.call(SUP, 'merchant.save', { ...m, MerchantID: 'M-900', Status: 'TERMINATED', _new: true }), /cannot start/);
  assert.match(s.load('MERCHANTS', ['MerchantID,DBAName,Address,Status', 'M-101,Shop 1,x,TERMINATED']).rows[0].errors, /approved review/);
  const c = s.sheets.Merchants.rows[0].indexOf('Status'); s.sheets.Merchants.rows.find(r => r[0] === 'M-101')[c] = 'TERMINATED'; fails(() => s.call(SUP, 'merchant.save', { ...m, Status: 'ACTIVE' }), /cannot be reopened/);
});

test('A suspected fraud review is hidden from everyone but risk, approvers and its reporter', () => {
  const s = setup(), id = s.call(SUP, 'review.create', { MerchantID: 'M-105', Trigger: 'SUSPECTED FRAUD', Details: 'many refunds' }).id;
  assert.deepEqual([s.rv(id).Stage, s.rv(id).DueDate], ['RISK REVIEW', add(today, 1)]);
  [MSO, AUD, O].forEach(u => { assert.equal(s.call(u, 'review.list').total, 0); assert.equal(s.raw(u, 'review.get', { id }).code, 'NOT_FOUND'); assert.notEqual(s.raw(u, 'attachment.list', { refType: 'REVIEW', refId: id }).ok, true); assert.equal(s.call(u, 'merchant.get', { id: 'M-105' }).reviews.length, 0); });
  assert.equal(s.call(AUD, 'report.run', { id: 'reviews', filters: {} }).total, 0);
  assert.ok(!s.rows('AuditLog').some(a => a.Action === 'review.open' && /M-105|FRAUD/.test(a.After))); assert.ok(!s.rows('Notifications').some(n => n.RefType === 'REVIEW' && /Shop|M-105|FRAUD/i.test(n.Title) || n.Email === MSO && n.RefID === id));
  s.evidence(RISK, 'REVIEW', id); s.decide(RISK, id, 'TERMINATE');
  const g = s.call(SUP, 'review.get', { id }); assert.deepEqual([g.review.Stage, g.review.Recommendation, g.events.length, g.canAct], ['RESTRICTED', '', 0, false]); assert.equal(s.call(SUP, 'attachment.list', { refType: 'REVIEW', refId: id }).length, 0);
  assert.equal(s.raw(SUP, 'attachment.get', { id: s.rows('Attachments')[0].AttachmentID }).code, 'DENIED');
  assert.ok(!JSON.stringify(s.call(SUP, 'review.list')).includes('TERMINATE'));
  s.decide(APP, id, 'TERMINATE'); assert.notEqual(s.raw(SUP, 'review.notice', { id, NoticeDate: today, NoticeMethod: 'Letter', EffectiveDate: today, Comment: 'x' }).ok, true);
  s.call(RISK, 'review.notice', { id, NoticeDate: today, NoticeMethod: 'Letter', EffectiveDate: today, Comment: 'confirmed fraud' }); s.call(RISK, 'review.finish', { id }); assert.equal(s.m('M-105').Status, 'TERMINATED');
  assert.equal(s.call(SUP, 'review.create', { MerchantID: 'M-106', Trigger: 'MERCHANT REQUEST', Details: 'closing shop' }).stage, 'OFFICER REVIEW');
});

const REF = { MerchantID: 'M-101', Scheme: 'VISA', TransactionRef: 'RRN612345678901', TransactionDate: add(today, -3), Currency: 'USD', OriginalAmount: 100.1, RefundAmount: 40.05, Reason: 'Wrong amount', CardLast4: '1111' };
test('A refund is requested, verified, approved, tracked and reconciled by separate people', () => {
  const s = setup(), act = (u, id, action, x) => s.call(u, 'refund.act', { id, action, ...x }), id = s.call(MSO, 'refund.create', REF).id, R = () => s.rows('Refunds')[0];
  assert.equal(s.raw(MSO, 'refund.act', { id, action: 'VERIFY', ConfirmedAmount: 100.1, Source: 'x' }).code, 'DENIED');
  fails(() => act(PAY, id, 'VERIFY', { ConfirmedAmount: 90, Source: 'Switch' }), /does not match/); fails(() => act(APP, id, 'APPROVE'), /is submitted/);
  act(PAY, id, 'VERIFY', { ConfirmedAmount: 100.1, Source: 'Switch' }); assert.equal(s.raw(PAY, 'refund.act', { id, action: 'APPROVE' }).code, 'DENIED');
  fails(() => act(PAY, id, 'START'), /is verified/); act(APP, id, 'APPROVE'); act(PAY, id, 'START');
  fails(() => act(PAY, id, 'COMPLETE', { ProcessedDate: today }), /Payment system reference/); act(PAY, id, 'COMPLETE', { ProcessedDate: today, ProcessReference: 'PS-1' });
  assert.equal(s.raw(PAY, 'refund.act', { id, action: 'RECONCILE', SettledAmount: 40.05, SettlementRef: 'S' }).code, 'DENIED', 'processor cannot reconcile');
  fails(() => act(PAY2, id, 'RECONCILE', { SettledAmount: 40, SettlementRef: 'S1' }), /Explain/); act(PAY2, id, 'RECONCILE', { SettledAmount: 40, SettlementRef: 'S1', Comment: 'fee taken' }); assert.equal(R().Reconciliation, 'DIFFERENCE');
  const rec = s.call(AUD, 'report.run', { id: 'paymentrecon', filters: {} }); assert.equal(rec.rows[0][rec.cols.findIndex(c => c.h === 'Difference')], -0.05);
  act(PAY2, id, 'RECONCILE', { SettledAmount: 40.05, SettlementRef: 'S2' }); assert.equal(R().Reconciliation, 'MATCHED');
  const d = s.call(APP, 'board.get', { board: 'refunds' }); assert.deepEqual([d.money[0].completed, d.money[0].unmatched], [40.05, 0]);
});

test('Refunds cannot exceed the transaction, repeat a dispute, or hold a card number', () => {
  const s = setup(); s.call(MSO, 'refund.create', REF); fails(() => s.call(MSO, 'refund.create', { ...REF, RefundAmount: 60.06 }), /cannot exceed/); s.call(MSO, 'refund.create', { ...REF, RefundAmount: 60.05 });
  fails(() => s.call(MSO, 'refund.create', { ...REF, RefundAmount: 1, OriginalAmount: 500 }), /different merchant, amount/);
  fails(() => s.call(MSO, 'refund.create', { ...REF, TransactionRef: '4111111111111111' }), /card number/); fails(() => s.call(MSO, 'refund.create', { ...REF, TransactionRef: 'A123', Details: 'card 4111 1111 1111 1111' }), /card number/); fails(() => s.call(MSO, 'refund.create', { ...REF, CardLast4: '41111' }), /last 4/);
  s.call(MSO, 'refund.create', { ...REF, TransactionRef: '74564500012345678901234' });
  fails(() => s.call(MSO, 'refund.create', { ...REF, TransactionRef: 'KH01', Scheme: 'KHQR', Currency: 'KHR', OriginalAmount: 1000.5 }), /whole number of riel/); fails(() => s.call(MSO, 'refund.create', { ...REF, TransactionRef: 'B123', RefundAmount: 1.005 }), /2 decimals/);
  assert.equal(s.raw(MSO, 'refund.create', { ...REF, MerchantID: 'DEMO-0003' }).code, 'DENIED'); assert.equal(s.raw(DEV, 'refund.list').code, 'DENIED');
  const id = s.rows('Refunds')[0].RefundID; s.call(PAY, 'refund.act', { id, action: 'VERIFY', ConfirmedAmount: 100.1, Source: 'x' }); s.call(APP, 'refund.act', { id, action: 'APPROVE' });
  const d = s.call(PAY, 'dispute.create', DSP); assert.equal(d.refund, id); fails(() => s.call(PAY, 'refund.act', { id, action: 'START' }), /pay the customer twice/);
});

const DSP = { MerchantID: 'M-101', Scheme: 'VISA', TransactionRef: REF.TransactionRef, TransactionDate: REF.TransactionDate, Currency: 'USD', Amount: 100.1, DisputeType: 'CHARGEBACK', SchemeCaseRef: 'VC-1', ReceivedDate: today, ResponseDue: add(today, 3) };
test('Disputes keep scheme deadlines, need evidence, move through stages and balance to the cent', () => {
  const s = setup(), act = (id, action, x, u = PAY) => s.call(u, 'dispute.act', { id, action, ...x }), D = () => s.rows('Disputes')[0];
  fails(() => s.call(PAY, 'dispute.create', { ...DSP, ResponseDue: '' }), /No deadline rule/); s.call(O, 'schemerule.save', { Scheme: 'VISA', DisputeType: 'CHARGEBACK', ResponseDays: 20, Source: 'bank test rule' });
  assert.equal(s.raw(PAY, 'schemerule.save', { Scheme: 'UPI', DisputeType: 'CHARGEBACK', ResponseDays: 1, Source: 'x' }).code, 'DENIED');
  const id = s.call(PAY, 'dispute.create', { ...DSP, ResponseDue: '' }).id; assert.equal(D().ResponseDue, add(today, 20)); fails(() => s.call(PAY, 'dispute.create', { ...DSP, TransactionRef: 'OTHER1' }), /already recorded/);
  act(id, 'EVIDENCE', { Comment: 'signed slip' }); assert.ok(s.rows('Notifications').some(n => n.Email === MSO && /Evidence needed/.test(n.Title)));
  const resp = { ResponseDate: today, ResponseRef: 'R1' }; fails(() => act(id, 'RESPOND', resp), /Attach the evidence/); s.evidence(MSO, 'DISPUTE', id); act(id, 'RESPOND', resp);
  fails(() => act(id, 'ADVANCE', { DisputeType: 'RETRIEVAL REQUEST', ReceivedDate: today, ResponseDue: today }), /later stage/); act(id, 'ADVANCE', { DisputeType: 'PRE-ARBITRATION', ReceivedDate: today, ResponseDue: add(today, 2) });
  assert.deepEqual([D().Status, D().DisputeType], ['OPEN', 'PRE-ARBITRATION']); assert.equal(s.call(PAY, 'dispute.list', { status: 'DUE SOON' }).total, 1); act(id, 'ESCALATE', { Comment: 'large' }); assert.equal(D().EscalationLevel, 1);
  const fin = { Outcome: 'PARTLY WON', RecoveredAmount: 60.05, LossAmount: 40.05, Fees: 5, Liability: 'BANK', Comment: 'x' };
  fails(() => act(id, 'RESOLVE', { ...fin, LossAmount: 40 }), /must equal/); fails(() => act(id, 'RESOLVE', { ...fin, Outcome: 'WON' }), /cannot have a loss/); fails(() => act(id, 'RESOLVE', { ...fin, Liability: '' }), /bears the loss/); act(id, 'RESOLVE', fin);
  assert.equal(s.raw(PAY, 'dispute.act', { id, action: 'RECONCILE', SettledAmount: 45.05, SettlementRef: 'x' }).code, 'DENIED'); act(id, 'RECONCILE', { SettledAmount: 45.05, SettlementRef: 'x' }, PAY2); assert.equal(D().Reconciliation, 'MATCHED');
  fails(() => s.call(MSO, 'refund.create', REF), /pay the customer twice/);
  const b = s.call(AUD, 'board.get', { board: 'disputes' }).money[0]; assert.deepEqual([b.disputed, b.recovered, b.bank, b.merchant, b.fees], [100.1, 60.05, 40.05, 0, 5]);
});

/** Puts n terminals live at merchants M-101.. */
function fleet(n) {
  const s = setup(), H = s.sheets.Assets.rows[0];
  for (let i = 0; i < n; i++) { const o = { AssetID: 'AST-T' + i, AssetType: 'SERIAL', ItemCode: 'TRM-Q2P', Identifier: 'T' + i, Status: 'DEPLOYED', MerchantID: 'M-' + (101 + i % 8) }; s.sheets.Assets.rows.push(H.map(h => o[h] || '')); }
  s.rel = (v, code, x) => s.call(DEV, 'release.save', { AppName: 'ABC Pay', Version: v, VersionCode: code, ReleaseDate: today, Notes: 'n', PackageRef: 'pkg', Models: 'TRM-Q2P', ...x }).id;
  s.ract = (u, id, action) => s.call(u, 'release.act', { id, action, Comment: 'c' }); s.batch = (id, x, u = DEV) => s.call(u, 'batch.create', { ReleaseID: id, PlannedDate: today, ...x });
  s.run = (b, bad = 0) => { s.call(DEV, 'batch.start', { id: b, TmsReference: 'JOB' }); const l = s.call(DEV, 'batch.get', { id: b }).lines; s.call(DEV, 'batch.results', { id: b, results: l.map((x, i) => x.Identifier + (i < bad ? ', FAILED, no network' : ', SUCCESS')).join('\n') }); return s.call(DEV, 'batch.finish', { id: b }); };
  s.live = (v, code, x) => { const id = s.rel(v, code, x); s.ract(DEV, id, 'UAT_START'); s.ract(SUP, id, 'UAT_PASS'); s.run(s.batch(id, { BatchType: 'PILOT', merchants: ['M-101'] }).id); s.ract(APP, id, 'APPROVE'); return id; };
  return s;
}

test('A release passes UAT, a pilot and approval before any rollout, with separate people', () => {
  const s = fleet(24), id = s.rel('2.0', 20); fails(() => s.rel('2.0', 21), /already registered/); fails(() => s.rel('2.1', 20), /already registered/); fails(() => s.rel('3.0', 30, { Models: 'KHQR-STK' }), /not a terminal/);
  fails(() => s.batch(id, { BatchType: 'ROLLOUT' }), /must be approved/); fails(() => s.batch(id, { BatchType: 'PILOT', merchants: ['M-101'] }), /Testing must be passed/);
  s.ract(DEV, id, 'UAT_START'); assert.equal(s.raw(DEV, 'release.act', { id, action: 'UAT_PASS', Comment: 'x' }).code, 'DENIED'); s.ract(SUP, id, 'UAT_PASS'); fails(() => s.ract(APP, id, 'APPROVE'), /Finish a pilot/);
  fails(() => s.batch(id, { BatchType: 'PILOT' }), /pilot merchant/); const p = s.batch(id, { BatchType: 'PILOT', merchants: ['M-101'] }); assert.equal(p.terminals, 3);
  s.run(p.id, 1); fails(() => s.ract(APP, id, 'APPROVE'), /66.7%/); const p2 = s.batch(id, { BatchType: 'PILOT', merchants: ['M-101'] }); assert.equal(p2.terminals, 1, 'only the failed terminal is left'); s.run(p2.id); s.ract(APP, id, 'APPROVE');
  const a = s.batch(id, { BatchType: 'ROLLOUT', Size: 10 }); assert.equal(a.terminals, 10); fails(() => s.batch(id, { BatchType: 'ROLLOUT' }), /open batch/); fails(() => s.call(DEV, 'batch.finish', { id: a.id }), /is planned/);
  s.call(DEV, 'batch.start', { id: a.id, TmsReference: 'J' }); fails(() => s.call(DEV, 'batch.results', { id: a.id, results: 'ZZZ, SUCCESS' }), /not in this batch/); const l = s.call(DEV, 'batch.get', { id: a.id }).lines;
  s.call(DEV, 'batch.results', { id: a.id, results: l.map((x, i) => x.Identifier + (i < 4 ? ', FAILED, low battery' : ', SUCCESS')).join('\n') }); s.call(DEV, 'batch.finish', { id: a.id });
  fails(() => s.batch(id, { BatchType: 'ROLLOUT' }), /below 95%/); fails(() => s.batch(id, { BatchType: 'ROLLOUT', Override: true, Comment: 'x' }), /release approver/);
  const v = Object.fromEntries(s.call(AUD, 'board.get', { board: 'versions' }).kpi.map(k => [k[0], k[1]])); assert.deepEqual([v['Terminals tracked'], v['On the latest version'], v['Version unknown']], [24, 9, 15]);
  const u = s.call(AUD, 'board.get', { board: 'updates' }); assert.deepEqual([u.kpi[0][1], u.releases[0].success, u.releases[0].failed, u.errors[0].label, u.errors[0].n], ['64.3%', 9, 5, 'low battery', 4]);
  assert.equal(s.call(MSO, 'version.list').total, 24); assert.equal(s.call(SUP2, 'version.list').total, 0);
});

test('A stopped bad batch still blocks the next one, and rollback returns terminals to the old version', () => {
  const s = fleet(16); s.live('1.0', 10); const old = s.batch(s.rows('Releases')[0].ReleaseID, { BatchType: 'ROLLOUT' }); s.run(old.id);
  const id = s.live('2.0', 20, { RollbackVersion: '1.0' }); assert.equal(s.call(DEV, 'version.list', { state: 'OUTDATED' }).total, 14);
  const b = s.batch(id, { BatchType: 'ROLLOUT', Size: 6 }).id; s.call(DEV, 'batch.start', { id: b, TmsReference: 'J' }); const l = s.call(DEV, 'batch.get', { id: b }).lines;
  s.call(DEV, 'batch.results', { id: b, results: l[0].Identifier + ', FAILED, crash\n' + l[1].Identifier + ', SUCCESS' }); s.call(DEV, 'batch.finish', { id: b, stop: true, Comment: 'crashes' }); fails(() => s.batch(id, { BatchType: 'ROLLOUT' }), /below 95%/);
  assert.equal(s.raw(DEV, 'batch.create', { ReleaseID: id, BatchType: 'ROLLBACK', PlannedDate: today, Comment: 'x' }).code, 'DENIED');
  const r = s.batch(id, { BatchType: 'ROLLBACK', Comment: 'crashes' }, APP); assert.equal(r.terminals, 3); assert.equal(s.rows('Releases')[1].Status, 'ROLLED BACK'); s.run(r.id);
  assert.ok(s.rows('TerminalApps').every(t => t.Version === '1.0')); assert.equal(s.call(DEV, 'version.list', { state: 'CURRENT' }).total, 16);
  const up = s.load('VERSIONS', ['Identifier,AppName,Version,AsOfDate', `T0,abc pay,0.9,${today}`, `NOPE,ABC Pay,1,${today}`]); assert.equal(up.batch.ValidRows, 1); assert.equal(s.rows('TerminalApps').find(t => t.AssetID === 'AST-T0').Version, '0.9');
});

test('Version 2 database upgrades without returning permissions an administrator removed', () => {
  const s = setup(); s.props.SCHEMA_VERSION = '2'; ['Reviews', 'Refunds', 'Disputes', 'SchemeRules', 'Releases', 'AppBatches', 'BatchTerminals', 'TerminalApps'].forEach(t => delete s.sheets[t]);
  s.sheets.Merchants.rows = s.sheets.Merchants.rows.map(r => r.slice(0, 24)); s.sheets.Roles.rows = s.sheets.Roles.rows.filter(r => !['RISK', 'PAYOPS', 'APPSUPPORT'].includes(r[0])).map(r => r[0] === 'MSO' ? ['MSO', 'Field team', 'visit.record,merchant.view'] : r); s.sheets.Settings.rows = s.sheets.Settings.rows.filter(r => !/INACTIVE|REFUND|NOTICE/.test(r[0]));
  const b = s.call(MSO, 'system.boot'); assert.ok(b.perms.includes('refund.create')); assert.ok(!b.perms.includes('case.create'), 'removed permission stays removed'); assert.equal(s.props.SCHEMA_VERSION, '4'); assert.equal(s.sheets.Merchants.rows[0][24], 'LastTransactionDate'); assert.equal(s.m('M-101').DBAName, 'Shop 1');
  assert.equal(b.lookups.REFUND_REASON.length, 7); s.activity([['M-101', add(today, -250), today]]); assert.equal(s.rows('Reviews').length, 1); assert.equal(s.rows('Roles').filter(r => r.Role === 'RISK').length, 1);
});

test('Every dashboard and report opens for the auditor, and nothing opens for an anonymous visitor', () => {
  const s = fleet(3); s.live('1.0', 10); s.call(MSO, 'refund.create', REF); s.call(PAY, 'dispute.create', { ...DSP, TransactionRef: 'Z999' });
  const menu = s.call(AUD, 'board.menu'); assert.equal(menu.length, 6); menu.forEach(m => assert.ok(s.call(AUD, 'board.get', { board: m.id }).kpi.length));
  s.call(AUD, 'report.menu').forEach(r => s.call(AUD, 'report.run', { id: r.id, filters: {} })); ['review.list', 'refund.list', 'dispute.list', 'release.list', 'version.list', 'board.get'].forEach(a => assert.equal(s.raw('', a, { board: 'refunds' }).code, 'AUTH'));
  assert.equal(s.raw(DEV, 'board.get', { board: 'refunds' }).code, 'DENIED'); s.ctx.scheduledDaily({ triggerUid: 'trg-scheduledDaily' });
  s.call(O, 'setting.save', { values: { NOTICE_DAYS: 14 } }); fails(() => s.call(O, 'setting.save', { values: { LONG_INACTIVE_MONTHS: 3 } }), /must be longer/);
});
