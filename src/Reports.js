/** Dashboard and reports. Every report respects the caller's data access. */

/** id: { label, filters, cols: [[field, header, type]], rows(filters, ctx) } */
function reports_() {
  const has = (v, f) => !f || v === f;
  const itemOf = c => Db_.get('Items', c) || {}, locOf = c => Db_.get('Locations', c) || {}, merOf = c => Db_.get('Merchants', c) || {};
  const day = (r, f) => inRange_(r, f);
  return {
    stock: { label: 'Stock overview', filters: ['branch', 'location', 'category', 'item'], cols: ['ItemCode', 'ItemName', 'Category', 'LocationCode', 'BranchCode', 'OnHand#', 'Reserved#', 'Available#', 'InTransit#', 'Quarantine#'], rows: (f, ctx) => stockRows_(ctx, f) },
    lowstock: { label: 'Low stock', filters: ['category'], cols: ['ItemCode', 'ItemName', 'Category', 'MinLevel#', 'Available#'], rows: (f, ctx) => lowStock_(stockRows_(ctx, {})).filter(r => has(r.Category, f.category)) },
    movement: { label: 'Stock movement', filters: ['from', 'to', 'branch', 'location', 'category', 'item', 'user'], cols: ['TransactionID', 'Date@', 'Type', 'ItemCode', 'LocationCode', 'Bucket', 'QtyIn#', 'QtyOut#', 'BalanceAfter#', 'Identifiers', 'BatchNo', 'ReferenceID', 'ReasonCode', 'User'], rows: (f, ctx) => newest_(Db_.all('Ledger')).filter(l => canLocation_(ctx, l.LocationCode) && day(l.Date, f) && has(l.LocationCode, f.location) && has(l.ItemCode, f.item) && has(plainEmail_(l.User), f.user) && has(itemOf(l.ItemCode).Category, f.category) && has(locOf(l.LocationCode).BranchCode, f.branch)) },
    requests: { label: 'Stock request tracker', filters: ['from', 'to', 'branch', 'item', 'requestStatus'], cols: ['RequestID', 'RequestDate@', 'Requester', 'MerchantID', 'ItemCode', 'QtyRequested#', 'QtyApproved#', 'QtyIssued#', 'QtyReceived#', 'QtyReturned#', 'QtyDeployed#', 'Status', 'RequiredDate@', 'Overdue'], rows: (f, ctx) => {
      Db_.load(['Requests', 'RequestLines', 'Merchants', 'Users']);
      return newest_(Db_.all('RequestLines')).filter(l => l.QtyRequested && has(l.ItemCode, f.item)).map(l => { const r = Db_.get('Requests', l.RequestID); return Object.assign({}, r, l, { Overdue: ['Completed', 'Received', 'Issued', 'Rejected', 'Cancelled', 'Draft'].indexOf(r.Status) < 0 && r.RequiredDate < today_() ? 'Yes' : '' }); })
        .filter(r => canRecord_(ctx, r.Requester, r.MerchantID) && day(r.RequestDate, f) && has(r.Status, f.requestStatus) && has(merOf(r.MerchantID).BranchCode, f.branch));
    } },
    assets: { label: 'Serialised asset register', filters: ['location', 'item', 'assetStatus'], cols: ['Identifier', 'IMEI', 'ItemCode', 'Model', 'Condition', 'Status', 'LocationCode', 'Custodian', 'MerchantID', 'Warranty', 'LastReference'], rows: (f, ctx) => assetRows_(ctx, { type: 'SERIAL', location: f.location, item: f.item, status: f.assetStatus }) },
    sims: { label: 'SIM inventory', filters: ['location', 'item', 'assetStatus'], cols: ['Identifier', 'MobileNo', 'Operator', 'ItemCode', 'Status', 'LocationCode', 'Custodian', 'MerchantID', 'LinkedAssetID', 'LastReference'], rows: (f, ctx) => assetRows_(ctx, { type: 'SIM', location: f.location, item: f.item, status: f.assetStatus }) },
    merchants: { label: 'Merchant master', filters: ['branch', 'officer', 'merchantStatus', 'khqrStatus', 'segment'], cols: ['MerchantID', 'DBAName', 'BusinessName', 'MCC', 'Segment', 'BranchCode', 'ContactName', 'Phone', 'Province', 'District', 'Commune', 'Address', 'Scheme', 'Status', 'KHQRStatus', 'KHQRCurrency', 'SmartPOSStatus', 'AssignedOfficer', 'LastVisitDate@', 'FollowUpDate@'], rows: (f, ctx) => merchantRows_(ctx, { branch: f.branch, officer: f.officer, status: f.merchantStatus, khqr: f.khqrStatus, segment: f.segment }) },
    visits: { label: 'Visitation performance', filters: ['from', 'to', 'branch', 'officer', 'segment', 'outcome'], cols: ['VisitID', 'MerchantID', 'DBAName', 'BranchCode', 'Officer', 'PlannedDate@', 'VisitDate@', 'Purpose', 'State', 'Outcome', 'Joint', 'Verification', 'VerifiedBy', 'FollowUpDate@', 'Notes'], rows: (f, ctx) => visitRows_(ctx, f).map(v => Object.assign(v, { Joint: v.Joint ? 'Yes' : '' })) },
    performance: { label: 'Officer visit performance', filters: ['from', 'to', 'branch', 'officer'], cols: ['Name', 'Officer', 'Role', 'WorkingDays#', 'Target#', 'Planned#', 'Completed#', 'PlanCompletionPct#', 'NotVisited#', 'Unsuccessful#', 'Pending#', 'Rejected#', 'Verified#', 'AchievementPct#', 'EvidencePct#', 'Portfolio#', 'Covered#', 'CoveragePct#'], rows: (f, ctx) => performance_(ctx, dateRange_(f.from || today_().slice(0, 8) + '01', f.to || today_(), 366), f) },
    daily: { label: 'Daily visits against target', filters: ['from', 'to', 'branch', 'officer'], cols: ['Date@', 'Name', 'Officer', 'Role', 'Target#', 'Planned#', 'Completed#', 'NotVisited#', 'Unsuccessful#', 'Pending#', 'Verified#', 'TargetReason'], rows: (f, ctx) => newest_(officerDays_(ctx, dateRange_(f.from || today_().slice(0, 8) + '01', f.to || today_(), 366), f).filter(r => r.Target || r.Planned || r.Completed).sort((a, b) => a.Date < b.Date ? -1 : 1)) },
    targetchanges: { label: 'Daily target exceptions', filters: ['officer'], cols: ['ExceptionID', 'Officer', 'FromDate@', 'ToDate@', 'OriginalTarget#', 'Target#', 'Reason', 'Status', 'CreatedBy', 'DecidedBy', 'Comment'], rows: (f, ctx) => targetChanges_(ctx).filter(x => has(x.Officer, f.officer)) },
    cases: { label: 'Merchant complaints and issues', filters: ['from', 'to', 'branch', 'officer', 'caseCategory', 'caseStatus', 'caseChannel', 'segment'], cols: ['CaseID', 'ReportedDate@', 'Channel', 'MerchantID', 'DBAName', 'BranchCode', 'Category', 'SubType', 'Severity', 'Description', 'Identifier', 'AssignedTo', 'EscalationLevel#', 'DueDate@', 'Overdue', 'Status', 'DaysOpen#', 'Resolution'], rows: (f, ctx) => caseRows_(ctx, Object.assign({}, f, { category: f.caseCategory, status: f.caseStatus, channel: f.caseChannel })) },
    competitors: { label: 'Competitor activity', filters: ['from', 'to', 'branch', 'officer', 'offerType', 'confidence', 'segment'], cols: ['RecordID', 'ObservedDate@', 'Competitor', 'OfferType', 'Offer', 'Details', 'Source', 'Confidence', 'ReviewedBy', 'StartDate@', 'EndDate@', 'Impact', 'BranchCode', 'MerchantID', 'CreatedBy'], rows: (f, ctx) => competitorRows_(ctx, f) },
    telegram: { label: 'Telegram records', filters: ['from', 'to', 'branch', 'officer', 'telegramType'], cols: ['RecordID', 'MessageDate@', 'GroupName', 'RecordType', 'Message', 'MerchantID', 'AssignedTo', 'Status', 'CreatedBy', 'ReviewedBy', 'LinkedType', 'LinkedID', 'Comment'], rows: (f, ctx) => telegramRows_(ctx, Object.assign({}, f, { recordType: f.telegramType })) },
    overdue: { label: 'Overdue follow-ups', filters: ['branch', 'officer'], cols: ['Type', 'Reference', 'Merchant', 'Branch', 'Officer', 'DueDate@', 'DaysLate#'], rows: (f, ctx) => overdueRows_(ctx, f) },
    deployments: { label: 'KHQR deployment', filters: ['from', 'to', 'branch', 'officer', 'deployStatus'], cols: ['DeploymentID', 'MerchantID', 'DBAName', 'BranchCode', 'Officer', 'DeployDate@', 'DeployType', 'StickerQty#', 'StandeeQty#', 'Currency', 'RequestID', 'NonStockNote', 'Status', 'VerifiedBy'], rows: (f, ctx) => deploymentRows_(ctx, Object.assign({}, f, { status: f.deployStatus })) },
    targets: { label: 'KHQR target vs actual', filters: ['from', 'to', 'branch', 'officer'], cols: ['Period', 'BranchCode', 'Officer', 'NewTarget#', 'NewActual#', 'ReplacementTarget#', 'ReplacementActual#'], rows: (f, ctx) => targetRows_(ctx, f) },
    reviews: { label: 'Merchant reviews and terminations', perm: 'lifecycle.view', filters: ['from', 'to', 'branch', 'officer', 'reviewTrigger', 'reviewStage'], cols: ['ReviewID', 'OpenedDate@', 'MerchantID', 'DBAName', 'BranchCode', 'Trigger', 'Stage', 'Officer', 'LastTransactionDate@', 'DueDate@', 'Overdue', 'Recommendation', 'NoticeDate@', 'EffectiveDate@', 'Outcome', 'Outstanding'], rows: (f, ctx) => reviewRows_(ctx, Object.assign({}, f, { trigger: f.reviewTrigger, stage: f.reviewStage })) },
    activity: { label: 'Merchant transaction activity', perm: 'lifecycle.view', filters: ['branch', 'officer'], cols: ['MerchantID', 'DBAName', 'BranchCode', 'AssignedOfficer', 'Status', 'LastTransactionDate@', 'DaysInactive#', 'Activity', 'ActivityAsOf@'], rows: (f, ctx) => activityRows_(ctx, f).sort((a, b) => (b.DaysInactive || 0) - (a.DaysInactive || 0)) },
    refunds: { label: 'Refund requests', perm: 'payment.view', filters: ['from', 'to', 'branch', 'scheme', 'refundStatus'], cols: ['RefundID', 'RequestedDate@', 'MerchantID', 'DBAName', 'Scheme', 'TransactionRef', 'TransactionDate@', 'Currency', 'OriginalAmount#', 'RefundAmount#', 'Reason', 'Status', 'DueDate@', 'Overdue', 'DaysTaken#', 'ProcessedDate@', 'ProcessReference'], rows: (f, ctx) => refundRows_(ctx, Object.assign({}, f, { status: f.refundStatus })) },
    disputes: { label: 'Disputes and chargebacks', perm: 'payment.view', filters: ['from', 'to', 'branch', 'scheme', 'disputeType', 'disputeStatus'], cols: ['DisputeID', 'ReceivedDate@', 'MerchantID', 'DBAName', 'Scheme', 'DisputeType', 'SchemeCaseRef', 'TransactionRef', 'Currency', 'Amount#', 'ResponseDue@', 'Deadline', 'ResponseDate@', 'Late', 'Status', 'Outcome', 'RecoveredAmount#', 'LossAmount#', 'Fees#', 'Liability'], rows: (f, ctx) => disputeRows_(ctx, Object.assign({}, f, { status: f.disputeStatus })) },
    paymentrecon: { label: 'Refund and dispute reconciliation', perm: 'payment.view', filters: ['from', 'to', 'branch', 'scheme'], cols: ['Type', 'Reference', 'ClosedDate@', 'MerchantID', 'Scheme', 'Currency', 'Expected#', 'SettledAmount#', 'Difference#', 'Reconciliation', 'SettlementRef', 'ReconciledBy'], rows: (f, ctx) => paymentReconRows_(ctx, f) },
    versions: { label: 'SmartPOS installed versions', perm: 'app.view', filters: ['branch', 'versionState'], cols: ['Identifier', 'Model', 'MerchantID', 'DBAName', 'BranchCode', 'AppName', 'Installed', 'Latest', 'State', 'UpdatedDate@'], rows: (f, ctx) => versionRows_(ctx, { branch: f.branch, state: f.versionState }) },
    appupdates: { label: 'SmartPOS update results', perm: 'app.view', filters: ['from', 'to', 'branch'], cols: ['BatchID', 'PlannedDate@', 'BatchType', 'AppName', 'Identifier', 'MerchantID', 'BranchCode', 'FromVersion', 'ToVersion', 'Status', 'Attempts#', 'Error'], rows: (f, ctx) => updateRows_(ctx, f) },
    reconciliation: { label: 'Stock reconciliation', filters: ['location', 'item'], cols: ['ItemCode', 'LocationCode', 'OnHand#', 'LedgerOnHand#', 'Reserved#', 'RequestReserved#', 'Quarantine#', 'LedgerQuarantine#', 'InTransit#', 'LedgerInTransit#', 'Assets', 'Batches', 'Result'], rows: (f, ctx) => reconcile_(ctx).filter(r => has(r.LocationCode, f.location) && has(r.ItemCode, f.item)) },
    counts: { label: 'Physical count variance', filters: ['from', 'to', 'location', 'item'], cols: ['DocID', 'DocDate@', 'LocationCode', 'ItemCode', 'BatchNo', 'SystemQty#', 'CountedQty#', 'Variance#', 'CountedBy'], rows: (f, ctx) => newest_(Db_.all('StockDocLines')).map(l => ({ l: l, d: Db_.get('StockDocs', l.DocID) })).filter(x => x.d.DocType === 'COUNT' && canLocation_(ctx, x.d.LocationCode) && day(x.d.DocDate, f) && has(x.d.LocationCode, f.location) && has(x.l.ItemCode, f.item)).map(x => ({ DocID: x.d.DocID, DocDate: x.d.DocDate, LocationCode: x.d.LocationCode, ItemCode: x.l.ItemCode, BatchNo: x.l.BatchNo, SystemQty: x.l.BeforeQty, CountedQty: x.l.AfterQty, Variance: x.l.AfterQty - x.l.BeforeQty, CountedBy: x.d.CreatedBy })) },
    exceptions: { label: 'Exceptions', filters: ['from', 'to', 'location'], cols: ['ExceptionID', 'Date@', 'Type', 'RefID', 'ItemCode', 'LocationCode', 'Qty#', 'Description', 'Status', 'Resolution', 'ResolvedBy'], rows: (f, ctx) => newest_(Db_.all('Exceptions')).map(x => Object.assign({ Date: localDate_(x.CreatedAt) }, x)).filter(x => (!x.LocationCode || canLocation_(ctx, x.LocationCode)) && day(x.Date, f) && has(x.LocationCode, f.location)) },
    integration: { label: 'Excel integration monitor', perm: 'integration.manage', filters: ['from', 'to'], cols: ['JobID', 'Date@', 'TableName', 'Status', 'Attempts#', 'RowsSource#', 'RowsAdded#', 'RowsUpdated#', 'RowsUnchanged#', 'RowsPending#', 'RowsUnknown#', 'Error', 'Trigger'], rows: f => newest_(Db_.all('Jobs')).map(j => Object.assign({ Date: localDate_(j.CreatedAt) }, j)).filter(j => day(j.Date, f)) },
    imports: { label: 'Import results', perm: 'import.approve', filters: ['from', 'to'], cols: ['BatchID', 'Date@', 'ImportType', 'Source', 'Status', 'TotalRows#', 'ValidRows#', 'RejectedRows#', 'CreatedBy', 'ApprovedBy'], rows: f => newest_(Db_.all('ImportBatches')).map(j => Object.assign({ Date: localDate_(j.CreatedAt) }, j)).filter(j => day(j.Date, f)) },
    audit: { label: 'Audit log', perm: 'audit.view', filters: ['from', 'to', 'user'], cols: ['At', 'User', 'Action', 'EntityType', 'EntityID', 'Result', 'Before', 'After'], rows: f => newest_(Db_.all('AuditLog')).filter(a => day(localDate_(a.At), f) && has(plainEmail_(a.User), f.user)) }
  };
}

