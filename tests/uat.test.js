/** BRD section 16/18 acceptance scenarios. Run: node --test tests/uat.test.js */
const test = require('node:test'), assert = require('node:assert/strict'), { create } = require('./harness');
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Phnom_Penh' }).format(new Date());
const U = { admin: 'owner@abc.test', ctl: 'ctl@abc.test', ctl2: 'ctl2@abc.test', app: 'app@abc.test', sup: 'sup@abc.test', mso: 'mso@abc.test', mso2: 'mso2@abc.test', aud: 'aud@abc.test' };
const icc = n => '8985500000000000' + String(n).padStart(3, '0');

function setup() {
  const s = create();
  s.call(U.admin, 'system.install', { sample: true });
  [['ctl', 'CONTROLLER', 'ALL'], ['ctl2', 'CONTROLLER', 'ALL'], ['app', 'APPROVER', 'ALL'], ['sup', 'SUPERVISOR', 'BRANCH', 'PP01'], ['mso', 'MSO', 'OWN'], ['mso2', 'KHQR', 'OWN'], ['aud', 'AUDITOR', 'ALL']]
    .forEach(([k, r, sc, b]) => s.call(U.admin, 'user.save', { Email: U[k], Name: k, Role: r, Scope: sc, Branches: b || '', _new: true }));
  s.call(U.sup, 'merchant.assign', { ids: ['DEMO-0001', 'DEMO-0002'], Officer: U.mso });
  s.bal = (i, l) => s.rows('Balances').find(b => b.ItemCode === i && b.LocationCode === (l || 'WH-CENTRAL')) || { OnHand: 0, Reserved: 0, Quarantine: 0, InTransit: 0 };
  s.receive = lines => { const r = s.call(U.ctl, 'receipt.create', { LocationCode: 'WH-CENTRAL', Source: 'Vendor', DocReference: 'INV-' + Math.random(), DocDate: today, lines }); s.call(U.ctl2, 'receipt.verify', { DocID: r.id, approve: true }); return r.id; };
  s.request = (lines, m = 'DEMO-0001') => s.call(U.mso, 'request.save', { MerchantID: m, Purpose: 'New merchant deployment', RequiredDate: today, lines, submit: true }).id;
  s.approve = (id, qty) => { s.call(U.sup, 'request.review', { RequestID: id, decision: 'RECOMMEND' }); const g = s.call(U.app, 'request.get', { id }); return s.call(U.app, 'request.approve', { RequestID: id, decision: 'APPROVE', Comment: 'ok', lines: g.lines.map(l => ({ LineID: l.LineID, Qty: qty === undefined ? l.QtyRequested : qty, LocationCode: 'WH-CENTRAL' })) }); };
  s.issue = (id, lines, extra) => { const g = s.call(U.ctl, 'request.get', { id }); return s.call(U.ctl, 'request.issue', { RequestID: id, HandoverRef: 'HO-1', lines: lines.map(l => ({ LineID: g.lines.find(x => x.ItemCode === l.ItemCode).LineID, ...l })), ...extra }); };
  s.confirm = (doc, f = l => ({ QtyReceived: l.Qty, QtyDamaged: 0 }), c = '') => s.call(U.mso, 'request.confirm', { DocID: doc, Comment: c, lines: s.rows('StockDocLines').filter(l => l.DocID === doc).map(l => ({ LineID: l.LineID, ...f(l) })) });
  s.ok = () => { const r = s.call(U.aud, 'report.run', { id: 'reconciliation' }); const k = r.cols.findIndex(c => c.h === 'Result'); assert.deepEqual(r.rows.filter(x => x[k] !== 'OK'), [], 'ledger must reconcile'); };
  return s;
}
const fails = (fn, re) => assert.throws(fn, e => { assert.match(e.message, re); return true; });
const xlsx = (s, t, cols, rows) => s.ctx.Utilities.base64Encode(s.ctx.writeXlsx_('t.xlsx', [{ name: 'S', table: t, cols: cols.map(h => ({ h, type: h === 'Quantity' ? 'number' : h === 'AsOfDate' ? 'date' : 'text' })), rows }]).getBytes());

