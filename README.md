# Acquiring Stock & Merchant Management System

Setup and operation guide for the system administrator. It implements the ABC Bank BRD v1.0 (25 December 2026) and the requirements added after it: field operations, merchant termination, refunds and disputes, and SmartPOS application versions.

```
Google Apps Script          UI, permissions, workflow, scheduled jobs     src/*.js, src/*.html
        |
Application database        Google Sheet: ledger, balances, merchants     src/Db.js (only file that touches it)
        |
Microsoft Graph API         OAuth 2.0 sign-in, job queue, retries         src/Graph.js
        |
Microsoft Excel Online      Named tables: reporting export, staged import
```

The database is always the source of record. Excel receives copies. Data only comes back from Excel through a checked and approved import.

## 1. First-time setup

1. Open the script project as its owner, then choose **Deploy > Test deployments** and open the web app link.
2. Google asks for permission. Review it and allow it.
3. Choose **Set up**. This creates the database and attachments folder in the owner's Google Drive, starts two scheduled jobs, and makes the owner the first administrator.
   Tick the sample data option only for a test system.
4. Add branches under **Lists**, then locations, items and users.
5. Load opening stock under **Imports**.

Do not edit the database sheet by hand. Changes made there bypass approval and the audit log.

## 2. Giving other people access

The app runs as the owner. Its web access is currently set to **Anyone**. A visitor the app cannot identify sees only a refusal message, but the link itself is public, so use the bank's domain for live work:

1. Host the script in the bank's **Google Workspace** account. With a personal Gmail account, Google does not tell the app who a visitor is, so other users are refused.
2. In `src/appsscript.json`, change `"access": "ANYONE_ANONYMOUS"` to `"access": "DOMAIN"`, then push.
3. Create a deployment with **Deploy > New deployment > Web app** and share its link. After each code update, use **Deploy > Manage deployments > Edit > New version**, or the shared link keeps showing the old version.
4. Set the permitted email domain in **Settings**.

To test every role from one account, turn on **UAT mode** in Settings. The owner can then act as any registered user. The audit log records both identities. Turn it off before go-live.

## 3. Connecting Excel Online

You need a Microsoft 365 work account (OneDrive for Business or SharePoint) and a Microsoft Entra administrator.

1. In Entra, register an application and add a **Web** redirect address. Copy the address from the **Excel Online** page.
2. Add a delegated Microsoft Graph permission and grant consent:

   | Workbook location | Permission |
   |---|---|
   | The signed-in account's own OneDrive | `Files.ReadWrite` |
   | A shared file or SharePoint site | `Files.ReadWrite.All` or `Sites.ReadWrite.All` |
   | One approved file or site only | `Files.SelectedOperations.Selected` or `Sites.Selected`, plus a grant on that file or site |

3. Create a client secret.
4. On the **Excel Online** page, save the tenant ID, client ID and secret, sign in to Microsoft as the script owner, and choose the `.xlsx` workbook.
5. Choose **Prepare workbook**, then **Export now**. Turn on automatic export in Settings.

The secret and tokens are kept in Script Properties. Anyone with edit access to the script project can read them, so limit editors.

**Exported tables:** `tbl_ItemMaster`, `tbl_MerchantMaster`, `tbl_StockTransactions`, `tbl_StockRequests`, `tbl_Visitation`, `tbl_KHQRDeployment`, `tbl_OfficerDaily`, `tbl_MerchantCases`, `tbl_CompetitorActivity`, `tbl_MerchantReviews`, `tbl_Refunds`, `tbl_Disputes`, `tbl_InstalledVersions`, `tbl_AppUpdates`. Restricted fraud reviews are never exported. Telegram messages are not exported because they may hold personal details. Edits made in these tables are overwritten by the next export.

**Tables for import from the live workbook:** `stg_ItemMaster`, `stg_LocationMaster`, `stg_MerchantMaster`, `stg_MerchantActivity`, `stg_TerminalVersions`, `tbl_OpeningStock`. The `stg_` tables are separate so an export cannot overwrite rows waiting to be imported. Uploaded files use the `tbl_` names from the BRD.

## 4. Rules the system enforces

- Requests and approvals never change on-hand stock. Approval reserves stock; the physical issue deducts it.
- Ledger entries are never edited. Corrections are new, approved entries.
- Each transaction is saved in full or not at all, one at a time.
- A serial number or SIM can exist only once and has one status and custodian.
- Requester, reviewer, approver and issuer must be different people. The same applies to receipts, transfers, adjustments, imports and deployments. This can be turned off in Settings.
- KHQR status changes only after a deployment is verified.

The **Stock reconciliation** report compares balances with the ledger, open requests, assets and batches.

## 5. Field operations

**Daily visit targets.** 20 merchants for a Merchant Service Officer and 15 for a Senior Officer. Targets, working days, public holidays and the minimum gap between visits are in **Settings**.

1. Assign merchants to each officer under **Merchants**. Officers are only scheduled for their own active merchants.
2. Under **Visit schedule**, a supervisor previews and creates the schedule. Overdue visits, due follow-ups and open cases go first.
3. Officers record the outcome and their findings. Both are required. A supervisor verifies the visit or sends it back.
4. Leave or training is handled with **Change a target**, which another person must approve. The usual and changed targets are both kept.
5. Officers ask to cancel a visit. A supervisor approves or refuses.

