/**
 * ABC Bank - Acquiring Stock & Merchant Management System
 * Schema, roles and default settings.
 *
 * SCHEMA_: table -> { id: fixed sheetId, cols: [...] }. The first column is the primary key.
 * Column suffix '#' = number, '?' = boolean. Rows are read by position: add columns to a released
 * table only at the end of `extra` (stored after the audit columns), never reuse a sheet id, and
 * raise SCHEMA_VERSION_ so upgrade_() in Setup.js updates live databases.
 */
const SCHEMA_VERSION_ = 4;
const AUDIT_COLS_ = ['CreatedAt', 'CreatedBy', 'UpdatedAt', 'UpdatedBy'];

const SCHEMA_ = {
  Users: { id: 101, stamp: true, cols: ['Email', 'Name', 'Role', 'Scope', 'Branches', 'Locations', 'Active?'] },
  Roles: { id: 102, cols: ['Role', 'Name', 'Permissions'] },
  Settings: { id: 103, cols: ['Key', 'Value'] },
  Counters: { id: 104, cols: ['Key', 'Value#'] },
  Lookups: { id: 105, stamp: true, cols: ['LookupID', 'Type', 'Code', 'Name', 'Active?'] },
  Items: { id: 106, stamp: true, cols: ['ItemCode', 'ItemName', 'Category', 'UOM', 'TrackingType', 'MinLevel#', 'Description', 'KHQRMaterial', 'Active?'] },
  Locations: { id: 107, stamp: true, cols: ['LocationCode', 'LocationName', 'Type', 'BranchCode', 'Custodian', 'Active?'] },
  Assets: { id: 108, stamp: true, cols: ['AssetID', 'AssetType', 'ItemCode', 'Identifier', 'IMEI', 'MobileNo', 'Operator', 'Model', 'Condition', 'Warranty', 'Status', 'LocationCode', 'Custodian', 'MerchantID', 'LinkedAssetID', 'LastReference'] },
  Balances: { id: 109, cols: ['BalanceID', 'ItemCode', 'LocationCode', 'OnHand#', 'Reserved#', 'Quarantine#', 'InTransit#'] },
  Batches: { id: 110, cols: ['BatchKey', 'ItemCode', 'LocationCode', 'BatchNo', 'Quantity#'] },
  Ledger: { id: 111, cols: ['TransactionID', 'Timestamp', 'Date', 'Type', 'ItemCode', 'LocationCode', 'Bucket', 'QtyIn#', 'QtyOut#', 'BalanceAfter#', 'Identifiers', 'BatchNo', 'RefType', 'ReferenceID', 'ReasonCode', 'User', 'Remarks'] },
  Requests: { id: 112, stamp: true, cols: ['RequestID', 'RequestDate', 'Requester', 'MerchantID', 'VisitID', 'SiteLocation', 'Purpose', 'RequiredDate', 'Remarks', 'Status', 'ReviewedBy', 'ApprovedBy', 'ApprovedAt', 'CloseReason'] },
  RequestLines: { id: 113, cols: ['LineID', 'RequestID', 'ItemCode', 'LocationCode', 'QtyRequested#', 'QtyApproved#', 'QtyReserved#', 'QtyIssued#', 'QtyReceived#', 'QtyDamaged#', 'QtyReturned#', 'QtyDeployed#', 'QtyClosed#'] },
  Approvals: { id: 114, cols: ['ApprovalID', 'RefType', 'RefID', 'Step', 'Decision', 'By', 'At', 'Comments'] },
  StockDocs: { id: 115, stamp: true, cols: ['DocID', 'DocType', 'DocDate', 'Status', 'LocationCode', 'ToLocation', 'Source', 'DocReference', 'RequestID', 'MerchantID', 'SubType', 'ReasonCode', 'Remarks', 'ApprovedBy', 'ApprovedAt', 'ApprovalComment'] },
  StockDocLines: { id: 116, cols: ['LineID', 'DocID', 'ItemCode', 'Qty#', 'BatchNo', 'Details', 'Condition', 'Decision', 'QtyReceived#', 'QtyDamaged#', 'BeforeQty#', 'AfterQty#', 'Remarks', 'QtyWrittenOff#'] },
  Exceptions: { id: 117, stamp: true, cols: ['ExceptionID', 'RefType', 'RefID', 'ItemCode', 'LocationCode', 'Type', 'Qty#', 'Description', 'Status', 'Resolution', 'ResolvedBy', 'ResolvedAt'] },
  Merchants: { id: 118, stamp: true, cols: ['MerchantID', 'DBAName', 'BusinessName', 'MCC', 'BranchCode', 'ContactName', 'Phone', 'Province', 'District', 'Commune', 'Address', 'Scheme', 'Status', 'KHQRStatus', 'KHQRCurrency', 'SmartPOSStatus', 'AssignedOfficer', 'LastVisitDate', 'FollowUpDate', 'KHQRDeployedDate'], extra: ['LastTransactionDate', 'ActivityAsOf', 'TerminatedDate', 'Segment'] },
  Assignments: { id: 119, cols: ['AssignmentID', 'MerchantID', 'Officer', 'PreviousOfficer', 'AssignedBy', 'AssignedAt', 'Remarks'] },
  Visits: { id: 120, stamp: true, cols: ['VisitID', 'MerchantID', 'Officer', 'PlannedDate', 'VisitDate', 'Purpose', 'Status', 'Outcome', 'Notes', 'FollowUpDate'], extra: ['Source', 'OriginalDate', 'VerifyStatus', 'VerifiedBy', 'VerifiedAt', 'VerifyComment', 'Joint?', 'CancelReason', 'CancelBy'] },
  Deployments: { id: 121, stamp: true, cols: ['DeploymentID', 'MerchantID', 'VisitID', 'RequestID', 'Officer', 'DeployDate', 'DeployType', 'StickerQty#', 'StandeeQty#', 'Currency', 'NonStockNote', 'Remarks', 'FollowUpDate', 'Status', 'VerifiedBy', 'VerifiedAt', 'VerifyComment'] },
  DeploymentLines: { id: 122, cols: ['LineID', 'DeploymentID', 'RequestLineID', 'ItemCode', 'Qty#', 'Identifiers'] },
  Targets: { id: 123, stamp: true, cols: ['TargetID', 'Period', 'BranchCode', 'Officer', 'NewTarget#', 'ReplacementTarget#'] },
  Attachments: { id: 124, cols: ['AttachmentID', 'RefType', 'RefID', 'Category', 'FileName', 'MimeType', 'Size#', 'DriveFileID', 'Url', 'UploadedBy', 'UploadedAt'] },
  ImportBatches: { id: 125, stamp: true, cols: ['BatchID', 'ImportType', 'Source', 'Status', 'TotalRows#', 'ValidRows#', 'RejectedRows#', 'ApprovedBy', 'ApprovedAt', 'Comment'] },
  ImportRows: { id: 126, cols: ['RowID', 'BatchID', 'RowNo#', 'Status', 'Data', 'Errors'] },
  Jobs: { id: 127, stamp: true, cols: ['JobID', 'Direction', 'TableName', 'Status', 'Attempts#', 'NextAttemptAt', 'StartedAt', 'EndedAt', 'RowsSource#', 'RowsAdded#', 'RowsUpdated#', 'RowsUnchanged#', 'RowsPending#', 'RowsUnknown#', 'Error', 'Trigger'] },
  Notifications: { id: 128, cols: ['NotificationID', 'At', 'Email', 'Type', 'Title', 'RefType', 'RefID', 'ReadAt'] },
  AuditLog: { id: 129, cols: ['AuditID', 'At', 'User', 'Action', 'EntityType', 'EntityID', 'Before', 'After', 'Result'] },
  TargetExceptions: { id: 130, stamp: true, cols: ['ExceptionID', 'Officer', 'FromDate', 'ToDate', 'Target#', 'Reason', 'Status', 'DecidedBy', 'DecidedAt', 'Comment'], extra: ['OriginalTarget#'] },
  Cases: { id: 131, stamp: true, cols: ['CaseID', 'MerchantID', 'VisitID', 'TelegramID', 'Category', 'SubType', 'Severity', 'Description', 'Identifier', 'ReportedDate', 'DueDate', 'AssignedTo', 'Status', 'EscalationLevel#', 'EscalatedTo', 'Resolution', 'ResolvedBy', 'ResolvedAt', 'ClosedBy', 'ClosedAt'], extra: ['Channel'] },
  CaseEvents: { id: 132, cols: ['EventID', 'CaseID', 'At', 'By', 'Action', 'Comment'] },
  Competitors: { id: 133, stamp: true, cols: ['RecordID', 'ObservedDate', 'Competitor', 'OfferType', 'Offer', 'Details', 'StartDate', 'EndDate', 'Impact', 'MerchantID', 'BranchCode', 'VisitID', 'TelegramID'], extra: ['Source', 'ReviewStatus', 'ReviewedBy', 'ReviewedAt', 'ReviewComment'] },
  TelegramGroups: { id: 134, stamp: true, cols: ['GroupID', 'GroupName', 'Purpose', 'BranchCode', 'Active?'] },
  Telegram: { id: 135, stamp: true, cols: ['RecordID', 'GroupID', 'MessageDate', 'Sender', 'MessageRef', 'RecordType', 'Message', 'MerchantID', 'AssignedTo', 'Status', 'LinkedType', 'LinkedID', 'Comment', 'Source'], extra: ['ReviewedBy', 'ReviewedAt'] },
  Reviews: { id: 136, stamp: true, cols: ['ReviewID', 'MerchantID', 'Trigger', 'Restricted?', 'Details', 'LastTransactionDate', 'Stage', 'Officer', 'OpenedDate', 'DueDate', 'Source', 'Recommendation', 'OfficerBy', 'SupervisorBy', 'RiskBy', 'ApprovedBy', 'NoticeDate', 'NoticeMethod', 'NoticeReference', 'EffectiveDate', 'Outcome', 'Outstanding', 'ClosedAt'] },
  Refunds: { id: 137, stamp: true, cols: ['RefundID', 'MerchantID', 'Channel', 'Scheme', 'TransactionRef', 'TransactionDate', 'Currency', 'CardLast4', 'OriginalAmount#', 'RefundAmount#', 'RefundType', 'Reason', 'Details', 'Status', 'RequestedDate', 'DueDate', 'VerifiedBy', 'VerifiedAt', 'VerificationSource', 'ApprovedBy', 'ApprovedAt', 'ProcessedBy', 'ProcessedDate', 'ProcessReference', 'ClosedAt', 'Reconciliation', 'SettledAmount#', 'SettlementRef', 'ReconciledBy', 'ReconciledAt'] },
  Disputes: { id: 138, stamp: true, cols: ['DisputeID', 'MerchantID', 'Channel', 'Scheme', 'DisputeType', 'SchemeCaseRef', 'ReasonCode', 'TransactionRef', 'TransactionDate', 'Currency', 'CardLast4', 'Amount#', 'Details', 'ReceivedDate', 'ResponseDue', 'Status', 'AssignedTo', 'EscalationLevel#', 'ResponseDate', 'ResponseRef', 'RefundID', 'Outcome', 'RecoveredAmount#', 'LossAmount#', 'Fees#', 'Liability', 'ResolvedBy', 'ClosedAt', 'Reconciliation', 'SettledAmount#', 'SettlementRef', 'ReconciledBy', 'ReconciledAt'] },
  SchemeRules: { id: 139, stamp: true, cols: ['RuleID', 'Scheme', 'DisputeType', 'ResponseDays#', 'Source', 'Active?'] },
  Releases: { id: 140, stamp: true, cols: ['ReleaseID', 'AppName', 'Version', 'VersionCode#', 'ReleaseDate', 'Notes', 'PackageRef', 'Models', 'RollbackVersion', 'Status', 'TestedBy', 'TestedAt', 'ApprovedBy', 'ApprovedAt', 'ResumeTo'] },
  AppBatches: { id: 141, stamp: true, cols: ['BatchID', 'ReleaseID', 'BatchNo#', 'BatchType', 'ToVersion', 'PlannedDate', 'Status', 'TmsReference', 'StartedAt', 'ClosedAt', 'Remarks'] },
  BatchTerminals: { id: 142, cols: ['LineID', 'BatchID', 'AssetID', 'MerchantID', 'FromVersion', 'ToVersion', 'Status', 'Attempts#', 'Error', 'ResultAt', 'RecordedBy'] },
  TerminalApps: { id: 143, cols: ['KeyID', 'AssetID', 'AppName', 'Version', 'UpdatedDate', 'Reference'] }
};