test('Access: unknown users, roles and setup are protected', () => {
  const s = create();
  assert.equal(s.raw('x@y.z', 'system.install').code, 'DENIED');
  assert.equal(s.call(U.admin, 'system.boot').needsSetup, true);
  const t = setup();
  assert.equal(t.raw('stranger@abc.test', 'stock.list').code, 'AUTH');
  assert.equal(t.raw('', 'stock.list').code, 'AUTH');
  assert.equal(t.raw(U.mso, 'user.list').code, 'DENIED');
  assert.equal(t.raw(U.admin, 'constructor').code, 'NOT_FOUND');
  assert.equal(t.raw(U.admin, 'system.install').ok, false);
  assert.equal(t.raw(U.admin, 'stock.list', { _actAs: U.mso }).code, 'DENIED', 'no impersonation outside UAT mode');
  t.call(U.admin, 'setting.save', { values: { UAT_MODE: true } });
  assert.equal(t.call(U.admin, 'system.boot', { _actAs: U.mso }).user.email, U.mso);
  assert.equal(t.raw(U.sup, 'stock.list', { _actAs: U.app }).code, 'DENIED', 'only the owner can use UAT mode');
  // Only api, doGet and the self-checking handlers are callable from the browser.
  const pub = Object.keys(t.ctx).filter(k => typeof t.ctx[k] === 'function' && !k.endsWith('_'));
  assert.deepEqual(pub.sort(), ['api', 'doGet', 'graphCallback', 'scheduledDaily', 'scheduledSync']);
});

test('UAT-01/02: opening stock import previews, approves, posts; duplicates rejected', () => {
  const s = setup(), cols = ['ImportBatchID', 'ItemCode', 'LocationCode', 'Quantity', 'AsOfDate', 'SerialNo', 'SIMICCID'];
  const up = rows => s.call(U.ctl, 'import.upload', { type: 'OPENING', name: 'o.xlsx', data: xlsx(s, 'tbl_OpeningStock', cols, rows) }).id;
  const id = up([['B1', 'KHQR-STK', 'WH-CENTRAL', 500, today, '', ''], ['B1', 'TRM-Q2P', 'WH-CENTRAL', 1, today, 'SN-0001', ''], ['B1', 'TRM-Q2P', 'WH-CENTRAL', 1, today, 'SN-0001', ''], ['B1', 'SIM-DATA', 'WH-CENTRAL', 1, today, '', icc(1)], ['B1', 'NOPE', 'NOWHERE', -1, 'bad', '', '']]);
  const g = s.call(U.ctl, 'import.get', { id });
  assert.equal(g.batch.ValidRows, 3); assert.equal(g.batch.RejectedRows, 2);
  assert.match(g.rows.find(r => r.no === 4).errors, /more than once/);
  const bad = g.rows.find(r => r.no === 6).errors;
  [/NOPE/, /NOWHERE/, /Quantity/, /As-of date/].forEach(re => assert.match(bad, re));
  assert.equal(s.bal('KHQR-STK').OnHand, 0, 'preview does not post');
  s.call(U.ctl, 'import.submit', { id });
  assert.equal(s.raw(U.ctl, 'import.decide', { id, approve: true }).code, 'DENIED');
  s.call(U.app, 'import.decide', { id, approve: true });
  assert.equal(s.bal('KHQR-STK').OnHand, 500); assert.equal(s.bal('TRM-Q2P').OnHand, 1); assert.equal(s.bal('SIM-DATA').OnHand, 1);
  assert.equal(s.rows('Assets').find(a => a.AssetType === 'SIM').Identifier, icc(1), 'ICCID digits kept');
  const again = s.call(U.ctl, 'import.get', { id: up([['B1', 'KHQR-STK', 'WH-CENTRAL', 500, today, '', ''], ['B1', 'TRM-Q2P', 'WH-CENTRAL', 1, today, 'SN-0001', '']]) });
  assert.equal(again.batch.ValidRows, 0); assert.match(again.rows[0].errors + again.rows[1].errors, /already/);
  s.ok();
});

test('Stock-in counts only after a second person verifies; duplicates blocked', () => {
  const s = setup(), p = { LocationCode: 'WH-CENTRAL', Source: 'Vendor', DocReference: 'INV-1', DocDate: today, lines: [{ ItemCode: 'TRM-Q2P', Identifiers: 'SN-1001, 123456789012345, Q2, W1\nSN-1002' }, { ItemCode: 'PAPER-57', Qty: 10, BatchNo: 'b1' }] };
  const r = s.call(U.ctl, 'receipt.create', p);
  assert.equal(s.bal('TRM-Q2P').OnHand, 0);
  assert.equal(s.raw(U.ctl, 'receipt.verify', { DocID: r.id, approve: true }).code, 'DENIED');
  s.call(U.ctl2, 'receipt.verify', { DocID: r.id, approve: true });
  assert.equal(s.bal('TRM-Q2P').OnHand, 2);
  fails(() => s.call(U.ctl, 'receipt.create', p), /Duplicate receipt/);
  fails(() => s.call(U.ctl, 'receipt.create', { ...p, DocReference: 'INV-2' }), /already registered/);
  fails(() => s.call(U.ctl, 'receipt.create', { ...p, DocReference: 'INV-3', lines: [{ ItemCode: 'TRM-Q2P', Identifiers: 'SN-2222, 123456789012345' }] }), /IMEI/);
  fails(() => s.call(U.ctl2, 'receipt.verify', { DocID: r.id, approve: true }), /already posted/);
  const rev = s.call(U.ctl, 'receipt.reverse', { DocID: r.id, Remarks: 'wrong vendor' });
  s.call(U.app, 'adjust.decide', { DocID: rev.id, approve: true });
  assert.equal(s.bal('TRM-Q2P').OnHand, 0); assert.equal(s.rows('StockDocs').find(d => d.DocID === r.id).Status, 'REVERSED');
  assert.equal(s.rows('Ledger').length, 4, 'original entries kept'); s.ok();
});

