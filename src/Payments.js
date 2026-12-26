/**
 * Refund and dispute TRACKING. Nothing here moves money: "processed" records what an authorised person
 * already did in the bank's payment system, with that system's reference.
 */
const OPEN_REFUND_ = ['SUBMITTED', 'VERIFIED', 'APPROVED', 'PROCESSING'];
const NO_REFUND_ = ['REJECTED', 'CANCELLED', 'FAILED'];

function round2_(n) { return Math.round((n + Number.EPSILON) * 100) / 100; }
function amount_(v, label, currency, allowZero) {
  const n = Number(v);
  check_(v !== '' && v !== null && v !== undefined && isFinite(n) && (allowZero ? n >= 0 : n > 0), label + ' must be ' + (allowZero ? 'zero or more.' : 'more than zero.'));
  check_(Math.abs(n * (currency === 'KHR' ? 1 : 100) - Math.round(n * (currency === 'KHR' ? 1 : 100))) < 1e-6, label + (currency === 'KHR' ? ' must be a whole number of riel.' : ' can have at most 2 decimals.'));
  return round2_(n);
}
/** Refuses text that looks like a full card number (13-19 digits passing the Luhn check). */
function noCard_(text, label) {
  (String(text || '').match(/(?<!\d)[2-6]\d(?:[ -]?\d){11,17}(?!\d)/g) || []).forEach(x => {
    const d = x.replace(/\D/g, '').split('').reverse().map(Number);
    check_(d.reduce((t, n, i) => t + (i % 2 ? (n * 2 > 9 ? n * 2 - 9 : n * 2) : n), 0) % 10 !== 0, label + ' appears to contain a full card number. Enter only the last 4 digits.');
  });
}
function cleanTxn_(p, ctx, amountField, amountLabel) {
  need_(p, { MerchantID: 'Merchant', Scheme: 'Payment scheme', TransactionRef: 'Transaction reference', TransactionDate: 'Transaction date', Currency: 'Currency' });
  const m = needMerchant_(ctx, p.MerchantID), scheme = trim_(p.Scheme).toUpperCase(), channel = Object.keys(SCHEMES_).find(c => SCHEMES_[c].indexOf(scheme) >= 0), ref = trim_(p.TransactionRef).toUpperCase(), date = date_(p.TransactionDate, 'Transaction date', true);
  check_(channel, 'Choose a payment scheme.');
  check_(['KHR', 'USD'].indexOf(p.Currency) >= 0, 'Choose KHR or USD.');
  check_(/^[A-Z0-9._\/-]{4,64}$/.test(ref), 'Transaction reference must be 4 to 64 letters or numbers, without spaces.');
  if (channel === 'CARD') noCard_(ref, 'Transaction reference');
  check_(date <= today_(), 'Transaction date cannot be in the future.');
  const last4 = trim_(p.CardLast4);
  check_(!last4 || /^\d{4}$/.test(last4), 'Enter only the last 4 digits of the card.');
  noCard_(p.Details, 'Details');
  return { MerchantID: m.MerchantID, Channel: channel, Scheme: scheme, TransactionRef: ref, TransactionDate: date, Currency: p.Currency, CardLast4: channel === 'CARD' ? last4 : '', Details: trim_(p.Details), [amountField]: amount_(p[amountField], amountLabel, p.Currency) };
}
function canPay_(ctx, r) { return plainEmail_(r.CreatedBy) === ctx.email || canMerchant_(ctx, Db_.get('Merchants', r.MerchantID)); }
function needPay_(ctx, table, id, label) {
  const r = Db_.must(table, id, label);
  if (!canPay_(ctx, r)) throw appError_('DENIED', 'You do not have access to ' + id + '.');
  return r;
}

