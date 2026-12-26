/**
 * Inventory core. post_() is the ONLY function that changes a physical balance, and it always writes
 * a ledger row with it. Corrections are new compensating entries; ledger rows are never edited.
 *
 * Buckets: ONHAND (usable), QUARANTINE (damaged / under inspection), TRANSIT (dispatched, not yet received).
 * Available = OnHand - Reserved. Reserved comes from approved request lines and is not a physical movement.
 */
const BUCKET_FIELD_ = { ONHAND: 'OnHand', QUARANTINE: 'Quarantine', TRANSIT: 'InTransit' };

function balance_(item, loc) {
  const id = item + '|' + loc;
  return Db_.get('Balances', id) || Db_.insert('Balances', { BalanceID: id, ItemCode: item, LocationCode: loc });
}
function available_(item, loc) { const b = Db_.get('Balances', item + '|' + loc); return b ? b.OnHand - b.Reserved : 0; }

/** o: {type, item, loc, bucket, delta, ids, batch, refType, refId, reason, remarks} */
function post_(o) {
  check_(Number.isInteger(o.delta) && o.delta !== 0, 'Invalid quantity.');
  const field = BUCKET_FIELD_[o.bucket], b = balance_(o.item, o.loc), before = b[field], after = before + o.delta;
  check_(after >= 0, 'Not enough stock of ' + o.item + ' at ' + o.loc + ': ' + before + ' recorded, ' + (-o.delta) + ' needed.');
  if (o.bucket === 'ONHAND') {
    check_(after >= b.Reserved, 'Not enough available stock of ' + o.item + ' at ' + o.loc + ': ' + (before - b.Reserved) + ' available after reservations, ' + (-o.delta) + ' needed.');
    if (Db_.must('Items', o.item, 'Item').TrackingType === 'BATCH') {
      check_(o.batch, 'A batch number is required for ' + o.item + '.');
      const key = o.item + '|' + o.loc + '|' + o.batch;
      const row = Db_.get('Batches', key) || Db_.insert('Batches', { BatchKey: key, ItemCode: o.item, LocationCode: o.loc, BatchNo: o.batch });
      check_(row.Quantity + o.delta >= 0, 'Batch ' + o.batch + ' of ' + o.item + ' has only ' + row.Quantity + ' at ' + o.loc + '.');
      Db_.update('Batches', row, { Quantity: row.Quantity + o.delta });
    }
  }
  const change = {}; change[field] = after;
  Db_.update('Balances', b, change);
  Db_.insert('Ledger', {
    TransactionID: nextId_('TXN', false), Timestamp: nowIso_(), Date: today_(), Type: o.type, ItemCode: o.item, LocationCode: o.loc, Bucket: o.bucket,
    QtyIn: Math.max(o.delta, 0), QtyOut: Math.max(-o.delta, 0), BalanceAfter: after, Identifiers: (o.ids || []).join(', '), BatchNo: o.batch || '',
    RefType: o.refType, ReferenceID: o.refId, ReasonCode: o.reason || '', User: currentUser_(), Remarks: o.remarks || ''
  });
  return { before: before, after: after };
}

// ---------- serialised assets ----------
function isAsset_(item) { return item.TrackingType === 'SERIAL' || item.TrackingType === 'SIM'; }

/** Accepts text (one per line: "id, extra1, extra2, extra3") or an array of ids/objects. */
function parseEntries_(item, input) {
  const raw = Array.isArray(input) ? input : String(input || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean).map(s => s.split(/[,\t;]/).map(x => x.trim()));
  const sim = item.TrackingType === 'SIM', seen = {};
  return raw.map(r => {
    const e = Array.isArray(r) ? (sim ? { id: r[0], mobile: r[1], operator: r[2] } : { id: r[0], imei: r[1], model: r[2], warranty: r[3] }) : typeof r === 'object' ? Object.assign({}, r) : { id: r };
    e.id = trim_(e.id).toUpperCase();
    if (sim) check_(/^\d{18,22}F?$/.test(e.id), 'SIM/ICCID "' + e.id + '" must be 18 to 22 digits.');
    else check_(/^[A-Z0-9][A-Z0-9./-]{3,39}$/.test(e.id), 'Serial number "' + e.id + '" is not valid (4-40 letters, numbers, dash, dot or slash).');
    e.imei = trim_(e.imei);
    check_(!e.imei || /^\d{14,16}$/.test(e.imei), 'IMEI "' + e.imei + '" must be 14 to 16 digits.');
    check_(!seen[e.id], (sim ? 'SIM ' : 'Serial number ') + e.id + ' is listed more than once.');
    seen[e.id] = true;
    return e;
  });
}
function parseLinesOf_(l) { return l.Details ? JSON.parse(l.Details) : []; }
function idsOf_(l) { return parseLinesOf_(l).map(e => e.id); }

function assetKey_(id) { return 'AST-' + id; }   // the identifier is the key, so one can never exist twice

function checkNewAssets_(entries, allowInactive) {
  const imeis = {};
  if (entries.some(e => e.imei)) Db_.all('Assets').forEach(a => { if (a.IMEI) imeis[a.IMEI] = a.Identifier; });
  entries.forEach(e => {
    const old = Db_.get('Assets', assetKey_(e.id));
    check_(!old || (allowInactive && ['LOST', 'RETIRED'].indexOf(old.Status) >= 0), 'Duplicate: ' + e.id + ' is already registered (' + (old && old.Status) + (old && old.LocationCode ? ' at ' + old.LocationCode : '') + ').');
    check_(!e.imei || !imeis[e.imei] || imeis[e.imei] === e.id, 'Duplicate: IMEI ' + e.imei + ' already belongs to ' + imeis[e.imei] + '.');
    if (e.imei) imeis[e.imei] = e.id;
  });
}