function targetRows_(ctx, f) {
  Db_.load(['Targets', 'Deployments', 'Merchants', 'Users']);
  const done = deploymentRows_(ctx, { status: 'VERIFIED' });
  return newest_(Db_.all('Targets')).filter(t => (!f.from || t.Period >= f.from.slice(0, 7)) && (!f.to || t.Period <= f.to.slice(0, 7)) && (!f.branch || t.BranchCode === f.branch) && (!f.officer || t.Officer === f.officer) &&
    (ctx.scope === 'ALL' || (ctx.scope === 'OWN' ? t.Officer === ctx.email : ctx.branches.indexOf(t.BranchCode) >= 0))).map(t => {
    const mine = done.filter(d => d.DeployDate.slice(0, 7) === t.Period && (!t.BranchCode || d.BranchCode === t.BranchCode) && (!t.Officer || d.Officer === t.Officer));
    return Object.assign({}, t, { NewActual: mine.filter(d => d.DeployType === 'NEW').length, ReplacementActual: mine.filter(d => d.DeployType === 'REPLACEMENT').length });
  });
}

function report_(p, ctx) {
  const r = Object.prototype.hasOwnProperty.call(reports_(), p.id) ? reports_()[p.id] : null;
  check_(r, 'Unknown report.');
  if (r.perm && !ctx.perms[r.perm]) throw appError_('DENIED', 'You do not have access to this report.');
  const f = p.filters || {};
  return { def: r, cols: xcols_(r.cols), rows: r.rows(f, ctx) };
}

