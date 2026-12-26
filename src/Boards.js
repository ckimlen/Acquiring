/** Six operations dashboards. Amounts are always kept apart by currency. */

const BOARDS_ = {
  termination: { label: 'Inactivity and termination', perm: ['lifecycle.manage', 'risk.review', 'lifecycle.approve', 'insight.view'] },
  risk: { label: 'Complaints and risk', perm: ['case.manage', 'risk.review', 'insight.view'] },
  refunds: { label: 'Refund requests', perm: ['refund.verify', 'refund.approve', 'refund.process', 'payment.reconcile', 'payment.view', 'insight.view'] },
  disputes: { label: 'Card and QR disputes', perm: ['dispute.manage', 'payment.reconcile', 'payment.view', 'insight.view'] },
  versions: { label: 'SmartPOS versions', perm: ['app.view', 'app.manage', 'app.test', 'app.approve', 'insight.view'] },
  updates: { label: 'SmartPOS update success', perm: ['app.view', 'app.manage', 'app.test', 'app.approve', 'insight.view'] }
};
function count_(rows, key) { return tally_(rows, key).map(x => ({ label: x.label, n: x.n })); }
function money_(rows, fields) { return tally_(rows, 'Currency').map(x => { const o = { label: x.label, n: x.n }; Object.keys(fields).forEach(k => { o[k] = round2_(sum_(x.rows, fields[k])); }); return o; }); }
function avg_(rows, f) { return rows.length ? Math.round(sum_(rows, f) / rows.length * 10) / 10 : ''; }

