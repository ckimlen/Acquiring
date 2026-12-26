/** Stock request workflow: draft, review, approval + reservation, issue, receipt confirmation, closure. */

function reqLines_(id) { return Db_.all('RequestLines').filter(l => l.RequestID === id); }
function needRequest_(ctx, id, statuses) {
  const r = Db_.must('Requests', id, 'Request');
  if (!canRecord_(ctx, r.Requester, r.MerchantID)) throw appError_('DENIED', 'You do not have access to this request.');
  if (statuses) check_(statuses.indexOf(r.Status) >= 0, 'Request ' + id + ' is "' + r.Status + '", so this action is not available.');
  return r;
}
const OPEN_ISSUE_ = ['Approved', 'Partially Approved', 'Partially Issued'];

function saveRequest_(p, ctx) {
  need_(p, { Purpose: 'Purpose', RequiredDate: 'Required date' });
  check_(trim_(p.MerchantID) || trim_(p.SiteLocation), 'Choose a merchant or a site location.');
  needLookup_('PURPOSE', p.Purpose, 'Purpose');
  const required = date_(p.RequiredDate, 'Required date', true);
  check_(required >= today_(), 'Required date cannot be in the past.');
  if (p.MerchantID) check_(needMerchant_(ctx, p.MerchantID).Status !== 'TERMINATED', 'This merchant is terminated.');
  if (p.SiteLocation) Db_.must('Locations', p.SiteLocation, 'Location');
  if (p.VisitID) { const v = Db_.must('Visits', p.VisitID, 'Visit'); check_(v.MerchantID === p.MerchantID, 'The visit belongs to a different merchant.'); }
  check_(Array.isArray(p.lines) && p.lines.length && p.lines.length <= 50, 'Add between 1 and 50 items.');
  const seen = {}, lines = p.lines.map(l => {
    const item = Db_.must('Items', l.ItemCode, 'Item');
    check_(item.Active, item.ItemCode + ' is inactive.');
    check_(!seen[item.ItemCode], item.ItemCode + ' is listed twice. Combine the lines.');
    seen[item.ItemCode] = true;
    return { ItemCode: item.ItemCode, QtyRequested: qty_(l.Qty, item.ItemCode + ': quantity') };
  });
  const f = { MerchantID: trim_(p.MerchantID), VisitID: trim_(p.VisitID), SiteLocation: trim_(p.SiteLocation), Purpose: p.Purpose, RequiredDate: required, Remarks: trim_(p.Remarks) };
  let r;
  if (p.RequestID) {
    r = needRequest_(ctx, p.RequestID, ['Draft', 'Returned for Correction']);
    if (plainEmail_(r.Requester) !== ctx.email) throw appError_('DENIED', 'Only the requester can change this request.');
    const before = { head: Object.assign({}, r), lines: reqLines_(r.RequestID).map(l => pick_(l, ['ItemCode', 'QtyRequested'])) };
    Db_.update('Requests', r, f);
    // Lines keep their rows; removed ones are blanked to zero and hidden so history stays intact.
    const old = reqLines_(r.RequestID);
    old.forEach(l => { const n = lines.find(x => x.ItemCode === l.ItemCode); Db_.update('RequestLines', l, { QtyRequested: n ? n.QtyRequested : 0 }); });
    lines.filter(n => !old.some(l => l.ItemCode === n.ItemCode)).forEach(n => addReqLine_(r.RequestID, n));
    audit_('request.update', 'Requests', r.RequestID, before, { head: r, lines: lines });
  } else {
    r = Db_.insert('Requests', Object.assign({ RequestID: nextId_('REQ'), RequestDate: today_(), Requester: ctx.email, Status: 'Draft' }, f));
    lines.forEach(l => addReqLine_(r.RequestID, l));
    audit_('request.create', 'Requests', r.RequestID, null, { head: r, lines: lines });
  }
  if (p.TelegramID) linkTelegram_(ctx, p.TelegramID, 'REQUEST', r.RequestID);
  if (p.submit) {
    Db_.update('Requests', r, { Status: 'Submitted' });
    approval_('REQUEST', r.RequestID, 'SUBMIT', 'SUBMITTED', '');
    audit_('request.submit', 'Requests', r.RequestID, null, { status: 'Submitted' });
    notify_(usersWith_('request.review').filter(e => seesRequest_(e, r)), 'REQUEST', 'New stock request ' + r.RequestID + ' to review', 'REQUEST', r.RequestID);
  }
  return { id: r.RequestID, status: r.Status };
}
function addReqLine_(id, l) { Db_.insert('RequestLines', { LineID: Utilities.getUuid(), RequestID: id, ItemCode: l.ItemCode, QtyRequested: l.QtyRequested }); }
function seesRequest_(email, r) {
  const u = Db_.get('Users', email);
  return canRecord_({ email: email, scope: u.Scope, branches: csv_(u.Branches) }, r.Requester, r.MerchantID);
}