const PERMISSIONS_ = {
  'user.manage': 'Manage users and roles', 'settings.manage': 'Manage system settings', 'master.manage': 'Manage items, locations and lists',
  'stock.view': 'View stock and assets', 'receipt.create': 'Create stock-in receipts', 'receipt.verify': 'Verify stock-in receipts',
  'stock.issue': 'Issue stock', 'stock.transfer': 'Transfer stock', 'return.create': 'Submit stock returns', 'return.inspect': 'Inspect and post returns',
  'adjust.create': 'Request stock adjustments', 'adjust.approve': 'Approve stock adjustments', 'stock.count': 'Record physical counts',
  'exception.resolve': 'Resolve exceptions', 'request.create': 'Create stock requests', 'request.review': 'Review stock requests',
  'request.approve': 'Approve stock requests', 'request.viewall': 'View all requests in scope', 'merchant.view': 'View merchants',
  'merchant.manage': 'Create and edit merchants', 'merchant.assign': 'Assign merchants to officers', 'merchant.pii': 'See merchant contact details',
  'visit.plan': 'Plan and assign visits', 'visit.record': 'Record visit outcomes', 'deploy.record': 'Record KHQR deployments', 'deploy.verify': 'Verify KHQR deployments',
  'target.manage': 'Manage deployment targets', 'import.run': 'Upload and validate imports', 'import.approve': 'Approve imports', 'export.run': 'Export data',
  'integration.manage': 'Manage Excel Online integration', 'report.view': 'View reports', 'audit.view': 'View the audit log',
  'schedule.manage': 'Create visit schedules', 'schedule.approve': 'Approve daily target changes', 'visit.verify': 'Verify completed visits',
  'case.create': 'Report merchant complaints and issues', 'case.manage': 'Assign, escalate and close cases', 'competitor.record': 'Record competitor activity',
  'telegram.capture': 'Record Telegram messages', 'telegram.manage': 'Approve Telegram groups', 'insight.view': 'View the management dashboard', 'telegram.review': 'Review Telegram records before they become cases', 'competitor.review': 'Verify competitor records',
  'lifecycle.view': 'View merchant reviews and request one', 'lifecycle.manage': 'Decide merchant reviews and complete terminations', 'risk.review': 'Investigate risk and suspected fraud (restricted)', 'lifecycle.approve': 'Approve merchant terminations',
  'refund.create': 'Request refunds', 'refund.verify': 'Verify refund transactions', 'refund.approve': 'Approve refunds', 'refund.process': 'Record refund processing', 'dispute.create': 'Register disputes',
  'dispute.manage': 'Respond to and resolve disputes', 'payment.reconcile': 'Reconcile refunds and disputes', 'payment.view': 'View refunds and disputes',
  'app.view': 'View SmartPOS versions', 'app.manage': 'Manage SmartPOS releases and batches', 'app.test': 'Sign off SmartPOS testing', 'app.approve': 'Approve SmartPOS releases and rollbacks'
};