function registerAssets_(item, loc, entries, ref) {
  checkNewAssets_(entries, true);
  entries.forEach(e => {
    const f = { AssetID: assetKey_(e.id), AssetType: item.TrackingType, ItemCode: item.ItemCode, Identifier: e.id, IMEI: e.imei, MobileNo: trim_(e.mobile), Operator: trim_(e.operator), Model: trim_(e.model) || (item.TrackingType === 'SERIAL' ? item.ItemName : ''), Condition: 'GOOD', Warranty: trim_(e.warranty), Status: 'IN_STOCK', LocationCode: loc, Custodian: '', MerchantID: '', LinkedAssetID: '', LastReference: ref };
    const old = Db_.get('Assets', f.AssetID);
    if (old) {
      check_(old.ItemCode === item.ItemCode, e.id + ' is registered under item ' + old.ItemCode + '.');
      Db_.update('Assets', old, { Condition: 'GOOD', Status: 'IN_STOCK', LocationCode: loc, Custodian: '', MerchantID: '', LinkedAssetID: '', LastReference: ref });
    } else Db_.insert('Assets', f);
  });
}

/** Checks that each identifier is the right item, status and place, and returns the asset rows. */
function takeAssets_(itemCode, ids, statuses, loc) {
  return ids.map(id => {
    const a = Db_.get('Assets', assetKey_(id));
    check_(a, id + ' is not a registered asset.');
    check_(a.ItemCode === itemCode, id + ' belongs to item ' + a.ItemCode + ', not ' + itemCode + '.');
    check_(statuses.indexOf(a.Status) >= 0, id + ' cannot be used: its status is ' + a.Status + '.');
    check_(!loc || a.LocationCode === loc, id + ' is recorded at ' + a.LocationCode + ', not ' + loc + '.');
    return a;
  });
}
function setAssets_(assets, changes) { assets.forEach(a => Db_.update('Assets', a, changes)); }

// ---------- documents ----------
function cleanLines_(lines, o) {
  o = o || {};
  check_(Array.isArray(lines) && lines.length, 'Add at least one item.');
  check_(lines.length <= 100, 'Use at most 100 lines per document.');
  const seen = {};
  return lines.map((l, i) => {
    const item = Db_.must('Items', trim_(l.ItemCode), 'Item'), label = 'Line ' + (i + 1) + ' (' + item.ItemCode + ')';
    check_(item.Active || o.allowInactive, label + ': the item is inactive.');
    const batch = item.TrackingType === 'BATCH' ? trim_(l.BatchNo).toUpperCase() : '';
    check_(item.TrackingType !== 'BATCH' || batch, label + ': a batch number is required.');
    check_(batch.indexOf('|') < 0, label + ': batch numbers cannot contain |.');
    const key = [item.ItemCode, batch, o.byCondition ? trim_(l.Condition) : ''].join('|');
    check_(!seen[key], label + ': the item is listed twice. Combine the lines.');
    seen[key] = true;
    const entries = isAsset_(item) ? parseEntries_(item, l.Identifiers) : [];
    if (isAsset_(item)) {
      check_(entries.length, label + ': enter each ' + (item.TrackingType === 'SIM' ? 'SIM/ICCID' : 'serial number') + '.');
      check_(l.Qty === undefined || l.Qty === '' || Number(l.Qty) === entries.length, label + ': quantity is ' + l.Qty + ' but ' + entries.length + ' identifier(s) were entered.');
    }
    return { item: item, ItemCode: item.ItemCode, Qty: isAsset_(item) ? entries.length : qty_(l.Qty, label + ': quantity'), BatchNo: batch, entries: entries, ids: entries.map(e => e.id), Condition: trim_(l.Condition).toUpperCase(), Decision: trim_(l.Decision).toUpperCase(), Remarks: trim_(l.Remarks) };
  });
}

function createDoc_(type, prefix, head, lines) {
  const doc = Db_.insert('StockDocs', Object.assign({ DocID: nextId_(prefix), DocType: type, DocDate: today_() }, head));
  lines.forEach(l => Db_.insert('StockDocLines', { LineID: Utilities.getUuid(), DocID: doc.DocID, ItemCode: l.ItemCode, Qty: l.Qty, BatchNo: l.BatchNo, Details: l.entries && l.entries.length ? JSON.stringify(l.entries) : '', Condition: l.Condition, Decision: l.Decision, BeforeQty: l.BeforeQty, AfterQty: l.AfterQty, Remarks: l.Remarks }));
  return doc;
}
function docLines_(id) { return Db_.all('StockDocLines').filter(l => l.DocID === id); }
function needDoc_(id, type, statuses) {
  const d = Db_.must('StockDocs', id, 'Document');
  check_(d.DocType === type, id + ' is not the expected document type.');
  check_(statuses.indexOf(d.Status) >= 0, id + ' is already ' + d.Status.toLowerCase() + '.');
  return d;
}
function canDoc_(ctx, d) {
  if (plainEmail_(d.CreatedBy) === ctx.email) return true;
  if (d.RequestID) { const r = Db_.get('Requests', d.RequestID); if (r && plainEmail_(r.Requester) === ctx.email) return true; }
  return !!ctx.perms['report.view'] && (canLocation_(ctx, d.LocationCode) || (!!d.ToLocation && canLocation_(ctx, d.ToLocation)));
}
function closeDoc_(doc, status, comment, step) {
  Db_.update('StockDocs', doc, { Status: status, ApprovedBy: currentUser_(), ApprovedAt: nowIso_(), ApprovalComment: comment || '' });
  approval_('DOC', doc.DocID, step, status, comment);
}
function exception_(refType, refId, item, loc, type, qty, text) {
  const x = Db_.insert('Exceptions', { ExceptionID: nextId_('EXC'), RefType: refType, RefID: refId, ItemCode: item, LocationCode: loc, Type: type, Qty: qty, Description: text, Status: 'OPEN' });
  notify_(usersWith_('exception.resolve'), 'EXCEPTION', type + ' on ' + refId + ': ' + text, 'EXCEPTION', x.ExceptionID);
  return x;
}