function reviewRequest_(p, ctx) {
  const r = needRequest_(ctx, p.RequestID, ['Submitted']);
  separate_(ctx, r.Requester, 'You cannot review your own request.');
  const next = { RECOMMEND: 'Pending Approval', RETURN: 'Returned for Correction', REJECT: 'Rejected' }[p.decision];
  check_(next, 'Choose a decision.');
  if (p.decision !== 'RECOMMEND') need_(p, { Comment: 'Reason' });
  Db_.update('Requests', r, { Status: next, ReviewedBy: ctx.email });
  approval_('REQUEST', r.RequestID, 'REVIEW', p.decision, trim_(p.Comment));
  audit_('request.review', 'Requests', r.RequestID, null, { status: next, comment: p.Comment });
  if (p.decision === 'RECOMMEND') notify_(usersWith_('request.approve').filter(e => seesRequest_(e, r)), 'REQUEST', 'Request ' + r.RequestID + ' is waiting for your approval', 'REQUEST', r.RequestID);
  else tellRequester_(r, p.Comment);
  return { id: r.RequestID, status: next };
}

/** p.lines: [{LineID, Qty, LocationCode}]. Approval reserves stock; it never changes on-hand. */
function approveRequest_(p, ctx) {
  const r = needRequest_(ctx, p.RequestID, ['Pending Approval']);
  separate_(ctx, [r.Requester, r.ReviewedBy], 'The approver must be different from the requester and the reviewer.');
  if (p.decision !== 'APPROVE') {
    check_(p.decision === 'REJECT' || p.decision === 'RETURN', 'Choose a decision.');
    need_(p, { Comment: 'Reason' });
    Db_.update('Requests', r, { Status: p.decision === 'REJECT' ? 'Rejected' : 'Returned for Correction' });
    if (p.decision === 'REJECT') warnRepeated_(r);
  } else {
    let total = 0, partial = false;
    reqLines_(r.RequestID).filter(l => l.QtyRequested > 0).forEach(l => {
      const input = (p.lines || []).find(x => x.LineID === l.LineID);
      check_(input, l.ItemCode + ': enter the approved quantity.');
      const q = qty_(input.Qty, l.ItemCode + ': approved quantity', true);
      check_(q <= l.QtyRequested, l.ItemCode + ': cannot approve more than the ' + l.QtyRequested + ' requested.');
      if (q < l.QtyRequested) { partial = true; check_(setting_('ALLOW_PARTIAL_APPROVAL'), 'Partial approval is turned off. Approve the full quantity or reject the request.'); }
      if (!q) return;
      Db_.must('Locations', trim_(input.LocationCode), 'Issuing location');
      needLocation_(ctx, input.LocationCode);
      const free = available_(l.ItemCode, input.LocationCode);
      check_(q <= free, 'Insufficient stock of ' + l.ItemCode + ' at ' + input.LocationCode + ': ' + free + ' available, ' + q + ' to approve. Reduce the quantity or choose another location.');
      const b = balance_(l.ItemCode, input.LocationCode);
      Db_.update('Balances', b, { Reserved: b.Reserved + q });
      Db_.update('RequestLines', l, { QtyApproved: q, QtyReserved: q, LocationCode: input.LocationCode });
      total += q;
    });
    check_(total > 0, 'Approve at least one item, or reject the request.');
    if (partial) need_(p, { Comment: 'A comment explaining the partial approval' });
    Db_.update('Requests', r, { Status: partial ? 'Partially Approved' : 'Approved', ApprovedBy: ctx.email, ApprovedAt: nowIso_() });
    notify_(usersWith_('stock.issue'), 'REQUEST', 'Request ' + r.RequestID + ' is approved and ready to issue', 'REQUEST', r.RequestID);
  }
  approval_('REQUEST', r.RequestID, 'APPROVE', p.decision, trim_(p.Comment));
  audit_('request.approve', 'Requests', r.RequestID, null, { status: r.Status, lines: p.lines, comment: p.Comment });
  tellRequester_(r, p.Comment);
  return { id: r.RequestID, status: r.Status };
}
function tellRequester_(r, comment) { notify_(r.Requester, 'REQUEST', 'Request ' + r.RequestID + ' is now "' + r.Status + '"' + (comment ? ': ' + comment : ''), 'REQUEST', r.RequestID); }
function warnRepeated_(r) {
  const n = Db_.all('Requests').filter(x => x.Requester === r.Requester && x.Status === 'Rejected' && x.RequestDate.slice(0, 7) === today_().slice(0, 7)).length;
  if (n >= 3) notify_(usersWith_('request.review').filter(e => seesRequest_(e, r)), 'REQUEST', n + ' requests from ' + r.Requester + ' were rejected this month', 'REQUEST', r.RequestID);
}