// ---------- refunds ----------
function refundedSoFar_(f, exceptId) { return round2_(sum_(Db_.all('Refunds').filter(r => r.RefundID !== exceptId && r.Scheme === f.Scheme && r.TransactionRef === f.TransactionRef && NO_REFUND_.indexOf(r.Status) < 0), 'RefundAmount')); }
/** The same transaction must never be both refunded and lost as a dispute, or refunded beyond its value. */
function checkRefund_(f, exceptId) {
  const before = refundedSoFar_(f, exceptId), same = Db_.all('Refunds').find(r => r.RefundID !== exceptId && r.Scheme === f.Scheme && r.TransactionRef === f.TransactionRef && NO_REFUND_.indexOf(r.Status) < 0);
  check_(!same || (same.OriginalAmount === f.OriginalAmount && same.Currency === f.Currency && same.MerchantID === f.MerchantID), 'This transaction is already on ' + (same && same.RefundID) + ' with a different merchant, amount or currency.');
  check_(round2_(before + f.RefundAmount) <= f.OriginalAmount, 'Refunds cannot exceed the original amount. ' + before + ' of ' + f.OriginalAmount + ' ' + f.Currency + ' is already requested or refunded.');
  const d = Db_.all('Disputes').find(x => x.Scheme === f.Scheme && x.TransactionRef === f.TransactionRef && (x.Status !== 'CLOSED' || x.LossAmount > 0));
  check_(!d, 'This transaction has dispute ' + (d && d.DisputeID) + '. Refunding it as well could pay the customer twice.');
}
function createRefund_(p, ctx) {
  const f = cleanTxn_(p, ctx, 'OriginalAmount', 'Original amount');
  f.RefundAmount = amount_(p.RefundAmount, 'Refund amount', f.Currency);
  f.Reason = needLookup_('REFUND_REASON', p.Reason, 'Refund reason');
  checkRefund_(f, '');
  const r = Db_.insert('Refunds', Object.assign(f, { RefundID: nextId_('RFD'), RefundType: f.RefundAmount === f.OriginalAmount ? 'FULL' : 'PARTIAL', TelegramID: trim_(p.TelegramID), Status: 'SUBMITTED', RequestedDate: today_(), DueDate: addDays_(today_(), setting_('REFUND_DAYS')) }));
  approval_('REFUND', r.RefundID, 'REQUEST', 'SUBMITTED', r.Details);
  audit_('refund.create', 'Refunds', r.RefundID, null, r);
  notify_(usersWith_('refund.verify'), 'REFUND', 'Refund request ' + r.RefundID + ' needs its transaction verified', 'REFUND', r.RefundID);
  return { id: r.RefundID, status: r.Status };
}
function actOnRefund_(p, ctx) {
  const r = needPay_(ctx, 'Refunds', p.id, 'Refund'), before = r.Status;
  const step = (perm, statuses) => { if (!ctx.perms[perm]) throw appError_('DENIED', 'You do not have permission to do this.'); check_(statuses.indexOf(r.Status) >= 0, r.RefundID + ' is ' + r.Status.toLowerCase() + '.'); };
  noCard_(p.Comment, 'Comment');
  const act = {
    VERIFY: () => {
      step('refund.verify', ['SUBMITTED']);
      separate_(ctx, r.CreatedBy, 'The person who requested a refund cannot verify it.');
      need_(p, { Source: 'Where the transaction was checked' });
      check_(amount_(p.ConfirmedAmount, 'Amount found', r.Currency) === r.OriginalAmount, 'The amount found does not match the original amount on this request. Reject it, or ask for a corrected request.');
      checkRefund_(r, r.RefundID);
      notify_(usersWith_('refund.approve'), 'REFUND', 'Refund ' + r.RefundID + ' is waiting for approval', 'REFUND', r.RefundID);
      return { Status: 'VERIFIED', VerifiedBy: currentUser_(), VerifiedAt: nowIso_(), VerificationSource: trim_(p.Source) };
    },
    APPROVE: () => {
      step('refund.approve', ['VERIFIED']);
      separate_(ctx, [r.CreatedBy, r.VerifiedBy], 'The approver must be different from the requester and the verifier.');
      checkRefund_(r, r.RefundID);
      notify_(usersWith_('refund.process'), 'REFUND', 'Refund ' + r.RefundID + ' is approved. Process it in the payment system', 'REFUND', r.RefundID);
      return { Status: 'APPROVED', ApprovedBy: currentUser_(), ApprovedAt: nowIso_() };
    },
    REJECT: () => {
      if (!ctx.perms['refund.verify'] && !ctx.perms['refund.approve']) throw appError_('DENIED', 'You do not have permission to do this.');
      step(r.Status === 'SUBMITTED' ? 'refund.verify' : 'refund.approve', ['SUBMITTED', 'VERIFIED']);
      need_(p, { Comment: 'Reason' });
      return { Status: 'REJECTED', ClosedAt: nowIso_() };
    },
    CANCEL: () => { if (plainEmail_(r.CreatedBy) !== ctx.email) throw appError_('DENIED', 'Only the requester can cancel this refund.'); check_(['SUBMITTED', 'VERIFIED'].indexOf(r.Status) >= 0, 'An approved refund can no longer be cancelled.'); need_(p, { Comment: 'Reason' }); return { Status: 'CANCELLED', ClosedAt: nowIso_() }; },
    START: () => { step('refund.process', ['APPROVED']); checkRefund_(r, r.RefundID); separate_(ctx, r.ApprovedBy, 'The person who approved a refund cannot process it.'); return { Status: 'PROCESSING', ProcessedBy: currentUser_() }; },
    COMPLETE: () => {
      step('refund.process', ['PROCESSING']);
      separate_(ctx, r.ApprovedBy, 'The person who approved a refund cannot process it.');
      need_(p, { ProcessReference: 'Payment system reference', ProcessedDate: 'Date processed' });
      const ref = trim_(p.ProcessReference).toUpperCase(), d = date_(p.ProcessedDate, 'Date processed', true);
      noCard_(ref, 'Payment system reference');
      check_(d <= today_() && d >= r.TransactionDate, 'Date processed must be between the transaction date and today.');
      const dup = Db_.all('Refunds').find(x => x !== r && x.ProcessReference === ref);
      check_(!dup, 'This payment system reference is already used on ' + (dup && dup.RefundID) + '.');
      return { Status: 'COMPLETED', ProcessedBy: currentUser_(), ProcessReference: ref, ProcessedDate: d, ClosedAt: nowIso_(), Reconciliation: 'PENDING' };
    },
    FAIL: () => { step('refund.process', ['PROCESSING']); need_(p, { Comment: 'Reason' }); return { Status: 'FAILED', ClosedAt: nowIso_() }; },
    RECONCILE: () => { step('payment.reconcile', ['COMPLETED']); return reconcileFields_(ctx, r, p, r.RefundAmount, r.ProcessedBy); }
  };
  check_(Object.prototype.hasOwnProperty.call(act, p.action), 'Unknown action.');
  Db_.update('Refunds', r, act[p.action]());
  approval_('REFUND', r.RefundID, p.action, p.action === 'RECONCILE' ? r.Reconciliation : r.Status, trim_(p.Comment));
  audit_('refund.' + p.action.toLowerCase(), 'Refunds', r.RefundID, { status: before }, { status: r.Status, reference: r.ProcessReference, reconciliation: r.Reconciliation });
  if (['REJECT', 'APPROVE', 'COMPLETE', 'FAIL'].indexOf(p.action) >= 0) notify_(r.CreatedBy, 'REFUND', 'Refund ' + r.RefundID + ' is now ' + r.Status.toLowerCase(), 'REFUND', r.RefundID);
  return { id: r.RefundID, status: r.Status };
}
function reconcileFields_(ctx, r, p, expected, maker) {
  separate_(ctx, maker, 'The person who completed this record cannot reconcile it.');
  check_(r.Reconciliation !== 'MATCHED', 'This record is already reconciled.');
  need_(p, { SettlementRef: 'Settlement reference' });
  noCard_(p.SettlementRef, 'Settlement reference');
  const n = amount_(p.SettledAmount, 'Settled amount', r.Currency, true), ok = n === expected;
  check_(ok || trim_(p.Comment), 'The settled amount differs from ' + expected + ' ' + r.Currency + '. Explain the difference.');
  return { Reconciliation: ok ? 'MATCHED' : 'DIFFERENCE', SettledAmount: n, SettlementRef: trim_(p.SettlementRef), ReconciledBy: currentUser_(), ReconciledAt: nowIso_() };
}
function refundRows_(ctx, f) {
  const today = today_();
  return newest_(Db_.all('Refunds')).filter(r => canPay_(ctx, r)).map(r => { const m = Db_.get('Merchants', r.MerchantID) || {}, open = OPEN_REFUND_.indexOf(r.Status) >= 0; return Object.assign({}, r, { DBAName: m.DBAName, BranchCode: m.BranchCode, Overdue: open && r.DueDate < today ? 'Yes' : '', DaysTaken: Math.max(daysBetween_(r.RequestedDate, r.ClosedAt ? localDate_(r.ClosedAt) : today), 0) }); })
    .filter(r => (!f.status || (f.status === 'OVERDUE' ? r.Overdue : f.status === 'OPEN' ? OPEN_REFUND_.indexOf(r.Status) >= 0 : f.status === 'UNRECONCILED' ? r.Status === 'COMPLETED' && r.Reconciliation !== 'MATCHED' : r.Status === f.status)) && (!f.scheme || r.Scheme === f.scheme) && (!f.branch || r.BranchCode === f.branch) && inRange_(r.RequestedDate, f));
}