/** Permissions added in version 2, by role. Used for new systems and by the upgrade. */
const FIELD_PERMS_ = {
  ADMIN: ['schedule.manage', 'schedule.approve', 'visit.verify', 'case.create', 'case.manage', 'competitor.record', 'telegram.capture', 'telegram.manage', 'insight.view'],
  APPROVER: ['schedule.approve', 'case.manage', 'telegram.manage', 'insight.view'],
  SUPERVISOR: ['schedule.manage', 'schedule.approve', 'visit.verify', 'case.create', 'case.manage', 'competitor.record', 'telegram.capture', 'insight.view'],
  MSO: ['case.create', 'competitor.record', 'telegram.capture'], SRO: ['case.create', 'competitor.record', 'telegram.capture'], KHQR: ['case.create', 'competitor.record', 'telegram.capture'],
  AUDITOR: ['insight.view']
};

/** Permissions added in version 3. Administrators do not see restricted fraud reviews by default. */
const OFFICER_OPS_ = ['lifecycle.view', 'refund.create', 'dispute.create', 'payment.view'];
const OPS_PERMS_ = {
  ADMIN: ['lifecycle.view', 'lifecycle.manage', 'refund.create', 'refund.verify', 'refund.approve', 'refund.process', 'dispute.create', 'dispute.manage', 'payment.reconcile', 'payment.view', 'app.view', 'app.manage', 'app.test', 'app.approve'],
  APPROVER: ['lifecycle.view', 'lifecycle.approve', 'refund.approve', 'payment.view', 'app.view', 'app.approve'],
  SUPERVISOR: OFFICER_OPS_.concat(['lifecycle.manage', 'refund.verify', 'app.view', 'app.test']),
  MSO: OFFICER_OPS_.concat('app.view'), SRO: OFFICER_OPS_.concat('app.view'), KHQR: OFFICER_OPS_,
  CONTROLLER: ['app.view'], AUDITOR: ['lifecycle.view', 'payment.view', 'app.view']
};