test('UAT-03..06: request, approve, partial issue, confirm, close', () => {
  const s = setup(); s.receive([{ ItemCode: 'KHQR-STK', Qty: 100 }, { ItemCode: 'TRM-Q2P', Identifiers: ['SN-0001', 'SN-0002'] }]);
  const id = s.request([{ ItemCode: 'KHQR-STK', Qty: 40 }, { ItemCode: 'TRM-Q2P', Qty: 1 }]);
  assert.deepEqual([s.bal('KHQR-STK').OnHand, s.bal('KHQR-STK').Reserved], [100, 0]);
  s.approve(id);
  assert.deepEqual([s.bal('KHQR-STK').OnHand, s.bal('KHQR-STK').Reserved], [100, 40]);
  fails(() => s.issue(id, [{ ItemCode: 'KHQR-STK', Qty: 41 }]), /only 40 approved/);
  fails(() => s.issue(id, [{ ItemCode: 'TRM-Q2P', Identifiers: ['SN-9999'] }]), /not a registered/);
  assert.equal(s.raw(U.app, 'request.issue', { RequestID: id }).code, 'DENIED');
  const r = s.issue(id, [{ ItemCode: 'KHQR-STK', Qty: 30 }, { ItemCode: 'TRM-Q2P', Identifiers: ['SN-0002'] }]);
  assert.equal(r.status, 'Partially Issued');
  assert.deepEqual([s.bal('KHQR-STK').OnHand, s.bal('KHQR-STK').Reserved], [70, 10]);
  assert.equal(s.rows('Assets').find(a => a.Identifier === 'SN-0002').Custodian, U.mso);
  assert.equal(s.raw(U.mso2, 'request.confirm', { DocID: r.docs[0], lines: [] }).code, 'DENIED');
  s.confirm(r.docs[0]);
  const c = s.call(U.ctl, 'request.cancel', { RequestID: id, Reason: 'not needed' });
  assert.equal(c.status, 'Completed'); assert.equal(s.bal('KHQR-STK').Reserved, 0); s.ok();
});

test('UAT-05: approval above available stock is blocked; partial and rejection need a reason', () => {
  const s = setup(); s.receive([{ ItemCode: 'KHQR-STK', Qty: 10 }]);
  const id = s.request([{ ItemCode: 'KHQR-STK', Qty: 40 }]);
  fails(() => s.approve(id), /Insufficient stock/);
  const line = s.call(U.app, 'request.get', { id }).lines[0].LineID;
  fails(() => s.call(U.app, 'request.approve', { RequestID: id, decision: 'APPROVE', lines: [{ LineID: line, Qty: 5, LocationCode: 'WH-CENTRAL' }] }), /comment/i);
  assert.equal(s.bal('KHQR-STK').Reserved, 0, 'failed approval leaves nothing behind');
  assert.equal(s.call(U.app, 'request.approve', { RequestID: id, decision: 'APPROVE', Comment: 'limited', lines: [{ LineID: line, Qty: 5, LocationCode: 'WH-CENTRAL' }] }).status, 'Partially Approved');
  s.call(U.mso, 'request.cancel', { RequestID: id, Reason: 'x' });
  assert.equal(s.bal('KHQR-STK').Reserved, 0); assert.equal(s.rows('Requests')[0].Status, 'Cancelled'); s.ok();
});