// ---------- receipts ----------
function createReceipt_(p, ctx) {
  need_(p, { LocationCode: 'Receiving location', Source: 'Supplier / source', DocReference: 'Document reference', DocDate: 'Receipt date' });
  const date = date_(p.DocDate, 'Receipt date', true);
  check_(date <= today_(), 'Receipt date cannot be in the future.');
  needLocation_(ctx, p.LocationCode);
  const ref = trim_(p.DocReference), src = trim_(p.Source);
  const dup = Db_.all('StockDocs').find(d => d.DocType === 'RECEIPT' && ['REJECTED', 'REVERSED'].indexOf(d.Status) < 0 && d.DocReference.toLowerCase() === ref.toLowerCase() && d.Source.toLowerCase() === src.toLowerCase());
  check_(!dup, 'Duplicate receipt: reference ' + ref + ' from ' + src + ' is already recorded as ' + (dup && dup.DocID) + '.');
  const lines = cleanLines_(p.lines), all = {};
  lines.forEach(l => {
    checkNewAssets_(l.entries);
    l.ids.forEach(id => { check_(!all[id], id + ' is listed more than once.'); all[id] = true; });
  });
  const doc = createDoc_('RECEIPT', 'RCV', { DocDate: date, Status: 'PENDING', LocationCode: p.LocationCode, Source: src, DocReference: ref, Remarks: trim_(p.Remarks) }, lines);
  audit_('receipt.create', 'StockDocs', doc.DocID, null, doc);
  if (setting_('RECEIPT_MAKER_CHECKER')) notify_(usersWith_('receipt.verify'), 'STOCK', 'Receipt ' + doc.DocID + ' is waiting for verification', 'DOC', doc.DocID);
  else postReceipt_(doc, 'Posted without second check (setting)');
  return { id: doc.DocID, status: doc.Status };
}

function postReceipt_(doc, comment) {
  docLines_(doc.DocID).forEach(l => {
    const item = Db_.must('Items', l.ItemCode, 'Item'), entries = parseLinesOf_(l);
    if (isAsset_(item)) { checkNewAssets_(entries); registerAssets_(item, doc.LocationCode, entries, doc.DocID); }
    const r = post_({ type: 'RECEIPT', item: l.ItemCode, loc: doc.LocationCode, bucket: 'ONHAND', delta: l.Qty, ids: entries.map(e => e.id), batch: l.BatchNo, refType: 'RECEIPT', refId: doc.DocID, remarks: doc.Source });
    Db_.update('StockDocLines', l, { BeforeQty: r.before, AfterQty: r.after });
  });
  closeDoc_(doc, 'POSTED', comment, 'VERIFY');
  audit_('receipt.post', 'StockDocs', doc.DocID, null, { status: 'POSTED' });
}

// ---------- transfers ----------
function dispatchTransfer_(p, ctx) {
  need_(p, { LocationCode: 'From location', ToLocation: 'To location' });
  check_(p.LocationCode !== p.ToLocation, 'Choose two different locations.');
  needLocation_(ctx, p.LocationCode);
  check_(Db_.must('Locations', p.ToLocation, 'Location').Active, 'The destination is inactive.');
  const lines = cleanLines_(p.lines);
  const doc = createDoc_('TRANSFER', 'TRF', { Status: 'IN TRANSIT', LocationCode: p.LocationCode, ToLocation: p.ToLocation, DocReference: trim_(p.DocReference), Remarks: trim_(p.Remarks) }, lines);
  lines.forEach(l => {
    if (l.ids.length) setAssets_(takeAssets_(l.ItemCode, l.ids, ['IN_STOCK'], p.LocationCode), { Status: 'IN_TRANSIT', LocationCode: p.ToLocation, LastReference: doc.DocID });
    const base = { item: l.ItemCode, ids: l.ids, batch: l.BatchNo, refType: 'TRANSFER', refId: doc.DocID };
    post_(Object.assign({ type: 'TRANSFER OUT', loc: p.LocationCode, bucket: 'ONHAND', delta: -l.Qty }, base));
    post_(Object.assign({ type: 'TRANSFER OUT', loc: p.ToLocation, bucket: 'TRANSIT', delta: l.Qty }, base));
  });
  audit_('transfer.dispatch', 'StockDocs', doc.DocID, null, doc);
  notify_(usersWith_('stock.transfer'), 'STOCK', 'Transfer ' + doc.DocID + ' is on its way to ' + p.ToLocation, 'DOC', doc.DocID);
  return { id: doc.DocID, status: doc.Status };
}

/** p.lines: [{LineID, QtyReceived, QtyDamaged, ReceivedIds, DamagedIds}] */
function receiveTransfer_(p, ctx) {
  const doc = needDoc_(p.DocID, 'TRANSFER', ['IN TRANSIT', 'RECEIVED WITH DIFFERENCE']);
  needLocation_(ctx, doc.ToLocation);
  separate_(ctx, doc.CreatedBy, 'The person who dispatched a transfer cannot also receive it.');
  let short = 0, any = false;
  docLines_(doc.DocID).forEach(l => {
    const input = (p.lines || []).find(x => x.LineID === l.LineID) || {}, item = Db_.must('Items', l.ItemCode, 'Item');
    const left = l.Qty - l.QtyReceived - l.QtyDamaged - l.QtyWrittenOff;
    const good = isAsset_(item) ? parseEntries_(item, input.ReceivedIds).map(e => e.id) : [], bad = isAsset_(item) ? parseEntries_(item, input.DamagedIds).map(e => e.id) : [];
    check_(!good.some(x => bad.indexOf(x) >= 0), 'An identifier cannot be both good and damaged.');
    const nGood = isAsset_(item) ? good.length : qty_(input.QtyReceived || 0, 'Received quantity', true), nBad = isAsset_(item) ? bad.length : qty_(input.QtyDamaged || 0, 'Damaged quantity', true);
    check_(nGood + nBad <= left, l.ItemCode + ': only ' + left + ' still in transit.');
    const sent = idsOf_(l);
    good.concat(bad).forEach(id => check_(sent.indexOf(id) >= 0, id + ' is not on this transfer.'));
    [[nGood, good, 'ONHAND', 'IN_STOCK'], [nBad, bad, 'QUARANTINE', 'QUARANTINE']].forEach(x => {
      if (!x[0]) return;
      any = true;
      const base = { type: 'TRANSFER IN', item: l.ItemCode, loc: doc.ToLocation, ids: x[1], batch: l.BatchNo, refType: 'TRANSFER', refId: doc.DocID };
      post_(Object.assign({}, base, { bucket: 'TRANSIT', delta: -x[0] }));
      post_(Object.assign({}, base, { bucket: x[2], delta: x[0] }));
      if (x[1].length) setAssets_(takeAssets_(l.ItemCode, x[1], ['IN_TRANSIT'], doc.ToLocation), x[3] === 'QUARANTINE' ? { Status: x[3], Condition: 'DAMAGED' } : { Status: x[3] });
    });
    if (nBad) exception_('DOC', doc.DocID, l.ItemCode, doc.ToLocation, 'DAMAGED', nBad, nBad + ' damaged in transfer');
    Db_.update('StockDocLines', l, { QtyReceived: l.QtyReceived + nGood, QtyDamaged: l.QtyDamaged + nBad });
    const rest = left - nGood - nBad;
    if (rest) { short += rest; if (doc.Status === 'IN TRANSIT') exception_('DOC', doc.DocID, l.ItemCode, doc.ToLocation, 'SHORTAGE', rest, rest + ' not received; still held as in transit'); }
  });
  check_(any || short, 'Nothing to receive.');
  closeDoc_(doc, short ? 'RECEIVED WITH DIFFERENCE' : 'RECEIVED', trim_(p.Comment), 'RECEIVE');
  audit_('transfer.receive', 'StockDocs', doc.DocID, null, { status: doc.Status, short: short });
  return { id: doc.DocID, status: doc.Status };
}