function release_(l, q) {
  if (!q) return;
  const b = balance_(l.ItemCode, l.LocationCode);
  Db_.update('Balances', b, { Reserved: b.Reserved - q });
  Db_.update('RequestLines', l, { QtyReserved: l.QtyReserved - q });
}

/** p.lines: [{LineID, Qty, Identifiers, BatchNo}]. Deducts only what is physically handed over. */
function issueRequest_(p, ctx) {
  const r = needRequest_(ctx, p.RequestID, OPEN_ISSUE_);
  separate_(ctx, [r.Requester, r.ApprovedBy], 'The issuer must be different from the requester and the approver.');
  need_(p, { HandoverRef: 'Handover reference' });
  const mine = reqLines_(r.RequestID), docs = {};
  const picked = (p.lines || []).filter(x => Number(x.Qty) > 0 || trim_(x.Identifiers && x.Identifiers.length ? 'x' : ''));
  check_(picked.length, 'Enter the quantity handed over for at least one item.');
  const clean = cleanLines_(picked.map(x => {
    const l = mine.find(m => m.LineID === x.LineID);
    check_(l, 'A line does not belong to this request.');
    return { ItemCode: l.ItemCode, Qty: x.Qty, Identifiers: x.Identifiers, BatchNo: x.BatchNo };
  }), { allowInactive: true });
  clean.forEach(c => { const l = mine.find(m => m.ItemCode === c.ItemCode && m.QtyApproved); check_(l, c.ItemCode + ' was not approved.'); (docs[l.LocationCode] = docs[l.LocationCode] || []).push({ c: c, l: l }); });
  const ids = Object.keys(docs).map(loc => {
    needLocation_(ctx, loc);
    const doc = createDoc_('ISSUE', 'ISS', { Status: 'ISSUED', LocationCode: loc, RequestID: r.RequestID, MerchantID: r.MerchantID, DocReference: trim_(p.HandoverRef), Remarks: trim_(p.Remarks) }, docs[loc].map(x => x.c));
    docs[loc].forEach(x => {
      const left = x.l.QtyApproved - x.l.QtyIssued - x.l.QtyClosed;
      check_(x.c.Qty <= left, x.c.ItemCode + ': cannot issue ' + x.c.Qty + '; only ' + left + ' approved and outstanding.');
      if (x.c.ids.length) setAssets_(takeAssets_(x.c.ItemCode, x.c.ids, ['IN_STOCK'], loc), { Status: 'ISSUED', LocationCode: '', Custodian: plainEmail_(r.Requester), LastReference: r.RequestID });
      release_(x.l, x.c.Qty);
      post_({ type: 'ISSUE', item: x.c.ItemCode, loc: loc, bucket: 'ONHAND', delta: -x.c.Qty, ids: x.c.ids, batch: x.c.BatchNo, refType: 'ISSUE', refId: doc.DocID, remarks: r.RequestID });
      Db_.update('RequestLines', x.l, { QtyIssued: x.l.QtyIssued + x.c.Qty });
      warnLow_(x.c.ItemCode);
    });
    audit_('request.issue', 'Requests', r.RequestID, null, { doc: doc.DocID, lines: docs[loc].map(x => pick_(x.c, ['ItemCode', 'Qty', 'ids'])) });
    return doc.DocID;
  });
  if (p.closeRemainder) closeRest_(r, need_(p, { Reason: 'Reason for closing the remainder' }) || p.Reason);
  refreshRequest_(r);
  notify_(r.Requester, 'REQUEST', 'Items for ' + r.RequestID + ' were issued. Please confirm receipt', 'REQUEST', r.RequestID);
  return { id: r.RequestID, status: r.Status, docs: ids };
}