/** Permissions added in version 4. */
const REVIEW_PERMS_ = { ADMIN: ['telegram.review', 'competitor.review'], APPROVER: ['telegram.review', 'competitor.review'], SUPERVISOR: ['telegram.review'] };

const DEFAULT_ROLES_ = {
  ADMIN: ['System Administrator', Object.keys(PERMISSIONS_).filter(p => p !== 'risk.review' && p !== 'lifecycle.approve')],
  CONTROLLER: ['Stock Controller', ['stock.view', 'receipt.create', 'receipt.verify', 'stock.issue', 'stock.transfer', 'return.create', 'return.inspect', 'adjust.create', 'stock.count', 'exception.resolve', 'request.viewall', 'merchant.view', 'import.run', 'export.run', 'report.view']],
  APPROVER: ['Department Manager / Approver', ['stock.view', 'receipt.verify', 'adjust.approve', 'exception.resolve', 'request.approve', 'request.viewall', 'merchant.view', 'merchant.pii', 'deploy.verify', 'target.manage', 'import.approve', 'export.run', 'report.view']],
  SUPERVISOR: ['Supervisor', ['stock.view', 'return.create', 'request.create', 'request.review', 'request.viewall', 'merchant.view', 'merchant.manage', 'merchant.assign', 'merchant.pii', 'visit.plan', 'visit.record', 'deploy.record', 'deploy.verify', 'target.manage', 'export.run', 'report.view']],
  MSO: ['Merchant Service Officer', ['stock.view', 'return.create', 'request.create', 'merchant.view', 'merchant.pii', 'visit.record', 'deploy.record']],
  SRO: ['Senior Officer', ['stock.view', 'return.create', 'request.create', 'merchant.view', 'merchant.pii', 'visit.record', 'deploy.record']],
  KHQR: ['KHQR Deployment Officer', ['stock.view', 'return.create', 'request.create', 'merchant.view', 'merchant.pii', 'visit.record', 'deploy.record']],
  AUDITOR: ['Management / Auditor', ['stock.view', 'request.viewall', 'merchant.view', 'report.view', 'export.run', 'audit.view']],
  RISK: ['Risk and Compliance Officer', ['merchant.view', 'merchant.pii', 'case.create', 'report.view', 'export.run', 'insight.view', 'lifecycle.view', 'risk.review', 'dispute.create', 'payment.view']],
  PAYOPS: ['Payment Operations Officer', ['merchant.view', 'report.view', 'export.run', 'import.run', 'refund.create', 'refund.verify', 'refund.process', 'dispute.create', 'dispute.manage', 'payment.reconcile', 'payment.view']],
  APPSUPPORT: ['SmartPOS Application Officer', ['stock.view', 'merchant.view', 'report.view', 'export.run', 'import.run', 'app.view', 'app.manage']]
};