function dashboard_(f, ctx) {
  Db_.load(['Items', 'Locations', 'Balances', 'Requests', 'Merchants', 'Users', 'Visits', 'Deployments', 'Targets', 'Exceptions', 'StockDocs', 'ImportBatches', 'Roles', 'Settings', 'TargetExceptions', 'Cases', 'Telegram', 'TelegramGroups', 'Reviews', 'Refunds', 'Disputes', 'Releases', 'AppBatches', 'BatchTerminals']);
  const p = ctx.perms, today = today_(), from = f.from || today.slice(0, 8) + '01', to = f.to || today, range = { from: from, to: to };
  const out = { from: from, to: to };
  if (p['stock.view']) {
    const rows = stockRows_(ctx, f);
    out.stock = { onHand: sum_(rows, 'OnHand'), reserved: sum_(rows, 'Reserved'), available: sum_(rows, 'Available'), inTransit: sum_(rows, 'InTransit'), quarantine: sum_(rows, 'Quarantine') };
    const by = group_(rows, 'ItemCode');
    out.byItem = Object.keys(by).map(k => ({ label: by[k][0].ItemName || k, available: Math.max(sum_(by[k], 'Available'), 0), reserved: sum_(by[k], 'Reserved') })).filter(x => x.available + x.reserved).sort((a, b) => b.available + b.reserved - a.available - a.reserved).slice(0, 8);
    out.low = lowStock_(stockRows_(ctx, { location: f.location, branch: f.branch })).filter(l => (!f.category || l.Category === f.category) && (!f.item || l.ItemCode === f.item)).slice(0, 8);
  }
  const reqs = Db_.all('Requests').filter(r => canRecord_(ctx, r.Requester, r.MerchantID)), status = s => reqs.filter(r => r.Status === s).length;
  const todo = [], add = (n, label, page, q) => { if (n) todo.push({ n: n, label: label, page: page, q: q }); };
  if (p['request.review']) add(status('Submitted'), 'requests to review', 'requests', { queue: 'review' });
  if (p['request.approve']) add(status('Pending Approval'), 'requests to approve', 'requests', { queue: 'approve' });
  if (p['stock.issue']) add(reqs.filter(r => OPEN_ISSUE_.indexOf(r.Status) >= 0).length, 'requests to issue', 'requests', { queue: 'issue' });
  const docs = Db_.all('StockDocs'), docN = (t, s) => docs.filter(d => d.DocType === t && d.Status === s && canLocation_(ctx, d.ToLocation || d.LocationCode)).length;
  if (p['receipt.verify']) add(docN('RECEIPT', 'PENDING'), 'receipts to verify', 'receipts', { status: 'PENDING' });
  if (p['return.inspect']) add(docN('RETURN', 'PENDING'), 'returns to inspect', 'returns', { status: 'PENDING' });
  if (p['adjust.approve']) add(docN('ADJUST', 'PENDING'), 'adjustments to approve', 'adjustments', { status: 'PENDING' });
  if (p['stock.transfer']) add(docN('TRANSFER', 'IN TRANSIT'), 'transfers to receive', 'transfers', { status: 'IN TRANSIT' });
  if (p['import.approve']) add(Db_.all('ImportBatches').filter(b => b.Status === 'PENDING APPROVAL').length, 'imports to approve', 'imports', {});
  if (p['exception.resolve']) add(Db_.all('Exceptions').filter(x => x.Status === 'OPEN' && (!x.LocationCode || canLocation_(ctx, x.LocationCode))).length, 'open exceptions', 'exceptions', { status: 'OPEN' });
  add(docs.filter(d => d.DocType === 'ISSUE' && d.Status === 'ISSUED' && Db_.get('Requests', d.RequestID).Requester === ctx.email).length, 'deliveries to confirm', 'requests', { queue: 'mine' });
  if (p['merchant.view']) {
    const ms = merchantRows_(ctx, { branch: f.branch, officer: f.officer, status: f.merchantStatus, khqr: f.khqrStatus }), ids = {};
    ms.forEach(m => { ids[m.MerchantID] = true; });
    const filtered = f.merchantStatus || f.khqrStatus, inSet = r => !filtered || ids[r.MerchantID];
    out.merchants = { total: ms.length, active: ms.filter(m => m.Status === 'ACTIVE').length, deployed: ms.filter(m => m.KHQRStatus === 'DEPLOYED').length, due: ms.filter(m => m.KHQRStatus === 'REPLACEMENT DUE').length };
    const vs = visitRows_(ctx, Object.assign({ branch: f.branch, officer: f.officer }, range)).filter(inSet), overdue = visitRows_(ctx, { branch: f.branch, officer: f.officer, status: 'OVERDUE' }).filter(inSet);
    out.visits = { planned: vs.filter(v => v.Status !== 'CANCELLED').length, completed: vs.filter(visitRule_()).length, overdue: overdue.length };
    if (p['visit.record'] || p['visit.plan']) add(overdue.length, 'overdue visits', 'visits', { status: 'OVERDUE' });
    if (p['deploy.verify']) add(deploymentRows_(ctx, { status: 'PENDING' }).length, 'deployments to verify', 'deployments', { status: 'PENDING' });
    const ds = deploymentRows_(ctx, Object.assign({ branch: f.branch, officer: f.officer, status: 'VERIFIED' }, range)).filter(inSet), ts = targetRows_(ctx, { from: from, to: to, branch: f.branch, officer: f.officer });
    out.khqr = { stickers: sum_(ds, 'StickerQty'), standees: sum_(ds, 'StandeeQty'), rows: [{ label: 'New deployment', actual: ds.filter(d => d.DeployType === 'NEW').length, target: sum_(ts, 'NewTarget') }, { label: 'Replacement', actual: ds.filter(d => d.DeployType === 'REPLACEMENT').length, target: sum_(ts, 'ReplacementTarget') }] };
  }
  if (p['visit.verify']) add(visitRows_(ctx, { verify: 'PENDING' }).filter(v => v.Officer !== ctx.email).length, 'visits to verify', 'visits', { verify: 'PENDING' });
  if (p['visit.plan']) add(visitRows_(ctx, { status: 'CANCEL REQUESTED' }).filter(v => plainEmail_(v.CancelBy) !== ctx.email).length, 'visit cancellations to approve', 'visits', { status: 'CANCEL REQUESTED' });
  if (p['schedule.approve']) add(targetChanges_(ctx).filter(x => x.Status === 'PENDING').length, 'target changes to approve', 'schedule', {});
  if (p['case.create'] || p['case.manage']) {
    const cs = caseRows_(ctx, {});
    add(cs.filter(c => c.AssignedTo === ctx.email && OPEN_CASE_.indexOf(c.Status) >= 0).length, 'cases assigned to you', 'cases', { mine: true });
    if (p['case.manage']) { add(cs.filter(c => c.Overdue).length, 'overdue cases', 'cases', { status: 'OVERDUE' }); add(cs.filter(c => c.Status === 'RESOLVED').length, 'resolved cases to close', 'cases', { status: 'RESOLVED' }); }
  }
  if (p['telegram.review']) add(telegramRows_(ctx, { status: 'TO REVIEW' }).filter(r => plainEmail_(r.CreatedBy) !== ctx.email).length, 'Telegram records to review', 'telegram', { status: 'TO REVIEW' });
  if (p['competitor.review']) add(competitorRows_(ctx, { toReview: true }).length, 'competitor records to verify', 'competitors', { toReview: true });
  if (p['telegram.capture']) add(telegramRows_(ctx, { status: 'NEW' }).length, 'Telegram records to act on', 'telegram', { status: 'NEW' });
  if (p['lifecycle.view']) add(reviewRows_(ctx, { mine: true }).length, 'merchant reviews to act on', 'reviews', { mine: true });
  if (seesPayments_(ctx)) {
    const rf = refundRows_(ctx, { status: 'OPEN' }), n = s => rf.filter(r => r.Status === s).length;
    if (p['refund.verify']) add(n('SUBMITTED'), 'refunds to verify', 'refunds', { status: 'SUBMITTED' });
    if (p['refund.approve']) add(n('VERIFIED'), 'refunds to approve', 'refunds', { status: 'VERIFIED' });
    if (p['refund.process']) add(n('APPROVED') + n('PROCESSING'), 'approved refunds to process', 'refunds', { status: 'APPROVED' });
    if (p['dispute.manage']) add(disputeRows_(ctx, {}).filter(d => d.Deadline).length, 'dispute responses due', 'disputes', {});
    if (p['payment.reconcile']) { add(refundRows_(ctx, { status: 'UNRECONCILED' }).length, 'refunds to reconcile', 'refunds', { status: 'UNRECONCILED' }); add(disputeRows_(ctx, { status: 'UNRECONCILED' }).length, 'disputes to reconcile', 'disputes', { status: 'UNRECONCILED' }); }
  }
  if (p['app.test']) add(Db_.all('Releases').filter(r => r.Status === 'UAT').length, 'SmartPOS releases to test', 'releases', { status: 'UAT' });
  if (p['app.approve']) add(Db_.all('Releases').filter(r => r.Status === 'PILOT' && batchRows_({ release: r.ReleaseID }).some(b => b.BatchType === 'PILOT' && b.Status === 'COMPLETED')).length, 'SmartPOS releases to approve', 'releases', { status: 'PILOT' });
  out.requests = ['Submitted', 'Pending Approval', 'Approved', 'Partially Approved', 'Partially Issued', 'Issued', 'Received', 'Completed', 'Rejected'].map(s => ({ label: s, n: reqs.filter(r => r.Status === s && inRange_(r.RequestDate, range)).length })).filter(x => x.n);
  out.todo = todo;
  return out;
}