// ---------- returns ----------
function createReturn_(p, ctx) {
  need_(p, { LocationCode: 'Return to location' });
  const loc = Db_.must('Locations', p.LocationCode, 'Location');
  check_(loc.Active, 'The location is inactive.');
  const lines = cleanLines_(p.lines, { allowInactive: true, byCondition: true });
  const req = p.RequestID ? Db_.must('Requests', p.RequestID, 'Request') : null;
  if (req && !ctx.perms['return.inspect'] && plainEmail_(req.Requester) !== ctx.email) throw appError_('DENIED', 'You can only return stock from your own requests.');
  if (p.MerchantID) needMerchant_(ctx, p.MerchantID);
  lines.forEach(l => {
    check_(['GOOD', 'DAMAGED', 'FAULTY'].indexOf(l.Condition) >= 0, l.ItemCode + ': choose a condition.');
    if (l.ids.length) takeAssets_(l.ItemCode, l.ids, ['ISSUED', 'DEPLOYED']).forEach(a => {
      const mine = a.Custodian === ctx.email || (a.MerchantID && canMerchant_(ctx, Db_.get('Merchants', a.MerchantID)));
      if (!mine && !ctx.perms['return.inspect']) throw appError_('DENIED', a.Identifier + ' is not in your custody.');
    });
    else check_(req || trim_(p.Remarks), 'Link the return to a request, or explain where the items came from in the remarks.');
  });
  const doc = createDoc_('RETURN', 'RTN', { Status: 'PENDING', LocationCode: p.LocationCode, RequestID: req ? req.RequestID : '', MerchantID: trim_(p.MerchantID), DocReference: trim_(p.DocReference), Remarks: trim_(p.Remarks) }, lines);
  checkReturnQty_(doc);
  audit_('return.create', 'StockDocs', doc.DocID, null, doc);
  notify_(usersWith_('return.inspect'), 'STOCK', 'Return ' + doc.DocID + ' is waiting for inspection', 'DOC', doc.DocID);
  return { id: doc.DocID, status: doc.Status };
}

function checkReturnQty_(doc) {
  if (!doc.RequestID) return;
  const lines = docLines_(doc.DocID).filter(l => !l.Details), byItem = group_(lines, 'ItemCode');
  Object.keys(byItem).forEach(code => {
    const r = Db_.all('RequestLines').find(x => x.RequestID === doc.RequestID && x.ItemCode === code), want = sum_(byItem[code], 'Qty');
    check_(r, code + ' is not on request ' + doc.RequestID + '.');
    const left = r.QtyIssued - r.QtyDeployed - r.QtyReturned - pendingDeploy_(r.LineID);
    check_(want <= left, code + ': only ' + left + ' issued and not yet deployed or returned.');
  });
}

/** p.lines: [{LineID, Decision: AVAILABLE | QUARANTINE, Condition}] */
function inspectReturn_(p, ctx) {
  const doc = needDoc_(p.DocID, 'RETURN', ['PENDING']);
  needLocation_(ctx, doc.LocationCode);
  if (!p.accept) {
    need_(p, { Comment: 'Reason' });
    closeDoc_(doc, 'REJECTED', p.Comment, 'INSPECT');
    audit_('return.reject', 'StockDocs', doc.DocID, null, { reason: p.Comment });
    notify_(doc.CreatedBy, 'STOCK', 'Return ' + doc.DocID + ' was rejected', 'DOC', doc.DocID);
    return { id: doc.DocID, status: doc.Status };
  }
  checkReturnQty_(doc);
  docLines_(doc.DocID).forEach(l => {
    const input = (p.lines || []).find(x => x.LineID === l.LineID) || {}, ids = idsOf_(l);
    const decision = trim_(input.Decision).toUpperCase(), cond = trim_(input.Condition || l.Condition).toUpperCase();
    check_(['AVAILABLE', 'QUARANTINE'].indexOf(decision) >= 0, l.ItemCode + ': choose return to available or quarantine.');
    check_(decision !== 'AVAILABLE' || cond === 'GOOD', l.ItemCode + ': damaged or faulty stock must go to quarantine.');
    if (ids.length) takeAssets_(l.ItemCode, ids, ['ISSUED', 'DEPLOYED']).forEach(a => {
      const merchantId = a.MerchantID;
      if (a.Status === 'ISSUED') {
        const r = Db_.all('RequestLines').find(x => x.RequestID === a.LastReference && x.ItemCode === l.ItemCode);
        if (r) Db_.update('RequestLines', r, { QtyReturned: r.QtyReturned + 1 });
      }
      Db_.update('Assets', a, { Status: decision === 'AVAILABLE' ? 'IN_STOCK' : 'QUARANTINE', Condition: cond, LocationCode: doc.LocationCode, Custodian: '', MerchantID: '', LinkedAssetID: '', LastReference: doc.DocID });
      const m = merchantId && a.AssetType === 'SERIAL' && Db_.get('Merchants', merchantId);
      if (m && !Db_.all('Assets').some(x => x.AssetType === 'SERIAL' && x.MerchantID === merchantId && x.Status === 'DEPLOYED')) Db_.update('Merchants', m, { SmartPOSStatus: 'RETURNED' });
    });
    else if (doc.RequestID) {
      const r = Db_.all('RequestLines').find(x => x.RequestID === doc.RequestID && x.ItemCode === l.ItemCode);
      Db_.update('RequestLines', r, { QtyReturned: r.QtyReturned + l.Qty });
    }
    const res = post_({ type: 'RETURN', item: l.ItemCode, loc: doc.LocationCode, bucket: decision === 'AVAILABLE' ? 'ONHAND' : 'QUARANTINE', delta: l.Qty, ids: ids, batch: l.BatchNo, refType: 'RETURN', refId: doc.DocID, remarks: cond });
    Db_.update('StockDocLines', l, { Decision: decision, Condition: cond, BeforeQty: res.before, AfterQty: res.after });
  });
  closeDoc_(doc, 'POSTED', trim_(p.Comment), 'INSPECT');
  audit_('return.post', 'StockDocs', doc.DocID, null, { status: 'POSTED' });
  return { id: doc.DocID, status: doc.Status };
}