function closeRest_(r, reason) {
  reqLines_(r.RequestID).forEach(l => {
    const rest = l.QtyApproved - l.QtyIssued - l.QtyClosed;
    if (!rest) return;
    release_(l, l.QtyReserved);
    Db_.update('RequestLines', l, { QtyClosed: l.QtyClosed + rest });
  });
  Db_.update('Requests', r, { CloseReason: trim_(reason) });
  approval_('REQUEST', r.RequestID, 'CLOSE', 'REMAINDER CLOSED', reason);
}

/** Works out the status once a request has been approved. */
function refreshRequest_(r) {
  if (['Approved', 'Partially Approved', 'Partially Issued', 'Issued', 'Received'].indexOf(r.Status) < 0) return;
  const lines = reqLines_(r.RequestID), issued = sum_(lines, 'QtyIssued'), open = sum_(lines, l => l.QtyApproved - l.QtyIssued - l.QtyClosed);
  let s = r.Status;
  if (open) { if (issued) s = 'Partially Issued'; }
  else if (!issued) s = 'Cancelled';
  else if (Db_.all('StockDocs').some(d => d.DocType === 'ISSUE' && d.RequestID === r.RequestID && d.Status === 'ISSUED')) s = 'Issued';
  else s = Db_.all('Exceptions').some(x => x.RefType === 'REQUEST' && x.RefID === r.RequestID && x.Status === 'OPEN') ? 'Received' : 'Completed';
  if (s !== r.Status) { audit_('request.status', 'Requests', r.RequestID, { status: r.Status }, { status: s }); Db_.update('Requests', r, { Status: s }); }
}

/** p.lines: [{LineID (issue line), QtyReceived, QtyDamaged}] */
function confirmReceipt_(p, ctx) {
  const doc = needDoc_(p.DocID, 'ISSUE', ['ISSUED']), r = Db_.must('Requests', doc.RequestID, 'Request');
  if (plainEmail_(r.Requester) !== ctx.email) throw appError_('DENIED', 'Only the recipient can confirm receipt.');
  docLines_(doc.DocID).forEach(l => {
    const input = (p.lines || []).find(x => x.LineID === l.LineID);
    check_(input, l.ItemCode + ': enter the received quantity.');
    const good = qty_(input.QtyReceived, l.ItemCode + ': received quantity', true), bad = qty_(input.QtyDamaged || 0, l.ItemCode + ': damaged quantity', true);
    check_(good + bad <= l.Qty, l.ItemCode + ': received plus damaged is more than the ' + l.Qty + ' issued.');
    if (good < l.Qty) need_(p, { Comment: 'A comment explaining the difference' });
    Db_.update('StockDocLines', l, { QtyReceived: good, QtyDamaged: bad });
    const rl = reqLines_(r.RequestID).find(x => x.ItemCode === l.ItemCode);
    Db_.update('RequestLines', rl, { QtyReceived: rl.QtyReceived + good, QtyDamaged: rl.QtyDamaged + bad });
    if (bad) exception_('REQUEST', r.RequestID, l.ItemCode, doc.LocationCode, 'DAMAGED', bad, bad + ' damaged on receipt. ' + trim_(p.Comment));
    if (good + bad < l.Qty) exception_('REQUEST', r.RequestID, l.ItemCode, doc.LocationCode, 'SHORTAGE', l.Qty - good - bad, (l.Qty - good - bad) + ' not received. ' + trim_(p.Comment));
  });
  closeDoc_(doc, 'RECEIVED', trim_(p.Comment), 'CONFIRM');
  audit_('request.receive', 'Requests', r.RequestID, null, { doc: doc.DocID, lines: p.lines, comment: p.Comment });
  refreshRequest_(r);
  return { id: r.RequestID, status: r.Status };
}