function reportRoutes_() {
  return {
    'dashboard.get': { fn: dashboard_ },
    'report.menu': { perm: 'report.view', fn: (p, ctx) => Object.keys(reports_()).filter(k => !reports_()[k].perm || ctx.perms[reports_()[k].perm]).map(k => ({ id: k, label: reports_()[k].label, filters: reports_()[k].filters })) },
    'report.run': { perm: 'report.view', fn: (p, ctx) => {
      const r = report_(p, ctx), size = 100, page = Number(p.page) || 0, totals = {};
      if (['stock', 'movement', 'requests', 'deployments', 'targets', 'counts', 'daily'].indexOf(p.id) >= 0) r.cols.filter(c => c.type === 'number' && c.h !== 'BalanceAfter').forEach(c => { totals[c.h] = sum_(r.rows, c.h); });
      return { label: r.def.label, cols: r.cols, total: r.rows.length, page: page, size: size, totals: totals, rows: r.rows.slice(page * size, (page + 1) * size).map(x => r.cols.map(c => x[c.h] === undefined ? '' : x[c.h])) };
    } },
    'report.export': { perm: 'export.run', fn: (p, ctx) => {
      if (!ctx.perms['report.view']) throw appError_('DENIED', 'You do not have access to reports.');
      const r = report_(p, ctx), name = p.id + '_' + today_();
      check_(r.rows.length <= 20000, 'This export has ' + r.rows.length + ' rows. Narrow the filters to 20,000 rows or fewer.');
      const rows = r.rows.map(x => r.cols.map(c => x[c.h] === undefined ? '' : x[c.h]));
      withTxn_(() => audit_('report.export', 'REPORT', p.id, null, { format: p.format, rows: rows.length, filters: p.filters }));
      if (p.format === 'csv') {
        // Text that Excel would run as a formula is prefixed with an apostrophe.
        const cell = v => { let s = String(v); if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
        const text = '\uFEFF' + [r.cols.map(c => c.h)].concat(rows).map(x => x.map(cell).join(',')).join('\r\n');
        return file_(Utilities.newBlob(text, 'text/csv', name + '.csv'));
      }
      return file_(writeXlsx_(name + '.xlsx', [{ name: r.def.label, table: 'tbl_' + p.id, cols: r.cols, rows: rows }]));
    } }
  };
}