/** key: [default, label, type] */
const DEFAULT_SETTINGS_ = {
  ENFORCE_SOD: [true, 'Separate maker, checker and issuer on every transaction', 'bool'],
  RECEIPT_MAKER_CHECKER: [true, 'Stock-in receipts need a second user to verify', 'bool'],
  ALLOW_PARTIAL_APPROVAL: [true, 'Approvers may approve less than the requested quantity', 'bool'],
  REQUIRE_DEPLOY_EVIDENCE: [true, 'KHQR deployments need an attached photo or link before verification', 'bool'],
  REQUIRE_ADJUST_EVIDENCE: [false, 'Stock adjustments need evidence attached before approval', 'bool'],
  UNUSUAL_ADJUST_QTY: [50, 'Flag adjustments of this quantity or more as unusual', 'number'],
  EMAIL_NOTIFICATIONS: [false, 'Also send notifications by email', 'bool'],
  EXCEL_SYNC_ENABLED: [false, 'Export to Excel Online automatically', 'bool'],
  EXCEL_SYNC_MINUTES: [60, 'Minutes between automatic Excel exports', 'number'],
  JOB_MAX_ATTEMPTS: [6, 'Maximum attempts for a failed Excel job', 'number'],
  BACKUP_KEEP: [14, 'Daily database backups to keep', 'number'],
  ALLOWED_DOMAIN: ['', 'Only allow users from this email domain (blank = any registered user)', 'text'],
  TARGET_MSO: [20, 'Daily visit target: Merchant Service Officer', 'number'],
  TARGET_SRO: [15, 'Daily visit target: Senior Officer', 'number'],
  WORKING_DAYS: ['1,2,3,4,5', 'Working days (1 = Monday to 7 = Sunday, separated by commas)', 'text'],
  HOLIDAYS: ['', 'Public holidays (YYYY-MM-DD, separated by commas)', 'text'],
  MIN_REVISIT_DAYS: [7, 'Minimum days before a merchant is scheduled again', 'number'],
  NO_COUNT_OUTCOMES: ['Merchant closed, Merchant not available, Merchant refused, Rescheduled, Unable to visit, Duplicate assignment', 'Visit outcomes that do not count towards the daily target (separated by commas)', 'text'],
  SLA_CRITICAL: [1, 'Days to resolve a critical case', 'number'],
  SLA_HIGH: [2, 'Days to resolve a high priority case', 'number'],
  SLA_MEDIUM: [5, 'Days to resolve a medium priority case', 'number'],
  SLA_LOW: [10, 'Days to resolve a low priority case', 'number'],
  INACTIVE_MONTHS: [3, 'Months without transactions before an inactivity review', 'number'],
  LONG_INACTIVE_MONTHS: [6, 'Months without transactions before a long-term inactive review', 'number'],
  ACTIVITY_MAX_AGE: [35, 'Days before imported transaction activity is too old to use', 'number'],
  RETAIN_DAYS: [90, 'Days before a merchant kept after review is raised again', 'number'],
  REVIEW_DAYS: [10, 'Days to complete a merchant review', 'number'],
  RISK_REVIEW_DAYS: [5, 'Days to complete a risk investigation', 'number'],
  FRAUD_REVIEW_DAYS: [1, 'Days to complete an urgent suspected fraud review', 'number'],
  NOTICE_DAYS: [30, 'Days of notice before a merchant is terminated', 'number'],
  REFUND_DAYS: [5, 'Days to complete a refund request', 'number'],
  DISPUTE_WARN_DAYS: [5, 'Warn this many days before a dispute response is due', 'number'],
  PILOT_SUCCESS_PCT: [95, 'Pilot success needed before a SmartPOS release is approved (%)', 'number'],
  ROLLOUT_SUCCESS_PCT: [95, 'Batch success needed before the next SmartPOS batch (%)', 'number'],
  BATCH_MAX: [200, 'Maximum terminals in one SmartPOS update batch', 'number'],
  UAT_MODE: [false, 'UAT mode: the script owner can act as other registered users (testing only)', 'bool']
};