test('Correction loop, shortage exception and separation of duties', () => {
  const s = setup(); s.receive([{ ItemCode: 'KHQR-STK', Qty: 50 }]);
  const id = s.request([{ ItemCode: 'KHQR-STK', Qty: 10 }]);
  s.call(U.sup, 'request.review', { RequestID: id, decision: 'RETURN', Comment: 'fix' });
  s.call(U.mso, 'request.save', { RequestID: id, MerchantID: 'DEMO-0001', Purpose: 'Replacement', RequiredDate: today, submit: true, lines: [{ ItemCode: 'KHQR-STK', Qty: 8 }, { ItemCode: 'KHQR-STD', Qty: 1 }] });
  s.call(U.mso, 'request.cancel', { RequestID: id, Reason: 'again' });
  const own = s.call(U.sup, 'request.save', { MerchantID: 'DEMO-0001', Purpose: 'Replacement', RequiredDate: today, submit: true, lines: [{ ItemCode: 'KHQR-STK', Qty: 1 }] }).id;
  assert.equal(s.raw(U.sup, 'request.review', { RequestID: own, decision: 'RECOMMEND' }).code, 'DENIED');
  const b = s.request([{ ItemCode: 'KHQR-STK', Qty: 10 }]); s.approve(b);
  const doc = s.issue(b, [{ ItemCode: 'KHQR-STK', Qty: 10 }]).docs[0];
  fails(() => s.confirm(doc, () => ({ QtyReceived: 7, QtyDamaged: 1 })), /comment/i);
  assert.equal(s.confirm(doc, () => ({ QtyReceived: 7, QtyDamaged: 1 }), 'box open').status, 'Received');
  s.rows('Exceptions').forEach(x => s.call(U.ctl, 'exception.resolve', { id: x.ExceptionID, Resolution: 'checked' }));
  assert.equal(s.rows('Requests').find(r => r.RequestID === b).Status, 'Completed');
});

test('UAT-07: unauthorised adjustment is denied and logged; approved one posts before/after', () => {
  const s = setup(); s.receive([{ ItemCode: 'KHQR-STK', Qty: 50 }]);
  const p = { LocationCode: 'WH-CENTRAL', SubType: 'DECREASE', ReasonCode: 'Lost', Remarks: 'missing', lines: [{ ItemCode: 'KHQR-STK', Qty: 5 }] };
  assert.equal(s.raw(U.mso, 'adjust.create', p).code, 'DENIED');
  assert.ok(s.rows('AuditLog').some(a => a.Result === 'DENIED' && a.User === U.mso && a.Action === 'adjust.create'));
  const a = s.call(U.ctl, 'adjust.create', p);
  assert.equal(s.bal('KHQR-STK').OnHand, 50);
  s.call(U.app, 'adjust.decide', { DocID: a.id, approve: true });
  const l = s.rows('StockDocLines').find(x => x.DocID === a.id);
  assert.deepEqual([l.BeforeQty, l.AfterQty, s.bal('KHQR-STK').OnHand], [50, 45, 45]); s.ok();
});

test('UAT-08: damaged terminal returns to quarantine and cannot be issued', () => {
  const s = setup(); s.receive([{ ItemCode: 'TRM-Q2P', Identifiers: ['SN-0001', 'SN-0002'] }]);
  const id = s.request([{ ItemCode: 'TRM-Q2P', Qty: 1 }]); s.approve(id); s.confirm(s.issue(id, [{ ItemCode: 'TRM-Q2P', Identifiers: ['SN-0001'] }]).docs[0]);
  assert.equal(s.raw(U.mso2, 'return.create', { LocationCode: 'WH-CENTRAL', lines: [{ ItemCode: 'TRM-Q2P', Identifiers: ['SN-0001'], Condition: 'DAMAGED' }] }).code, 'DENIED');
  const r = s.call(U.mso, 'return.create', { LocationCode: 'WH-CENTRAL', RequestID: id, lines: [{ ItemCode: 'TRM-Q2P', Identifiers: ['SN-0001'], Condition: 'DAMAGED' }] });
  const line = s.call(U.ctl, 'doc.get', { id: r.id }).lines[0].LineID;
  fails(() => s.call(U.ctl, 'return.inspect', { DocID: r.id, accept: true, lines: [{ LineID: line, Decision: 'AVAILABLE' }] }), /quarantine/);
  s.call(U.ctl, 'return.inspect', { DocID: r.id, accept: true, lines: [{ LineID: line, Decision: 'QUARANTINE' }] });
  assert.deepEqual([s.bal('TRM-Q2P').OnHand, s.bal('TRM-Q2P').Quarantine], [1, 1]);
  const id2 = s.request([{ ItemCode: 'TRM-Q2P', Qty: 1 }]); s.approve(id2);
  fails(() => s.issue(id2, [{ ItemCode: 'TRM-Q2P', Identifiers: ['SN-0001'] }]), /QUARANTINE/); s.ok();
});