// ---------- adjustments ----------
const ADJUST_RULES_ = {
  // out: bucket reduced, in: bucket increased, from: asset statuses required, to: resulting asset status
  'INCREASE': { in: 'ONHAND' }, 'DECREASE': { out: 'ONHAND', from: ['IN_STOCK'], to: 'LOST' },
  'QUARANTINE': { out: 'ONHAND', in: 'QUARANTINE', from: ['IN_STOCK'], to: 'QUARANTINE' }, 'RELEASE': { out: 'QUARANTINE', in: 'ONHAND', from: ['QUARANTINE'], to: 'IN_STOCK' },
  'DISPOSE': { out: 'QUARANTINE', from: ['QUARANTINE'], to: 'RETIRED' }, 'TRANSIT WRITE-OFF': { out: 'TRANSIT', from: ['IN_TRANSIT'], to: 'LOST' }
};

function createAdjustment_(p, ctx, lines) {
  need_(p, { LocationCode: 'Location', SubType: 'Adjustment type', ReasonCode: 'Reason', Remarks: 'Comments' });
  needLocation_(ctx, p.LocationCode);
  const type = enum_(p.SubType, 'AdjustType', 'Adjustment type'), rule = ADJUST_RULES_[type];
  needLookup_('REASON', p.ReasonCode, 'Reason');
  lines = lines || cleanLines_(p.lines, { allowInactive: true });
  if (type === 'TRANSIT WRITE-OFF') {
    const t = Db_.must('StockDocs', trim_(p.DocReference), 'Transfer');
    check_(t.DocType === 'TRANSFER' && t.ToLocation === p.LocationCode, 'Enter the transfer number as the reference, and its destination as the location.');
  }
  lines.forEach(l => {
    const b = Db_.get('Balances', l.ItemCode + '|' + p.LocationCode) || { OnHand: 0, Reserved: 0, Quarantine: 0, InTransit: 0 };
    if (l.ids.length) { if (type === 'INCREASE') checkNewAssets_(l.entries, true); else takeAssets_(l.ItemCode, l.ids, rule.from, p.LocationCode); }
    if (rule.out) check_(l.Qty <= b[BUCKET_FIELD_[rule.out]] - (rule.out === 'ONHAND' ? b.Reserved : 0), l.ItemCode + ': the quantity is more than the stock available for this adjustment.');
    l.BeforeQty = b[BUCKET_FIELD_[rule.out || rule.in]];
    l.AfterQty = l.BeforeQty + (rule.out ? -l.Qty : l.Qty);
  });
  const doc = createDoc_('ADJUST', 'ADJ', { Status: 'PENDING', LocationCode: p.LocationCode, SubType: type, ReasonCode: p.ReasonCode, DocReference: trim_(p.DocReference), Remarks: trim_(p.Remarks) }, lines);
  audit_('adjust.create', 'StockDocs', doc.DocID, null, doc);
  const unusual = sum_(lines, 'Qty') >= setting_('UNUSUAL_ADJUST_QTY');
  notify_(usersWith_('adjust.approve'), 'ADJUSTMENT', (unusual ? 'Unusual stock adjustment ' : 'Stock adjustment ') + doc.DocID + ' is waiting for approval', 'DOC', doc.DocID);
  return { id: doc.DocID, status: doc.Status };
}