// ---------- disputes ----------
function schemeRule_(scheme, type) { return Db_.get('SchemeRules', scheme + '|' + type); }
/** The deadline printed on the scheme notice wins; otherwise the bank's own confirmed rule is used. Never guessed. */
function responseDue_(p, scheme, type, received) {
  const given = date_(p.ResponseDue, 'Response deadline'), rule = schemeRule_(scheme, type);
  check_(given || (rule && rule.Active), 'Enter the response deadline from the scheme notice. No deadline rule is set for ' + scheme + ' ' + type.toLowerCase() + '.');
  const due = given || addDays_(received, rule.ResponseDays);
  check_(due >= received, 'The response deadline cannot be before the date received.');
  return due;
}
function createDispute_(p, ctx) {
  const f = cleanTxn_(p, ctx, 'Amount', 'Disputed amount');
  need_(p, { DisputeType: 'Type', SchemeCaseRef: 'Scheme case reference', ReceivedDate: 'Date received' });
  f.DisputeType = enum_(p.DisputeType, 'DisputeType', 'Type');
  f.SchemeCaseRef = trim_(p.SchemeCaseRef).toUpperCase();
  noCard_(f.SchemeCaseRef, 'Scheme case reference');
  f.ReceivedDate = date_(p.ReceivedDate, 'Date received', true);
  check_(f.ReceivedDate <= today_() && f.ReceivedDate >= f.TransactionDate, 'Date received must be between the transaction date and today.');
  f.ReasonCode = trim_(p.ReasonCode);
  f.ResponseDue = responseDue_(p, f.Scheme, f.DisputeType, f.ReceivedDate);
  const dup = Db_.all('Disputes').find(d => d.Scheme === f.Scheme && (d.SchemeCaseRef === f.SchemeCaseRef || (d.TransactionRef === f.TransactionRef && d.Status !== 'CLOSED')));
  check_(!dup, 'This case or transaction is already recorded as ' + (dup && dup.DisputeID) + '.');
  const refund = Db_.all('Refunds').find(r => r.Scheme === f.Scheme && r.TransactionRef === f.TransactionRef && NO_REFUND_.indexOf(r.Status) < 0), m = Db_.get('Merchants', f.MerchantID);
  const d = Db_.insert('Disputes', Object.assign(f, { DisputeID: nextId_('DSP'), RefundID: refund ? refund.RefundID : '', AssignedTo: ctx.perms['dispute.manage'] ? ctx.email : '', Status: 'OPEN' }));
  approval_('DISPUTE', d.DisputeID, 'REGISTER', d.DisputeType, d.Details);
  audit_('dispute.create', 'Disputes', d.DisputeID, null, d);
  notify_(usersWith_('dispute.manage').concat(m.AssignedOfficer), 'DISPUTE', 'New ' + d.Scheme + ' ' + d.DisputeType.toLowerCase() + ' ' + d.DisputeID + ', reply by ' + d.ResponseDue, 'DISPUTE', d.DisputeID);
  if (refund && OPEN_REFUND_.indexOf(refund.Status) >= 0) notify_(usersWith_('refund.approve').concat(usersWith_('refund.process')), 'DISPUTE', 'Stop and check refund ' + refund.RefundID + ': the same transaction is now disputed', 'REFUND', refund.RefundID);
  return { id: d.DisputeID, status: d.Status, refund: d.RefundID };
}
function actOnDispute_(p, ctx) {
  const d = needPay_(ctx, 'Disputes', p.id, 'Dispute'), before = pick_(d, ['Status', 'DisputeType', 'ResponseDue']), live = ['OPEN', 'EVIDENCE REQUESTED', 'RESPONDED'];
  const step = (perm, statuses) => { if (!ctx.perms[perm]) throw appError_('DENIED', 'You do not have permission to do this.'); check_(statuses.indexOf(d.Status) >= 0, d.DisputeID + ' is ' + d.Status.toLowerCase() + '.'); };
  noCard_(p.Comment, 'Comment');
  const m = Db_.get('Merchants', d.MerchantID), act = {
    ASSIGN: () => { step('dispute.manage', live); const to = activeUser_(p.AssignedTo, 'Assigned person'); check_(usersWith_('dispute.manage').indexOf(to) >= 0, 'Choose someone who can manage disputes.'); return { AssignedTo: to }; },
    EVIDENCE: () => { step('dispute.manage', ['OPEN']); need_(p, { Comment: 'What is needed from the merchant' }); check_(m.AssignedOfficer, 'Assign an officer to this merchant first.'); notify_(m.AssignedOfficer, 'DISPUTE', 'Evidence needed for ' + d.DisputeID + ' before ' + d.ResponseDue, 'DISPUTE', d.DisputeID); return { Status: 'EVIDENCE REQUESTED' }; },
    RESPOND: () => {
      step('dispute.manage', ['OPEN', 'EVIDENCE REQUESTED']);
      need_(p, { ResponseDate: 'Date sent', ResponseRef: 'Response reference' });
      const date = date_(p.ResponseDate, 'Date sent', true);
      check_(date <= today_() && date >= d.ReceivedDate, 'Date sent must be between the date received and today.');
      check_(Db_.all('Attachments').some(a => a.RefType === 'DISPUTE' && a.RefID === d.DisputeID), 'Attach the evidence that was sent before recording the response.');
      check_(date <= d.ResponseDue || trim_(p.Comment), 'The response was sent after the deadline. Explain why.');
      return { Status: 'RESPONDED', ResponseDate: date, ResponseRef: trim_(p.ResponseRef) };
    },
    ESCALATE: () => { step('dispute.manage', live); need_(p, { Comment: 'Reason' }); notify_(usersWith_('refund.approve'), 'DISPUTE', 'Dispute ' + d.DisputeID + ' was escalated, reply by ' + d.ResponseDue, 'DISPUTE', d.DisputeID); return { EscalationLevel: d.EscalationLevel + 1 }; },
    ADVANCE: () => {
      step('dispute.manage', live);
      const type = enum_(p.DisputeType, 'DisputeType', 'New stage'), at = date_(p.ReceivedDate, 'Date received', true);
      check_(ENUMS_.DisputeType.indexOf(type) > ENUMS_.DisputeType.indexOf(d.DisputeType), 'Choose a later stage than ' + d.DisputeType.toLowerCase() + '.');
      check_(at <= today_() && at >= d.ReceivedDate, 'Date received is not valid.');
      return { DisputeType: type, ReceivedDate: at, ResponseDue: responseDue_(p, d.Scheme, type, at), Status: 'OPEN', ResponseDate: '', ResponseRef: '' };
    },
    RESOLVE: () => {
      step('dispute.manage', live);
      need_(p, { Comment: 'How it was resolved' });
      const out = enum_(p.Outcome, 'DisputeOutcome', 'Outcome'), won = amount_(p.RecoveredAmount, 'Amount kept or recovered', d.Currency, true), lost = amount_(p.LossAmount, 'Amount lost', d.Currency, true), fees = amount_(p.Fees || 0, 'Scheme fees', d.Currency, true);
      check_(round2_(won + lost) === d.Amount, 'Amount recovered plus amount lost must equal the disputed ' + d.Amount + ' ' + d.Currency + '.');
      check_(out !== 'WON' || !lost, 'A won dispute cannot have a loss. Use "Partly won".');
      check_((out !== 'LOST' && out !== 'ACCEPTED') || !won, 'A lost or accepted dispute cannot have a recovered amount. Use "Partly won".');
      check_(!lost || ['MERCHANT', 'BANK'].indexOf(p.Liability) >= 0, 'Choose who bears the loss.');
      return { Status: 'CLOSED', Outcome: out, RecoveredAmount: won, LossAmount: lost, Fees: fees, Liability: lost ? p.Liability : '', ResolvedBy: currentUser_(), ClosedAt: nowIso_(), Reconciliation: 'PENDING' };
    },
    RECONCILE: () => { step('payment.reconcile', ['CLOSED']); return reconcileFields_(ctx, d, p, round2_(d.LossAmount + d.Fees), d.ResolvedBy); }
  };
  check_(Object.prototype.hasOwnProperty.call(act, p.action), 'Unknown action.');
  Db_.update('Disputes', d, act[p.action]());
  approval_('DISPUTE', d.DisputeID, p.action, p.action === 'RECONCILE' ? d.Reconciliation : p.action === 'RESOLVE' ? d.Outcome : p.action === 'ADVANCE' ? d.DisputeType : d.Status, trim_(p.Comment));
  audit_('dispute.' + p.action.toLowerCase(), 'Disputes', d.DisputeID, before, pick_(d, ['Status', 'DisputeType', 'ResponseDue', 'Outcome', 'RecoveredAmount', 'LossAmount', 'Fees', 'Reconciliation']));
  if (['ASSIGN', 'ADVANCE', 'RESOLVE'].indexOf(p.action) >= 0) notify_([d.AssignedTo, m.AssignedOfficer], 'DISPUTE', 'Dispute ' + d.DisputeID + ' was updated: ' + p.action.toLowerCase(), 'DISPUTE', d.DisputeID);
  return { id: d.DisputeID, status: d.Status };
}
function disputeRows_(ctx, f) {
  const today = today_(), soon = addDays_(today, setting_('DISPUTE_WARN_DAYS'));
  return newest_(Db_.all('Disputes')).filter(d => canPay_(ctx, d)).map(d => { const m = Db_.get('Merchants', d.MerchantID) || {}, wait = d.Status === 'OPEN' || d.Status === 'EVIDENCE REQUESTED'; return Object.assign({}, d, { DBAName: m.DBAName, BranchCode: m.BranchCode, Deadline: !wait ? '' : d.ResponseDue < today ? 'Overdue' : d.ResponseDue <= soon ? 'Due soon' : '', Late: d.ResponseDate && d.ResponseDate > d.ResponseDue ? 'Yes' : '' }); })
    .filter(d => (!f.status || (f.status === 'OVERDUE' ? d.Deadline === 'Overdue' : f.status === 'DUE SOON' ? d.Deadline === 'Due soon' : f.status === 'UNRECONCILED' ? d.Status === 'CLOSED' && d.Reconciliation !== 'MATCHED' : f.status === 'LIVE' ? d.Status !== 'CLOSED' : d.Status === f.status)) && (!f.scheme || d.Scheme === f.scheme) && (!f.disputeType || d.DisputeType === f.disputeType) && (!f.branch || d.BranchCode === f.branch) && inRange_(d.ReceivedDate, f));
}