A merchant can have one visit a day. A supervisor can plan a **joint visit** when two officers must go together.

An officer needs enough merchants. With a 7-day gap and a 5-day week, 20 a day needs at least 100 active merchants, and 15 a day needs 75. The preview shows any shortfall.

**Main KPI.** Verified visits: each merchant counts once per officer per day, and only after a supervisor verifies the visit. Visits that did not reach the merchant (closed, not available, refused, rescheduled, unable to visit, duplicate) do not count. The bank can change that list in **Settings**. A visit moved to a later day still shows as missed on its first day.

**Complaints and issues.** The due date follows the priority: critical 1 day, high 2, medium 5, low 10 (calendar days, set in Settings). Overdue cases are flagged and escalated once automatically in the morning run. The person who resolves a case cannot close it. A case can wait for the merchant or for IT or the vendor; its due date still applies.

**Competitor records.** Each record shows its source and confidence: unverified, merchant-reported, evidence attached, manager-verified or not confirmed. Only a department manager or administrator can verify one, and never their own.

**Telegram, Phase 1.** Staff record messages by hand, only from groups approved by a department manager or administrator. A record can become a case, stock request, visit or competitor record. A supervisor or manager other than the person who recorded it must review a record before it becomes a case. The message link prevents duplicates. The Phase 2 bot is not built. It needs the bank's approval, a bot token, and the bot added to each approved group.

## 6. Reviews, payments and SmartPOS versions

This system **records and tracks** refunds, disputes and terminal updates. It never moves money and never sends software to a terminal. Staff do that in the payment system or terminal management system, then record the reference here.

**New roles.** Assign these before using the modules, because each step needs a different person:

| Role | Does |
|---|---|
| Risk and Compliance Officer | Investigates suspicious merchants and suspected fraud |
| Payment Operations Officer | Verifies and processes refunds, manages disputes, reconciles. You need two: the person who completed a record cannot reconcile it |
| SmartPOS Application Officer | Registers releases, plans batches, records results |

Supervisors sign off SmartPOS testing. Department managers approve terminations, refunds, releases and rollbacks.

**Merchant reviews.** The system has no direct link to transaction data. Load it under **Imports > Merchant transaction activity**, at least monthly. Leave the last transaction date blank for a merchant that has never traded.

- No transactions for 3 months opens an inactivity review, and over 6 months a long-term one. Data older than 35 days is not used.
- Steps: officer, supervisor, risk (if needed), approval, notice, termination. Nothing is terminated automatically, and editing or importing a merchant cannot terminate it.
- If the merchant trades again, termination for inactivity is blocked.
- Suspected fraud goes straight to the risk team. Only the risk team and approvers can read it. The person who reported it sees only that it is open or closed. Anyone who can open the database file can read everything, so limit access to that file.

**Refunds.** Request, verify, approve, process, reconcile. Total refunds cannot exceed the original amount, and a disputed transaction cannot also be refunded. Full card numbers are refused.

**Disputes.** Enter the reply date from the scheme notice. The bank can add its own rules under **Disputes > Response deadlines**. None are pre-filled, because they must come from each scheme's current rules.

**SmartPOS releases.** Register, UAT, pilot, approve, then roll out in batches. The pilot and each batch must reach 95% success before the next step. Load current versions under **Imports > SmartPOS installed versions**.

**Dashboards.** All six are under **Operations dashboards**. Each person sees only merchants in their own data access.

## 7. Decisions the bank still needs to make

The BRD leaves these open. The system uses the defaults shown.

| Topic | Current default |
|---|---|
| Approval matrix | One review step and one approval step, for any quantity |
| Unused reservation after a partial issue | Kept, unless the issuer closes the remainder |
| Damaged stock | Quarantine, then release or disposal with approval |
| Deployment evidence | At least one photo, file or link |
| Visit targets | Monday to Friday, no public holidays entered |
| Visits that count towards the target | Only visits that reached the merchant |
| Complaint due dates | 1, 2, 5 and 10 days by priority |
| Inactivity periods and notice | 3 and 6 months, then 30 days of notice |
| Merchant review deadlines | 10 days, risk 5 days, suspected fraud 1 day |
| Refund deadline | 5 calendar days |
| Scheme response deadlines | None set. The bank must confirm them with each scheme |
| SmartPOS pilot and batch success | 95%, at most 200 terminals in a batch |
| Retention | No records are deleted. 14 daily database backups are kept |
| Scale | Google Sheets, suitable for a pilot. Load-test before wider use; replace `src/Db.js` to move to a transactional database |

## 8. Development

```
node --test tests/uat.test.js     # BRD acceptance scenarios with simulated Google and Microsoft services
node --test tests/field.test.js   # visit targets, cases, competitor, Telegram, upgrade
node --test tests/ops.test.js     # reviews, refunds, disputes, SmartPOS releases, dashboards
node tests/preview.js             # local preview with sample data at http://localhost:8099
clasp push                        # upload src/ to the Apps Script project
```

Database columns are read by position. To add columns to an existing table, use its `extra` list in `src/Config.js` and raise `SCHEMA_VERSION_`. A live database is upgraded the next time someone opens the app, and its data is kept.