function board_(p, ctx) {
  const def = Object.prototype.hasOwnProperty.call(BOARDS_, p.board) ? BOARDS_[p.board] : null;
  check_(def, 'Unknown dashboard.');
  if (!def.perm.some(x => ctx.perms[x])) throw appError_('DENIED', 'You do not have access to this dashboard.');
  const today = today_(), f = { from: date_(p.from, 'From date') || today.slice(0, 5) + '01-01', to: date_(p.to, 'To date') || today, branch: p.branch }, scope = { branch: p.branch };
  Db_.load(['Users', 'Settings', 'Merchants']);
  return Object.assign({ from: f.from, to: f.to }, {
    termination: () => {
      const act = activityRows_(ctx, scope), n = s => act.filter(m => m.Activity === s).length, all = reviewRows_(ctx, scope), open = all.filter(r => r.Stage !== 'CLOSED'), closed = all.filter(r => r.ClosedAt && inRange_(localDate_(r.ClosedAt), f));
      return { kpi: [['No transactions 3-6 months', n('No transactions 3-6 months'), 'Merchants not terminated'], ['No transactions over 6 months', n('No transactions over 6 months'), 'Merchants not terminated'], ['Never transacted', n('Never transacted'), 'Review by hand'], ['No usable activity data', n('No activity data') + n('Activity data too old'), 'Cannot be checked'], ['Open reviews', open.length, open.filter(r => r.Overdue).length + ' overdue'], ['Terminated', closed.filter(r => r.Outcome === 'TERMINATED').length, closed.filter(r => r.Outcome === 'RETAINED').length + ' kept after review']],
        stages: count_(open, 'Stage'), triggers: count_(all.filter(r => inRange_(r.OpenedDate, f)), 'Trigger'), overdue: open.filter(r => r.Overdue || r.Stage === 'TERMINATION').sort((a, b) => a.DueDate < b.DueDate ? -1 : 1).slice(0, 15).map(r => pick_(r, ['ReviewID', 'DBAName', 'Trigger', 'Stage', 'DueDate', 'Overdue'])) };
    },
    risk: () => {
      const cases = caseRows_(ctx, f), open = cases.filter(c => OPEN_CASE_.indexOf(c.Status) >= 0), rev = reviewRows_(ctx, f).filter(r => /SUSPICIOUS|FRAUD/.test(r.Trigger)), dis = disputeRows_(ctx, f), ref = refundRows_(ctx, f), by = {};
      const add = (rows, k) => rows.forEach(r => { const m = by[r.MerchantID] = by[r.MerchantID] || { MerchantID: r.MerchantID, DBAName: r.DBAName, Cases: 0, Disputes: 0, Refunds: 0, RiskReviews: 0, Total: 0 }; m[k]++; m.Total++; });
      add(cases, 'Cases'); add(dis, 'Disputes'); add(ref, 'Refunds'); add(rev, 'RiskReviews');
      const list = Object.keys(by).map(k => by[k]).sort((a, b) => b.RiskReviews - a.RiskReviews || b.Total - a.Total);
      return { kpi: [['Open cases', open.length, cases.length + ' reported'], ['Overdue cases', open.filter(c => c.Overdue).length, 'Past their due date'], ['Critical or high priority', open.filter(c => c.Severity === 'CRITICAL' || c.Severity === 'HIGH').length, 'Still open'], ['Escalated', open.filter(c => c.EscalationLevel).length, 'Still open'], ['Open risk reviews', rev.filter(r => r.Stage !== 'CLOSED').length, 'That you may see'], ['Merchants with 3 or more records', list.filter(m => m.Total >= 3).length, 'Cases, disputes, refunds, reviews']],
        categories: count_(cases, 'Category'), severity: count_(open, 'Severity'), merchants: list.slice(0, 15) };
    },
    refunds: () => {
      const r = refundRows_(ctx, f), open = r.filter(x => OPEN_REFUND_.indexOf(x.Status) >= 0), done = r.filter(x => x.Status === 'COMPLETED');
      return { kpi: [['Refund requests', r.length, 'In this period'], ['In progress', open.length, open.filter(x => x.Overdue).length + ' overdue'], ['Completed', done.length, done.length ? avg_(done, 'DaysTaken') + ' days on average' : ''], ['Rejected or failed', r.filter(x => x.Status === 'REJECTED' || x.Status === 'FAILED').length, 'In this period'], ['Not reconciled', done.filter(x => x.Reconciliation !== 'MATCHED').length, 'Completed refunds']],
        status: count_(r, 'Status'), schemes: count_(r, 'Scheme'), reasons: count_(r, 'Reason'), money: money_(r, { requested: 'RefundAmount', completed: x => x.Status === 'COMPLETED' ? x.RefundAmount : 0, open: x => OPEN_REFUND_.indexOf(x.Status) >= 0 ? x.RefundAmount : 0, unmatched: x => x.Status === 'COMPLETED' && x.Reconciliation !== 'MATCHED' ? x.RefundAmount : 0 }) };
    },
    disputes: () => {
      const d = disputeRows_(ctx, f), live = d.filter(x => x.Status !== 'CLOSED'), done = d.filter(x => x.Status === 'CLOSED'), won = done.filter(x => x.Outcome === 'WON').length, fought = done.filter(x => x.Outcome !== 'WITHDRAWN' && x.Outcome !== 'ACCEPTED').length;
      return { kpi: [['Open disputes', live.length, d.length + ' received'], ['Reply overdue', live.filter(x => x.Deadline === 'Overdue').length, 'Past the scheme deadline'], ['Reply due soon', live.filter(x => x.Deadline === 'Due soon').length, 'Within ' + setting_('DISPUTE_WARN_DAYS') + ' days'], ['Win rate', fought ? Math.round(won / fought * 100) + '%' : 'No data', won + ' of ' + fought + ' contested'], ['Sent late', d.filter(x => x.Late).length, 'Responses'], ['Not reconciled', done.filter(x => x.Reconciliation !== 'MATCHED').length, 'Closed disputes']],
        schemes: count_(d, 'Scheme'), types: count_(d, 'DisputeType'), money: money_(d, { disputed: 'Amount', recovered: 'RecoveredAmount', merchant: x => x.Liability === 'MERCHANT' ? x.LossAmount : 0, bank: x => x.Liability === 'BANK' ? x.LossAmount : 0, fees: 'Fees' }), due: live.filter(x => x.Deadline).sort((a, b) => a.ResponseDue < b.ResponseDue ? -1 : 1).slice(0, 15).map(x => pick_(x, ['DisputeID', 'DBAName', 'Scheme', 'DisputeType', 'ResponseDue', 'Deadline'])) };
    },
    versions: () => {
      const v = versionRows_(ctx, scope), n = s => v.filter(x => x.State === s).length;
      return { kpi: [['Terminals tracked', Object.keys(group_(v, 'Identifier')).length, 'Deployed, supported models'], ['On the latest version', n('CURRENT'), v.length ? Math.round(n('CURRENT') / v.length * 100) + '% of installations' : ''], ['Outdated', n('OUTDATED'), 'An approved update exists'], ['Version unknown', n('UNKNOWN'), 'Import from the terminal system']],
        installed: count_(v.map(x => ({ k: x.AppName + ' ' + x.Installed })), 'k'), models: tally_(v, 'Model').map(x => ({ label: x.label, n: x.n, current: x.rows.filter(r => r.State === 'CURRENT').length, outdated: x.rows.filter(r => r.State === 'OUTDATED').length, unknown: x.rows.filter(r => r.State === 'UNKNOWN').length })) };
    },
    updates: () => {
      const b = batchRows_(f), ids = {}; b.forEach(x => { ids[x.BatchID] = x; });
      const l = updateRows_(ctx, f), ok = l.filter(x => x.Status === 'SUCCESS').length, bad = l.filter(x => x.Status === 'FAILED').length;
      const rel = tally_(l.map(x => ({ k: ids[x.BatchID].AppName + ' ' + x.ToVersion + (ids[x.BatchID].BatchType === 'ROLLBACK' ? ' (rollback)' : ''), s: x.Status })), 'k').map(x => { const s = x.rows.filter(r => r.s === 'SUCCESS').length, e = x.rows.filter(r => r.s === 'FAILED').length; return { label: x.label, n: x.n, success: s, failed: e, pending: x.rows.filter(r => r.s === 'PENDING').length, pct: s + e ? Math.round(s / (s + e) * 1000) / 10 : '' }; });
      return { kpi: [['Success rate', ok + bad ? Math.round(ok / (ok + bad) * 1000) / 10 + '%' : 'No data', ok + ' of ' + (ok + bad) + ' with a result'], ['Failed', bad, 'Need a retry'], ['Waiting for a result', l.filter(x => x.Status === 'PENDING').length, 'Terminals'], ['Batches', b.length, b.filter(x => LIVE_BATCH_.indexOf(x.Status) >= 0).length + ' open'], ['Rollbacks', b.filter(x => x.BatchType === 'ROLLBACK').length, 'In this period']],
        releases: rel, errors: count_(l.filter(x => x.Status === 'FAILED'), 'Error').slice(0, 10), batches: b.slice(0, 15).map(x => pick_(x, ['BatchID', 'AppName', 'Version', 'BatchType', 'PlannedDate', 'Status', 'Total', 'Success', 'Failed', 'Pending', 'SuccessPct'])) };
    }
  }[p.board]());
}