/** What finance expects to see settled for each completed refund and closed dispute. */
function paymentReconRows_(ctx, f) {
  const row = (type, id, r, expected) => Object.assign({}, r, { Type: type, Reference: id, ClosedDate: localDate_(r.ClosedAt), Expected: expected, SettledAmount: r.ReconciledAt ? r.SettledAmount : '', Difference: r.ReconciledAt ? round2_(r.SettledAmount - expected) : '' });
  return refundRows_(ctx, { branch: f.branch, scheme: f.scheme, status: 'COMPLETED' }).map(r => row('Refund', r.RefundID, r, r.RefundAmount))
    .concat(disputeRows_(ctx, { branch: f.branch, scheme: f.scheme, status: 'CLOSED' }).map(d => row('Dispute', d.DisputeID, d, round2_(d.LossAmount + d.Fees)))).filter(r => inRange_(r.ClosedDate, f));
}
const SEE_REFUNDS_ = ['refund.create', 'refund.verify', 'refund.approve', 'refund.process', 'payment.reconcile', 'payment.view'], SEE_DISPUTES_ = ['dispute.create', 'dispute.manage', 'payment.reconcile', 'payment.view'];
function seesPayments_(ctx) { return SEE_REFUNDS_.concat(SEE_DISPUTES_).some(x => ctx.perms[x]); }