function decideAdjustment_(p, ctx) {
  const doc = needDoc_(p.DocID, 'ADJUST', ['PENDING']);
  needLocation_(ctx, doc.LocationCode);
  separate_(ctx, doc.CreatedBy, 'You cannot approve an adjustment that you requested.');
  if (!p.approve) {
    need_(p, { Comment: 'Reason' });
    closeDoc_(doc, 'REJECTED', p.Comment, 'APPROVE');
  } else {
    check_(!setting_('REQUIRE_ADJUST_EVIDENCE') || Db_.all('Attachments').some(a => a.RefType === 'DOC' && a.RefID === doc.DocID), 'Attach evidence before approving this adjustment.');
    const rule = ADJUST_RULES_[doc.SubType];
    docLines_(doc.DocID).forEach(l => {
      const item = Db_.must('Items', l.ItemCode, 'Item'), entries = parseLinesOf_(l), ids = entries.map(e => e.id);
      if (isAsset_(item)) {
        if (doc.SubType === 'INCREASE') registerAssets_(item, doc.LocationCode, entries, doc.DocID);
        else setAssets_(takeAssets_(l.ItemCode, ids, rule.from, doc.LocationCode), Object.assign({ Status: rule.to, LastReference: doc.DocID }, rule.to === 'IN_STOCK' ? { Condition: 'GOOD' } : rule.to === 'QUARANTINE' ? { Condition: 'DAMAGED' } : { LocationCode: '' }));
      }
      const base = { type: 'ADJUSTMENT', item: l.ItemCode, loc: doc.LocationCode, ids: ids, batch: l.BatchNo, refType: 'ADJUST', refId: doc.DocID, reason: doc.ReasonCode, remarks: doc.SubType };
      const a = rule.out && post_(Object.assign({}, base, { bucket: rule.out, delta: -l.Qty })), b = rule.in && post_(Object.assign({}, base, { bucket: rule.in, delta: l.Qty })), r = a || b;
      Db_.update('StockDocLines', l, { BeforeQty: r.before, AfterQty: r.after });
      if (doc.SubType === 'TRANSIT WRITE-OFF') {
        const t = docLines_(doc.DocReference).find(x => x.ItemCode === l.ItemCode && x.BatchNo === l.BatchNo);
        check_(t && l.Qty <= t.Qty - t.QtyReceived - t.QtyDamaged - t.QtyWrittenOff, l.ItemCode + ': more than the quantity still in transit on ' + doc.DocReference + '.');
        Db_.update('StockDocLines', t, { QtyWrittenOff: t.QtyWrittenOff + l.Qty });
      }
    });
    if (doc.SubType === 'TRANSIT WRITE-OFF') {
      const t = Db_.get('StockDocs', doc.DocReference);
      if (!docLines_(t.DocID).some(x => x.Qty - x.QtyReceived - x.QtyDamaged - x.QtyWrittenOff)) Db_.update('StockDocs', t, { Status: 'RECEIVED' });
    }
    if (doc.ReasonCode === 'Receipt reversal') { const r = Db_.get('StockDocs', doc.DocReference); if (r && r.DocType === 'RECEIPT') Db_.update('StockDocs', r, { Status: 'REVERSED' }); }
    closeDoc_(doc, 'POSTED', trim_(p.Comment), 'APPROVE');
  }
  audit_('adjust.' + (p.approve ? 'approve' : 'reject'), 'StockDocs', doc.DocID, null, { status: doc.Status, comment: p.Comment });
  notify_(doc.CreatedBy, 'ADJUSTMENT', 'Adjustment ' + doc.DocID + ' was ' + (p.approve ? 'approved and posted' : 'rejected'), 'DOC', doc.DocID);
  return { id: doc.DocID, status: doc.Status };
}

/** A posted receipt is never deleted: this requests a compensating decrease that needs approval. */
function reverseReceipt_(p, ctx) {
  need_(p, { Remarks: 'Reason' });
  const doc = needDoc_(p.DocID, 'RECEIPT', ['POSTED']);
  check_(!Db_.all('StockDocs').some(d => d.DocType === 'ADJUST' && d.DocReference === doc.DocID && d.Status === 'PENDING'), 'A reversal is already waiting for approval.');
  const lines = docLines_(doc.DocID).map(l => ({ ItemCode: l.ItemCode, Qty: l.Qty, BatchNo: l.BatchNo, entries: parseLinesOf_(l), ids: idsOf_(l), Remarks: '' }));
  return createAdjustment_({ LocationCode: doc.LocationCode, SubType: 'DECREASE', ReasonCode: 'Receipt reversal', Remarks: p.Remarks, DocReference: doc.DocID }, ctx, lines);
}

// ---------- physical count ----------
/** p.lines: [{ItemCode, BatchNo, Physical, Identifiers}] - usable stock only. Differences become adjustments for approval. */
function recordCount_(p, ctx) {
  need_(p, { LocationCode: 'Location' });
  needLocation_(ctx, p.LocationCode);
  check_(Array.isArray(p.lines) && p.lines.length, 'Add at least one item.');
  const up = [], down = [], rows = [], odd = [], seen = {};
  p.lines.forEach(l => {
    const item = Db_.must('Items', l.ItemCode, 'Item'), batch = item.TrackingType === 'BATCH' ? trim_(l.BatchNo).toUpperCase() : '';
    check_(item.TrackingType !== 'BATCH' || batch, item.ItemCode + ': a batch number is required.');
    check_(!seen[item.ItemCode + '|' + batch], item.ItemCode + ' is listed twice.');
    seen[item.ItemCode + '|' + batch] = true;
    const bal = Db_.get('Balances', item.ItemCode + '|' + p.LocationCode), row = batch ? Db_.get('Batches', item.ItemCode + '|' + p.LocationCode + '|' + batch) : null;
    const system = batch ? (row ? row.Quantity : 0) : bal ? bal.OnHand : 0;
    let physical;
    const add = (list, entries, qty) => { if (qty) list.push({ ItemCode: item.ItemCode, Qty: qty, BatchNo: batch, entries: entries, ids: entries.map(e => e.id), Remarks: '' }); };
    if (isAsset_(item)) {
      const found = parseEntries_(item, l.Identifiers), ids = {};
      found.forEach(e => { ids[e.id] = true; });
      physical = found.length;
      const missing = Db_.all('Assets').filter(a => a.ItemCode === item.ItemCode && a.LocationCode === p.LocationCode && a.Status === 'IN_STOCK' && !ids[a.Identifier]);
      const extra = [];
      found.forEach(e => {
        const a = Db_.get('Assets', assetKey_(e.id));
        if (a && a.Status === 'IN_STOCK' && a.LocationCode === p.LocationCode && a.ItemCode === item.ItemCode) return;
        if (a && ['LOST', 'RETIRED'].indexOf(a.Status) >= 0 && a.ItemCode === item.ItemCode) extra.push(e);
        else odd.push({ item: item.ItemCode, id: e.id, text: a ? e.id + ' was counted here but is recorded as ' + a.Status + (a.LocationCode ? ' at ' + a.LocationCode : '') : e.id + ' was counted here but is not registered' });
      });
      add(down, missing.map(a => ({ id: a.Identifier })), missing.length);
      add(up, extra, extra.length);
    } else {
      physical = qty_(l.Physical, item.ItemCode + ': counted quantity', true);
      add(physical > system ? up : down, [], Math.abs(physical - system));
    }
    rows.push({ ItemCode: item.ItemCode, Qty: physical, BatchNo: batch, BeforeQty: system, AfterQty: physical, Remarks: physical === system ? 'Match' : 'Variance ' + (physical - system) });
  });
  const doc = createDoc_('COUNT', 'CNT', { Status: 'POSTED', LocationCode: p.LocationCode, Remarks: trim_(p.Remarks) }, rows);
  odd.forEach(o => exception_('DOC', doc.DocID, o.item, p.LocationCode, 'UNEXPECTED ASSET', 1, o.text));
  const out = [];
  [['INCREASE', up], ['DECREASE', down]].forEach(x => {
    if (x[1].length) out.push(createAdjustment_({ LocationCode: p.LocationCode, SubType: x[0], ReasonCode: 'Count variance', Remarks: 'From physical count ' + doc.DocID, DocReference: doc.DocID }, ctx, x[1]).id);
  });
  audit_('stock.count', 'StockDocs', doc.DocID, null, { lines: rows.length, adjustments: out, exceptions: odd.length });
  return { id: doc.DocID, adjustments: out, exceptions: odd.length };
}