test('UAT-09: KHQR deployment needs evidence and verification, then updates merchant and usage', () => {
  const s = setup(); s.receive([{ ItemCode: 'KHQR-STK', Qty: 20 }, { ItemCode: 'KHQR-STD', Qty: 20 }, { ItemCode: 'TRM-Q2P', Identifiers: ['SN-0001'] }, { ItemCode: 'SIM-DATA', Identifiers: [icc(1)] }]);
  s.call(U.sup, 'target.save', { Period: today.slice(0, 7), BranchCode: 'PP01', NewTarget: 5, ReplacementTarget: 2 });
  const v = s.call(U.sup, 'visit.save', { MerchantID: 'DEMO-0001', Officer: U.mso, PlannedDate: today, Purpose: 'Replacement' }).id;
  const id = s.request([{ ItemCode: 'KHQR-STK', Qty: 3 }, { ItemCode: 'KHQR-STD', Qty: 1 }, { ItemCode: 'TRM-Q2P', Qty: 1 }, { ItemCode: 'SIM-DATA', Qty: 1 }]); s.approve(id);
  s.confirm(s.issue(id, [{ ItemCode: 'KHQR-STK', Qty: 3 }, { ItemCode: 'KHQR-STD', Qty: 1 }, { ItemCode: 'TRM-Q2P', Identifiers: ['SN-0001'] }, { ItemCode: 'SIM-DATA', Identifiers: [icc(1)] }]).docs[0]);
  const L = Object.fromEntries(s.call(U.mso, 'request.get', { id }).lines.map(l => [l.ItemCode, l.LineID]));
  const p = { MerchantID: 'DEMO-0001', VisitID: v, RequestID: id, DeployDate: today, DeployType: 'REPLACEMENT', Currency: 'KHR+USD', lines: [{ RequestLineID: L['KHQR-STK'], Qty: 2 }, { RequestLineID: L['KHQR-STD'], Qty: 1 }, { RequestLineID: L['TRM-Q2P'], Identifiers: ['SN-0001'] }, { RequestLineID: L['SIM-DATA'], Identifiers: [icc(1)] }] };
  fails(() => s.call(U.mso, 'deploy.create', { ...p, lines: [{ RequestLineID: L['KHQR-STK'], Qty: 4 }] }), /only 3/);
  fails(() => s.call(U.mso, 'deploy.create', { ...p, RequestID: '', lines: [] }), /non-stock/);
  const d = s.call(U.mso, 'deploy.create', p).id;
  fails(() => s.call(U.mso, 'deploy.create', { ...p, lines: [{ RequestLineID: L['KHQR-STK'], Qty: 2 }] }), /only 1/);
  fails(() => s.call(U.mso, 'deploy.submit', { id: d }), /evidence/);
  s.call(U.mso, 'attachment.add', { refType: 'DEPLOYMENT', refId: d, name: 'p.jpg', mime: 'image/jpeg', data: Buffer.from('x').toString('base64') });
  s.call(U.mso, 'deploy.submit', { id: d }); s.call(U.sup, 'deploy.verify', { id: d, approve: true });
  const m = s.rows('Merchants')[0], sim = s.rows('Assets').find(a => a.AssetType === 'SIM');
  assert.deepEqual([m.KHQRStatus, m.KHQRCurrency, m.SmartPOSStatus], ['DEPLOYED', 'KHR+USD', 'DEPLOYED']);
  assert.deepEqual([sim.Status, sim.LinkedAssetID], ['DEPLOYED', 'AST-SN-0001']);
  s.call(U.mso, 'visit.complete', { VisitID: v, VisitDate: today, Outcome: 'Completed - no issue', Notes: 'ok' });
  const t = s.call(U.sup, 'report.run', { id: 'targets' }); assert.equal(t.totals.ReplacementActual, 1);
  assert.equal(s.raw(U.mso2, 'attachment.get', { id: s.rows('Attachments')[0].AttachmentID }).code, 'DENIED');
  s.ok();
});