/** Daily: open inactivity reviews and remind people about late work, one message each. */
function operationsAlerts_() {
  const today = today_(), all = { scope: 'ALL', email: '', branches: [], perms: { 'risk.review': true } };
  scanInactive_();
  reviewRows_(all, { stage: 'OVERDUE' }).forEach(r => { const x = Db_.get('Reviews', r.ReviewID); if (daysBetween_(r.DueDate, today) % 7 === 1) tellReview_(x, Db_.get('Merchants', x.MerchantID)); });
  const refunds = refundRows_(all, { status: 'OVERDUE' }), step = { SUBMITTED: 'refund.verify', VERIFIED: 'refund.approve', APPROVED: 'refund.process', PROCESSING: 'refund.process' }, g = group_(refunds, 'Status');
  Object.keys(g).forEach(s => notify_(usersWith_(step[s]), 'REFUND', g[s].length + ' ' + s.toLowerCase() + ' refund(s) are overdue', 'REFUND', ''));
  const late = disputeRows_(all, { status: 'OVERDUE' }).concat(disputeRows_(all, { status: 'DUE SOON' })), own = group_(late, 'AssignedTo');
  Object.keys(own).forEach(e => notify_(e || usersWith_('dispute.manage'), 'DISPUTE', own[e].length + ' dispute response(s) are due soon or overdue', 'DISPUTE', ''));
}

function boardRoutes_() {
  return {
    'board.menu': { fn: (p, ctx) => Object.keys(BOARDS_).filter(k => BOARDS_[k].perm.some(x => ctx.perms[x])).map(k => ({ id: k, label: BOARDS_[k].label })) },
    'board.get': { fn: board_ }
  };
}