const DEFAULT_LOOKUPS_ = {
  CATEGORY: ['Terminal', 'SIM', 'Marketing material', 'Accessory', 'Other'],
  UOM: ['Each', 'Pack', 'Roll', 'Box'],
  BRANCH: [],
  OPERATOR: ['Cellcard', 'Metfone', 'Smart'],
  PURPOSE: ['New merchant deployment', 'Replacement', 'Merchant visit', 'Operational use'],
  VISIT_PURPOSE: ['Routine visit', 'New deployment', 'Replacement', 'Training', 'Issue follow-up'],
  VISIT_OUTCOME: ['Completed - no issue', 'Follow-up required', 'Materials required', 'Merchant closed', 'Merchant not available', 'Merchant refused', 'Rescheduled', 'Unable to visit', 'Duplicate assignment'],
  SEGMENT: ['Retail', 'Food and beverage', 'Hotel and travel', 'Health and education', 'Services', 'Other segment'],
  COMPLAINT_TYPE: ['Fees or MDR', 'Settlement delay', 'Transaction dispute', 'Slow support', 'Staff service', 'Other complaint'],
  FEEDBACK_TYPE: ['Praise', 'Suggestion', 'Training needed', 'Other feedback'],
  SMARTPOS_ISSUE: ['No power or battery', 'No network or SIM', 'Printer or paper', 'Card reader', 'Screen or buttons', 'App or software', 'Transaction declined', 'Physical damage', 'Other SmartPOS issue'],
  KHQR_ISSUE: ['Sticker damaged or faded', 'Standee damaged', 'QR not scanning', 'Wrong merchant details', 'Missing sticker or standee', 'Other KHQR issue'],
  REFUND_REASON: ['Duplicate charge', 'Wrong amount', 'Goods or service not provided', 'Goods returned', 'Transaction cancelled', 'Customer charged but terminal failed', 'Other refund reason'],
  REASON: ['Count variance', 'Damaged', 'Lost', 'Obsolete', 'Found', 'Data correction', 'Repaired', 'Receipt reversal', 'Transit loss']
};