function connect(s) {
  s.call(U.admin, 'excel.config', { tenant: 'abc.onmicrosoft.com', clientId: '00000000-0000-0000-0000-000000000001', secret: 'TOPSECRET', scope: 'offline_access Files.ReadWrite' });
  const url = s.call(U.admin, 'excel.authUrl').url; assert.match(url, /code_challenge_method=S256/); assert.doesNotMatch(url, /TOPSECRET/);
  assert.match(s.ctx.graphCallback({ parameter: { code: 'c', nonce: 'forged' } }).html, /expired/);
  assert.match(s.ctx.graphCallback({ parameter: { code: 'c', nonce: s.state.nonce } }).html, /connected/);
  s.call(U.admin, 'excel.workbook', { location: '/Reports/Acquiring.xlsx' });
}
test('UAT-10: Excel export writes the right tables, keeps text exact and is idempotent', () => {
  const s = setup(); s.receive([{ ItemCode: 'KHQR-STK', Qty: 20 }]); connect(s);
  s.call(U.sup, 'merchant.save', { MerchantID: '00012345', DBAName: '=HYPERLINK("x")', Address: 'A', Status: 'ACTIVE', BranchCode: 'PP01', MCC: '0742', _new: true });
  const r = s.call(U.admin, 'excel.sync'); assert.equal(r.length, 14); assert.ok(r.every(x => x.status === 'SUCCESS'), JSON.stringify(r));
  const t = s.graph.table('tbl_MerchantMaster'); assert.equal(t.rows.length, 4);
  assert.deepEqual(t.rows[3].slice(0, 4), ['00012345', '=HYPERLINK("x")', '', '0742']);
  s.call(U.sup, 'merchant.save', { MerchantID: 'DEMO-0002', DBAName: 'Renamed', Address: 'A', Status: 'ACTIVE', BranchCode: 'PP01' });
  t.rows[0][6] = 'HACKED';
  s.call(U.admin, 'excel.sync');
  assert.equal(t.rows.length, 4); assert.equal(t.rows[1][1], 'Renamed'); assert.equal(t.rows[0][6], 'ACTIVE');
  const j = s.rows('Jobs').filter(x => x.TableName === 'tbl_MerchantMaster').pop(); assert.deepEqual([j.RowsAdded, j.RowsUpdated, j.RowsUnchanged], [0, 2, 2]);
  assert.ok(s.call(U.admin, 'excel.reconcile').every(x => !x.missing && !x.different));
  assert.doesNotMatch(JSON.stringify(s.call(U.admin, 'excel.status')), /TOPSECRET|"rt"|"at\d/);
  assert.doesNotMatch(JSON.stringify(s.rows('AuditLog')), /TOPSECRET/);
});

test('UAT-11: invalid merchant import reports field-level errors; valid rows commit', () => {
  const s = setup(), cols = ['MerchantID', 'DBAName', 'Address', 'Status', 'MCC', 'BranchCode'];
  fails(() => s.call(U.ctl, 'import.upload', { type: 'MERCHANTS', name: 'm.xlsx', data: xlsx(s, 'tbl_Wrong', cols, []) }), /no Excel Table named/);
  fails(() => s.call(U.ctl, 'import.upload', { type: 'MERCHANTS', name: 'm.csv', data: Buffer.from('MerchantID,DBAName\n1,2').toString('base64') }), /Missing column/);
  fails(() => s.call(U.ctl, 'import.upload', { type: 'MERCHANTS', name: 'm.exe', data: 'AAAA' }), /Only \.xlsx/);
  fails(() => s.call(U.ctl, 'import.upload', { type: 'MERCHANTS', name: 'm.xlsx', data: 'AAAA' }), /not a valid/);
  const id = s.call(U.ctl, 'import.upload', { type: 'MERCHANTS', name: 'm.csv', data: Buffer.from('MerchantID,DBAName,Address,Status,MCC,BranchCode\nM-100,"Tea, House",Street 1,ACTIVE,5814,PP01\nM-101,,Street 2,OPEN,58,XX').toString('base64') }).id;
  const g = s.call(U.ctl, 'import.get', { id }), e = g.rows.find(r => r.no === 3).errors;
  [/DBA name/, /Status must be/, /MCC/, /Branch "XX"/].forEach(re => assert.match(e, re));
  s.call(U.ctl, 'import.submit', { id }); s.call(U.app, 'import.decide', { id, approve: true });
  assert.equal(s.rows('Merchants').find(m => m.MerchantID === 'M-100').DBAName, 'Tea, House'); assert.ok(!s.rows('Merchants').some(m => m.MerchantID === 'M-101'));
});

test('UAT-12: Graph outage queues the job, stock keeps working, retry adds no duplicates', () => {
  const s = setup(); s.receive([{ ItemCode: 'KHQR-STK', Qty: 20 }]); connect(s); s.call(U.admin, 'excel.sync');
  for (let i = 0; i < 3; i++) s.receive([{ ItemCode: 'KHQR-STK', Qty: 1 }]);
  // The rows are written but the response is lost.
  s.graph.fail.push({ match: 'tbl_StockTransactions/rows', method: 'post', status: 504, times: 1, applied: true });
  let r = s.call(U.admin, 'excel.sync', { table: 'tbl_StockTransactions' })[0]; assert.equal(r.status, 'QUEUED');
  s.receive([{ ItemCode: 'KHQR-STK', Qty: 1 }]);
  r = s.call(U.admin, 'excel.sync', { table: 'tbl_StockTransactions' })[0]; assert.equal(r.status, 'SUCCESS');
  const ids = s.graph.table('tbl_StockTransactions').rows.map(x => x[0]); assert.equal(ids.length, 5); assert.equal(new Set(ids).size, 5);
  s.graph.fail.push({ match: '/tables/', status: 429, times: 2, headers: { 'Retry-After': '3' } }); s.state.slept = 0;
  assert.equal(s.call(U.admin, 'excel.sync', { table: 'tbl_ItemMaster' })[0].status, 'SUCCESS'); assert.ok(s.state.slept >= 6000);
  s.graph.revoked = true; s.ctx.CacheService.getScriptCache().remove('graph_token');
  r = s.call(U.admin, 'excel.sync', { table: 'tbl_ItemMaster' }); assert.equal(r[0].status, 'QUEUED');
  assert.equal(s.call(U.admin, 'excel.status').state, 'REAUTHORISATION NEEDED');
});

test('Import from live Excel staging table; scheduled handlers reject browser callers', () => {
  const s = setup(); connect(s); s.call(U.admin, 'excel.prepare');
  const t = s.graph.table('stg_LocationMaster'); t.rows[0] = ['WH-2', 'Second store', 'WAREHOUSE', 'PP01', '', 'Yes'];
  const id = s.call(U.ctl, 'import.excel', { type: 'LOCATIONS' }).id; assert.equal(s.call(U.ctl, 'import.get', { id }).batch.ValidRows, 1);
  const n = s.graph.calls; s.call(U.admin, 'setting.save', { values: { EXCEL_SYNC_ENABLED: true } });
  s.ctx.scheduledSync({ triggerUid: 'fake' }); assert.equal(s.graph.calls, n);
  s.ctx.scheduledSync({ triggerUid: 'trg-scheduledSync' }); assert.equal(s.rows('Jobs').filter(j => j.Status === 'SUCCESS').length, 14);
  s.ctx.scheduledDaily({ triggerUid: 'trg-scheduledDaily' }); assert.ok(s.rows('Notifications').some(x => x.Type === 'LOW_STOCK'));
});

test('UAT-13: no overselling, no double posting, and failed commits leave nothing behind', () => {
  const s = setup(); s.receive([{ ItemCode: 'KHQR-STK', Qty: 10 }]);
  const a = s.request([{ ItemCode: 'KHQR-STK', Qty: 8 }]), b = s.request([{ ItemCode: 'KHQR-STK', Qty: 8 }]);
  s.approve(a); fails(() => s.approve(b), /2 available/);
  const line = s.call(U.ctl, 'request.get', { id: a }).lines[0].LineID, p = { RequestID: a, HandoverRef: 'H', lines: [{ LineID: line, Qty: 4 }] };
  const before = JSON.stringify(s.sheets); s.state.failCommit = true;
  assert.equal(s.raw(U.ctl, 'request.issue', p, 'op1').ok, false); assert.equal(JSON.stringify(s.sheets), before);
  const r1 = s.call(U.ctl, 'request.issue', p, 'op1'), r2 = s.call(U.ctl, 'request.issue', p, 'op1'); assert.deepEqual(r1, r2);
  assert.equal(s.bal('KHQR-STK').OnHand, 6, 'double click posts once');
  s.state.locked = true; assert.equal(s.raw(U.ctl, 'request.issue', p, 'op2').code, 'BUSY'); s.state.locked = false; s.ok();
});

test('UAT-14: merchant search respects portfolio and contact privacy', () => {
  const s = setup();
  assert.equal(s.call(U.aud, 'merchant.list', { q: 'coffee' }).total, 1); assert.equal(s.call(U.aud, 'merchant.list', { q: 'demo-000' }).total, 3);
  assert.equal(s.call(U.sup, 'merchant.list').total, 2); assert.equal(s.call(U.mso, 'merchant.list').total, 2); assert.equal(s.call(U.mso2, 'merchant.list').total, 0);
  s.call(U.sup, 'merchant.save', { MerchantID: 'DEMO-0001', DBAName: 'C', Address: 'A', Status: 'ACTIVE', BranchCode: 'PP01', Phone: '012345678' });
  assert.equal(s.call(U.aud, 'merchant.list', { q: 'DEMO-0001' }).rows[0].Phone, '(restricted)'); assert.equal(s.call(U.mso, 'merchant.list', { q: 'DEMO-0001' }).rows[0].Phone, '012345678');
  assert.equal(s.raw(U.mso, 'merchant.get', { id: 'DEMO-0003' }).code, 'DENIED');
  assert.equal(s.raw(U.sup, 'merchant.save', { MerchantID: 'M-9', DBAName: 'x', Address: 'x', Status: 'ACTIVE', BranchCode: 'SR01', _new: true }).code, 'DENIED');
});

test('Transfers track in-transit stock, damage, shortage and write-off', () => {
  const s = setup(); s.receive([{ ItemCode: 'KHQR-STK', Qty: 20 }, { ItemCode: 'TRM-Q2P', Identifiers: ['SN-0001', 'SN-0002', 'SN-0003'] }, { ItemCode: 'PAPER-57', Qty: 9, BatchNo: 'B1' }]);
  const t = s.call(U.ctl, 'transfer.dispatch', { LocationCode: 'WH-CENTRAL', ToLocation: 'BR-SR01', lines: [{ ItemCode: 'KHQR-STK', Qty: 10 }, { ItemCode: 'TRM-Q2P', Identifiers: ['SN-0001', 'SN-0002', 'SN-0003'] }, { ItemCode: 'PAPER-57', Qty: 4, BatchNo: 'B1' }] }).id;
  assert.deepEqual([s.bal('KHQR-STK').OnHand, s.bal('KHQR-STK', 'BR-SR01').InTransit, s.bal('KHQR-STK', 'BR-SR01').OnHand], [10, 10, 0]);
  const L = Object.fromEntries(s.rows('StockDocLines').filter(l => l.DocID === t).map(l => [l.ItemCode, l.LineID]));
  const p = { DocID: t, lines: [{ LineID: L['KHQR-STK'], QtyReceived: 7, QtyDamaged: 1 }, { LineID: L['TRM-Q2P'], ReceivedIds: ['SN-0001'], DamagedIds: ['SN-0002'] }, { LineID: L['PAPER-57'], QtyReceived: 4 }] };
  assert.equal(s.raw(U.ctl, 'transfer.receive', p).code, 'DENIED');
  assert.equal(s.call(U.ctl2, 'transfer.receive', p).status, 'RECEIVED WITH DIFFERENCE');
  const b = s.bal('KHQR-STK', 'BR-SR01'); assert.deepEqual([b.OnHand, b.Quarantine, b.InTransit], [7, 1, 2]); s.ok();
  const w = s.call(U.ctl, 'adjust.create', { LocationCode: 'BR-SR01', SubType: 'TRANSIT WRITE-OFF', ReasonCode: 'Transit loss', Remarks: 'lost', DocReference: t, lines: [{ ItemCode: 'KHQR-STK', Qty: 2 }, { ItemCode: 'TRM-Q2P', Identifiers: ['SN-0003'] }] }).id;
  s.call(U.app, 'adjust.decide', { DocID: w, approve: true });
  assert.equal(s.rows('StockDocs').find(d => d.DocID === t).Status, 'RECEIVED'); s.ok();
});

test('Physical count raises adjustments for approval and flags unexpected assets', () => {
  const s = setup(); s.receive([{ ItemCode: 'KHQR-STK', Qty: 20 }, { ItemCode: 'TRM-Q2P', Identifiers: ['SN-0001', 'SN-0002'] }, { ItemCode: 'PAPER-57', Qty: 9, BatchNo: 'B1' }]);
  const r = s.call(U.ctl, 'count.record', { LocationCode: 'WH-CENTRAL', lines: [{ ItemCode: 'KHQR-STK', Physical: 18 }, { ItemCode: 'TRM-Q2P', Identifiers: 'SN-0001\nSN-7777' }, { ItemCode: 'PAPER-57', BatchNo: 'B1', Physical: 11 }] });
  assert.equal(r.adjustments.length, 2); assert.equal(r.exceptions, 1); assert.equal(s.bal('KHQR-STK').OnHand, 20);
  r.adjustments.forEach(id => s.call(U.app, 'adjust.decide', { DocID: id, approve: true }));
  assert.deepEqual([s.bal('KHQR-STK').OnHand, s.bal('TRM-Q2P').OnHand, s.bal('PAPER-57').OnHand], [18, 1, 11]);
  assert.equal(s.rows('Assets').find(a => a.Identifier === 'SN-0002').Status, 'LOST'); s.ok();
});

test('Every report and the dashboard run for each role that may see them, and export', () => {
  const s = setup(); s.receive([{ ItemCode: 'KHQR-STK', Qty: 20 }]); s.request([{ ItemCode: 'KHQR-STK', Qty: 2 }]);
  Object.values(U).forEach(u => { s.call(u, 'system.boot'); s.call(u, 'dashboard.get'); });
  [U.admin, U.sup, U.aud].forEach(u => s.call(u, 'report.menu').forEach(r => { s.call(u, 'report.run', { id: r.id }); ['xlsx', 'csv'].forEach(f => assert.ok(s.call(u, 'report.export', { id: r.id, format: f }).data)); }));
  assert.equal(s.raw(U.sup, 'report.run', { id: 'audit' }).code, 'DENIED'); assert.equal(s.raw(U.mso, 'report.export', { id: 'stock' }).code, 'DENIED');
  s.ok(); assert.deepEqual(s.state.errors, []);
});