function requestRoutes_() {
  return {
    'request.list': { fn: (p, ctx) => {
      Db_.load(['Requests', 'RequestLines', 'Merchants', 'Users']);
      const by = group_(Db_.all('RequestLines'), 'RequestID');
      const rows = newest_(Db_.all('Requests')).filter(r => canRecord_(ctx, r.Requester, r.MerchantID) && (ctx.perms['request.viewall'] || plainEmail_(r.Requester) === ctx.email) && (!p.status || r.Status === p.status) &&
        (!p.queue || (p.queue === 'mine' ? r.Requester === ctx.email : p.queue === 'review' ? r.Status === 'Submitted' : p.queue === 'approve' ? r.Status === 'Pending Approval' : OPEN_ISSUE_.indexOf(r.Status) >= 0)))
        .map(r => Object.assign({}, r, { DBAName: (Db_.get('Merchants', r.MerchantID) || {}).DBAName || r.SiteLocation, Items: (by[r.RequestID] || []).filter(l => l.QtyRequested).map(l => l.ItemCode + ' x ' + l.QtyRequested).join(', ') }));
      return page_(rows, p, ['RequestID', 'Requester', 'MerchantID', 'DBAName', 'Purpose', 'Items']);
    } },
    'request.get': { fn: (p, ctx) => {
      Db_.load(['Requests', 'RequestLines', 'Merchants', 'Users', 'Items', 'Balances', 'Approvals', 'StockDocs', 'StockDocLines', 'Exceptions']);
      const r = needRequest_(ctx, p.id);
      const decide = r.Status === 'Pending Approval' && ctx.perms['request.approve'];
      return {
        request: Object.assign({}, r, { DBAName: (Db_.get('Merchants', r.MerchantID) || {}).DBAName }),
        lines: reqLines_(r.RequestID).filter(l => l.QtyRequested).map(l => {
          const i = Db_.get('Items', l.ItemCode) || {};
          return Object.assign({}, l, { ItemName: i.ItemName, Tracking: i.TrackingType, ToDeploy: Math.max(Math.min(l.QtyReceived, l.QtyIssued - l.QtyReturned) - l.QtyDeployed, 0), Stock: decide ? Db_.all('Balances').filter(b => b.ItemCode === l.ItemCode && b.OnHand > b.Reserved && canLocation_(ctx, b.LocationCode)).map(b => ({ loc: b.LocationCode, free: b.OnHand - b.Reserved })).sort((a, b) => b.free - a.free) : [] });
        }),
        issues: Db_.all('StockDocs').filter(d => d.DocType === 'ISSUE' && d.RequestID === r.RequestID).map(d => ({ doc: d, lines: docLines_(d.DocID).map(l => Object.assign({}, l, { Identifiers: idsOf_(l), Details: undefined })) })),
        approvals: Db_.all('Approvals').filter(a => a.RefID === r.RequestID || a.RefType === 'DOC' && Db_.get('StockDocs', a.RefID) && Db_.get('StockDocs', a.RefID).DocType === 'ISSUE' && Db_.get('StockDocs', a.RefID).RequestID === r.RequestID),
        exceptions: Db_.all('Exceptions').filter(x => x.RefType === 'REQUEST' && x.RefID === r.RequestID)
      };
    } },
    'request.save': { perm: 'request.create', write: true, fn: saveRequest_ },
    'request.review': { perm: 'request.review', write: true, fn: reviewRequest_ },
    'request.approve': { perm: 'request.approve', write: true, fn: approveRequest_ },
    'request.issue': { perm: 'stock.issue', write: true, fn: issueRequest_ },
    'request.confirm': { write: true, fn: confirmReceipt_ },
    'request.cancel': { write: true, fn: (p, ctx) => {
      need_(p, { Reason: 'Reason' });
      const r = needRequest_(ctx, p.RequestID, ['Draft', 'Submitted', 'Returned for Correction', 'Pending Approval'].concat(OPEN_ISSUE_));
      const lines = reqLines_(r.RequestID), issued = sum_(lines, 'QtyIssued');
      if (plainEmail_(r.Requester) !== ctx.email && !ctx.perms['request.approve'] && !ctx.perms['stock.issue']) throw appError_('DENIED', 'You cannot cancel this request.');
      const before = r.Status;
      if (issued) { closeRest_(r, p.Reason); refreshRequest_(r); }
      else {
        lines.forEach(l => { const rest = l.QtyReserved; release_(l, rest); if (rest) Db_.update('RequestLines', l, { QtyClosed: rest }); });
        Db_.update('Requests', r, { Status: 'Cancelled', CloseReason: trim_(p.Reason) });
        approval_('REQUEST', r.RequestID, 'CANCEL', 'CANCELLED', p.Reason);
      }
      audit_('request.cancel', 'Requests', r.RequestID, { status: before }, { status: r.Status, reason: p.Reason });
      tellRequester_(r, p.Reason);
      return { id: r.RequestID, status: r.Status };
    } }
  };
}