const ENUMS_ = {
  ReviewTrigger: ['INACTIVE 3-6 MONTHS', 'INACTIVE OVER 6 MONTHS', 'SUSPICIOUS MERCHANT', 'SUSPECTED FRAUD', 'MERCHANT REQUEST', 'POLICY REASON'],
  CardScheme: ['VISA', 'MASTERCARD', 'UPI', 'AMERICAN EXPRESS'],
  QRScheme: ['KHQR', 'WECHAT PAY', 'ALIPAY+', 'UPI QR'],
  DisputeType: ['RETRIEVAL REQUEST', 'DISPUTE', 'CHARGEBACK', 'PRE-ARBITRATION', 'ARBITRATION'],
  DisputeOutcome: ['WON', 'PARTLY WON', 'LOST', 'ACCEPTED', 'WITHDRAWN'],
  CaseCategory: ['COMPLAINT', 'SERVICE FEEDBACK', 'SMARTPOS', 'KHQR', 'DEPLOYMENT', 'OTHER'],
  CaseChannel: ['VISIT', 'PHONE', 'TELEGRAM', 'EMAIL', 'OTHER'],
  CaseWait: ['PENDING MERCHANT', 'PENDING IT/VENDOR'],
  OfferSource: ['MERCHANT REPORTED', 'OFFICER OBSERVED', 'PUBLIC MATERIAL'],
  Confidence: ['UNVERIFIED', 'MERCHANT-REPORTED', 'EVIDENCE ATTACHED', 'MANAGER-VERIFIED', 'NOT CONFIRMED'],
  Severity: ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'],
  Impact: ['LOW', 'MEDIUM', 'HIGH'],
  OfferType: ['MDR PROMOTION', 'TERMINAL OFFER', 'MERCHANT INCENTIVE', 'QR PAYMENT PROMOTION', 'SERVICE OFFER', 'SETTLEMENT OFFER'],
  TelegramType: ['MERCHANT COMPLAINT', 'SMARTPOS INCIDENT', 'DEPLOYMENT ISSUE', 'STOCK REQUEST', 'FOLLOW-UP', 'COMPETITOR ACTIVITY', 'OTHER'],
  TrackingType: ['SERIAL', 'SIM', 'BATCH', 'QUANTITY'],
  LocationType: ['WAREHOUSE', 'BRANCH', 'OFFICE', 'CUSTODY', 'SITE'],
  KHQRMaterial: ['NONE', 'STICKER', 'STANDEE'],
  MerchantStatus: ['ACTIVE', 'INACTIVE', 'TERMINATED', 'PENDING'],
  KHQRStatus: ['NOT DEPLOYED', 'DEPLOYED', 'REPLACEMENT DUE'],
  Currency: ['KHR', 'USD', 'KHR+USD'],
  SmartPOSStatus: ['NOT DEPLOYED', 'DEPLOYED', 'REPLACEMENT', 'RETURNED'],
  Scope: ['ALL', 'BRANCH', 'OWN'],
  AdjustType: ['INCREASE', 'DECREASE', 'QUARANTINE', 'RELEASE', 'DISPOSE', 'TRANSIT WRITE-OFF']
};

Object.keys(DEFAULT_ROLES_).forEach(r => { DEFAULT_ROLES_[r][1] = DEFAULT_ROLES_[r][1].concat((FIELD_PERMS_[r] || []).concat(OPS_PERMS_[r] || [], REVIEW_PERMS_[r] || []).filter(p => DEFAULT_ROLES_[r][1].indexOf(p) < 0)); });
const SCHEMES_ = { CARD: ENUMS_.CardScheme, QR: ENUMS_.QRScheme };