// ---------- queries ----------
function stockRows_(ctx, f) {
  f = f || {};
  Db_.load(['Balances', 'Items', 'Locations']);
  return Db_.all('Balances').filter(b => canLocation_(ctx, b.LocationCode)).map(b => {
    const i = Db_.get('Items', b.ItemCode) || {}, l = Db_.get('Locations', b.LocationCode) || {};
    return { ItemCode: b.ItemCode, ItemName: i.ItemName, Category: i.Category, UOM: i.UOM, LocationCode: b.LocationCode, LocationName: l.LocationName, BranchCode: l.BranchCode, OnHand: b.OnHand, Reserved: b.Reserved, Available: b.OnHand - b.Reserved, InTransit: b.InTransit, Quarantine: b.Quarantine };
  }).filter(r => (!f.location || r.LocationCode === f.location) && (!f.category || r.Category === f.category) && (!f.item || r.ItemCode === f.item) && (!f.branch || r.BranchCode === f.branch) &&
    (!f.status || (f.status === 'AVAILABLE' ? r.Available > 0 : f.status === 'ZERO' ? r.Available <= 0 : f.status === 'QUARANTINE' ? r.Quarantine > 0 : f.status === 'IN_TRANSIT' ? r.InTransit > 0 : true)));
}

function lowStock_(rows) {
  const by = group_(rows || Db_.all('Balances').map(b => ({ ItemCode: b.ItemCode, Available: b.OnHand - b.Reserved })), 'ItemCode');
  return Db_.all('Items').filter(i => i.Active && i.MinLevel > 0).map(i => ({ ItemCode: i.ItemCode, ItemName: i.ItemName, Category: i.Category, MinLevel: i.MinLevel, Available: sum_(by[i.ItemCode] || [], 'Available') })).filter(i => i.Available <= i.MinLevel);
}

function warnLow_(itemCode) {
  const l = lowStock_().find(x => x.ItemCode === itemCode);
  if (l) notify_(usersWith_('receipt.create'), 'LOW_STOCK', l.ItemName + ' is low: ' + l.Available + ' available, minimum ' + l.MinLevel, 'REPORT', 'stock');
}

/** Compares balances with the ledger, reservations with open requests, and assets with balances. */
function reconcile_(ctx) {
  Db_.load(['Balances', 'Ledger', 'RequestLines', 'Assets', 'Items', 'Batches', 'Locations']);
  const map = {}, row = (i, l) => (map[i + '|' + l] = map[i + '|' + l] || { ItemCode: i, LocationCode: l, OnHand: 0, LedgerOnHand: 0, Reserved: 0, RequestReserved: 0, Quarantine: 0, LedgerQuarantine: 0, InTransit: 0, LedgerInTransit: 0, Assets: '', Batches: '' });
  Db_.all('Balances').forEach(b => Object.assign(row(b.ItemCode, b.LocationCode), pick_(b, ['OnHand', 'Reserved', 'Quarantine', 'InTransit'])));
  Db_.all('Ledger').forEach(l => { row(l.ItemCode, l.LocationCode)['Ledger' + BUCKET_FIELD_[l.Bucket]] += l.QtyIn - l.QtyOut; });
  Db_.all('RequestLines').forEach(l => { if (l.LocationCode) row(l.ItemCode, l.LocationCode).RequestReserved += l.QtyReserved; });
  const assets = {}, batches = {};
  Db_.all('Assets').forEach(a => { if (a.Status === 'IN_STOCK') assets[a.ItemCode + '|' + a.LocationCode] = (assets[a.ItemCode + '|' + a.LocationCode] || 0) + 1; });
  Db_.all('Batches').forEach(b => { batches[b.ItemCode + '|' + b.LocationCode] = (batches[b.ItemCode + '|' + b.LocationCode] || 0) + b.Quantity; });
  return Object.keys(map).map(k => {
    const r = map[k], i = Db_.get('Items', r.ItemCode);
    if (i && isAsset_(i)) r.Assets = assets[k] || 0;
    if (i && i.TrackingType === 'BATCH') r.Batches = batches[k] || 0;
    r.Result = r.OnHand === r.LedgerOnHand && r.Reserved === r.RequestReserved && r.Quarantine === r.LedgerQuarantine && r.InTransit === r.LedgerInTransit && (r.Assets === '' || r.Assets === r.OnHand) && (r.Batches === '' || r.Batches === r.OnHand) ? 'OK' : 'DIFFERENCE';
    return r;
  }).filter(r => canLocation_(ctx, r.LocationCode));
}

function assetRows_(ctx, f) {
  const officer = ctx.scope === 'OWN';
  return Db_.all('Assets').filter(a => (!f.type || a.AssetType === f.type) && (!f.status || a.Status === f.status) && (!f.item || a.ItemCode === f.item) && (!f.location || a.LocationCode === f.location) && (!f.merchant || a.MerchantID === f.merchant) &&
    (officer ? a.Custodian === ctx.email || (a.MerchantID && canMerchant_(ctx, Db_.get('Merchants', a.MerchantID))) : !a.LocationCode || canLocation_(ctx, a.LocationCode)));
}