function paymentRoutes_() {
  const seeR = SEE_REFUNDS_, seeD = SEE_DISPUTES_;
  const events = (type, id) => Db_.all('Approvals').filter(a => a.RefType === type && a.RefID === id);
  return {
    'refund.list': { perm: seeR, fn: (p, ctx) => page_(refundRows_(ctx, p), p, ['RefundID', 'MerchantID', 'DBAName', 'TransactionRef', 'ProcessReference']) },
    'refund.get': { perm: seeR, fn: (p, ctx) => { needPay_(ctx, 'Refunds', p.id, 'Refund'); return { refund: refundRows_(ctx, {}).find(r => r.RefundID === p.id), events: events('REFUND', p.id) }; } },
    'refund.create': { perm: 'refund.create', write: true, fn: createRefund_ },
    'refund.act': { perm: seeR, write: true, fn: actOnRefund_ },
    'dispute.list': { perm: seeD, fn: (p, ctx) => page_(disputeRows_(ctx, p), p, ['DisputeID', 'MerchantID', 'DBAName', 'TransactionRef', 'SchemeCaseRef', 'AssignedTo']) },
    'dispute.get': { perm: seeD, fn: (p, ctx) => { needPay_(ctx, 'Disputes', p.id, 'Dispute'); return { dispute: disputeRows_(ctx, {}).find(r => r.DisputeID === p.id), events: events('DISPUTE', p.id), managers: usersWith_('dispute.manage').map(e => ({ v: e, t: Db_.get('Users', e).Name })) }; } },
    'dispute.create': { perm: 'dispute.create', write: true, fn: createDispute_ },
    'dispute.act': { perm: seeD, write: true, fn: actOnDispute_ },
    'schemerule.list': { perm: seeD, fn: () => Db_.all('SchemeRules') },
    'schemerule.save': { perm: 'settings.manage', write: true, fn: p => {
      need_(p, { Scheme: 'Scheme', DisputeType: 'Type', ResponseDays: 'Days to respond', Source: 'Rule source' });
      check_(SCHEMES_.CARD.concat(SCHEMES_.QR).indexOf(p.Scheme) >= 0, 'Choose a payment scheme.');
      const type = enum_(p.DisputeType, 'DisputeType', 'Type'), id = p.Scheme + '|' + type;
      save_('SchemeRules', id, { RuleID: id, Scheme: p.Scheme, DisputeType: type, ResponseDays: qty_(p.ResponseDays, 'Days to respond'), Source: trim_(p.Source), Active: p.Active !== false }, !Db_.get('SchemeRules', id), 'schemerule.save');
    } }
  };
}