function stockRoutes_() {
  const verify = (p, ctx) => {
    const doc = needDoc_(p.DocID, 'RECEIPT', ['PENDING']);
    needLocation_(ctx, doc.LocationCode);
    if (setting_('RECEIPT_MAKER_CHECKER')) separate_(ctx, doc.CreatedBy, 'A second person must verify a receipt that you created.');
    if (p.approve) postReceipt_(doc, trim_(p.Comment));
    else { need_(p, { Comment: 'Reason' }); closeDoc_(doc, 'REJECTED', p.Comment, 'VERIFY'); audit_('receipt.reject', 'StockDocs', doc.DocID, null, { reason: p.Comment }); }
    notify_(doc.CreatedBy, 'STOCK', 'Receipt ' + doc.DocID + ' was ' + (p.approve ? 'verified and posted' : 'rejected'), 'DOC', doc.DocID);
    return { id: doc.DocID, status: doc.Status };
  };
  return {
    'stock.list': { perm: 'stock.view', fn: (p, ctx) => page_(stockRows_(ctx, p), p, ['ItemCode', 'ItemName', 'Category', 'LocationCode', 'LocationName']) },
    'stock.where': { perm: 'stock.view', fn: (p, ctx) => stockRows_(ctx, { item: p.item }).filter(r => r.Available > 0) },
    'asset.list': { perm: 'stock.view', fn: (p, ctx) => page_(newest_(assetRows_(ctx, p)), p, ['Identifier', 'IMEI', 'MobileNo', 'ItemCode', 'MerchantID', 'Custodian', 'LocationCode', 'LinkedAssetID']) },
    'asset.history': { perm: 'stock.view', fn: (p, ctx) => {
      const a = Db_.must('Assets', p.id, 'Asset');
      if (!assetRows_(ctx, {}).some(x => x.AssetID === a.AssetID)) throw appError_('DENIED', 'You do not have access to this asset.');
      return { asset: a, moves: newest_(Db_.all('Ledger').filter(l => l.ItemCode === a.ItemCode && l.Identifiers.split(', ').indexOf(a.Identifier) >= 0)) };
    } },
    'asset.save': { perm: 'stock.issue', write: true, fn: (p, ctx) => {
      const a = Db_.must('Assets', p.AssetID, 'Asset'), before = Object.assign({}, a);
      if (a.LocationCode) needLocation_(ctx, a.LocationCode);
      if (p.LinkedAssetID) check_(a.AssetType === 'SIM' && Db_.must('Assets', assetKey_(trim_(p.LinkedAssetID).toUpperCase().replace(/^AST-/, '')), 'Terminal').AssetType === 'SERIAL', 'A SIM can only be linked to a terminal.');
      Db_.update('Assets', a, { MobileNo: trim_(p.MobileNo), Operator: trim_(p.Operator), Model: trim_(p.Model), Warranty: trim_(p.Warranty), LinkedAssetID: p.LinkedAssetID ? assetKey_(trim_(p.LinkedAssetID).toUpperCase().replace(/^AST-/, '')) : '' });
      audit_('asset.save', 'Assets', a.AssetID, before, a);
    } },
    'doc.list': { fn: (p, ctx) => page_(newest_(Db_.all('StockDocs').filter(d => d.DocType === p.type && (!p.status || d.Status === p.status) && canDoc_(ctx, d))), p, ['DocID', 'DocReference', 'Source', 'LocationCode', 'ToLocation', 'RequestID', 'CreatedBy']) },
    'doc.get': { fn: (p, ctx) => {
      Db_.load(['StockDocs', 'StockDocLines', 'Approvals', 'Requests']);
      const d = Db_.must('StockDocs', p.id, 'Document');
      if (!canDoc_(ctx, d)) throw appError_('DENIED', 'You do not have access to this document.');
      return { doc: d, lines: docLines_(d.DocID).map(l => Object.assign({}, l, { ItemName: (Db_.get('Items', l.ItemCode) || {}).ItemName, Tracking: (Db_.get('Items', l.ItemCode) || {}).TrackingType, Identifiers: idsOf_(l), Details: undefined })), approvals: Db_.all('Approvals').filter(a => a.RefID === d.DocID) };
    } },
    'receipt.create': { perm: 'receipt.create', write: true, fn: createReceipt_ },
    'receipt.verify': { perm: 'receipt.verify', write: true, fn: verify },
    'receipt.reverse': { perm: 'adjust.create', write: true, fn: reverseReceipt_ },
    'transfer.dispatch': { perm: 'stock.transfer', write: true, fn: dispatchTransfer_ },
    'transfer.receive': { perm: 'stock.transfer', write: true, fn: receiveTransfer_ },
    'return.create': { perm: 'return.create', write: true, fn: createReturn_ },
    'return.inspect': { perm: 'return.inspect', write: true, fn: inspectReturn_ },
    'adjust.create': { perm: 'adjust.create', write: true, fn: (p, ctx) => createAdjustment_(p, ctx) },
    'adjust.decide': { perm: 'adjust.approve', write: true, fn: decideAdjustment_ },
    'count.record': { perm: 'stock.count', write: true, fn: recordCount_ },
    'exception.list': { perm: ['exception.resolve', 'report.view'], fn: (p, ctx) => page_(newest_(Db_.all('Exceptions').filter(x => (!p.status || x.Status === p.status) && (!x.LocationCode || canLocation_(ctx, x.LocationCode)))), p, ['ExceptionID', 'RefID', 'ItemCode', 'Type', 'Description']) },
    'exception.resolve': { perm: 'exception.resolve', write: true, fn: (p, ctx) => {
      need_(p, { Resolution: 'Resolution' });
      const x = Db_.must('Exceptions', p.id, 'Exception');
      check_(x.Status === 'OPEN', 'This exception is already resolved.');
      if (x.LocationCode) needLocation_(ctx, x.LocationCode);
      Db_.update('Exceptions', x, { Status: 'RESOLVED', Resolution: trim_(p.Resolution), ResolvedBy: currentUser_(), ResolvedAt: nowIso_() });
      audit_('exception.resolve', 'Exceptions', x.ExceptionID, null, { resolution: p.Resolution });
      if (x.RefType === 'REQUEST') refreshRequest_(Db_.get('Requests', x.RefID));
    } }
  };
}
