import { readFileSync, existsSync } from "node:fs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

const read = (path) => {
  assert.ok(existsSync(path), `Required file is missing: ${path}`);
  return readFileSync(path, "utf8");
};
const app = read("app.js");
const html = read("index.html");
const migrations = [
  "supabase/migrations/20261130_invoice_posting_stock.sql",
  "supabase/migrations/20261130_double_entry_accounting.sql",
  "supabase/migrations/20261201_business_member_permissions.sql",
  "supabase/migrations/20261201_employee_invoice_rpc_access.sql",
  "supabase/migrations/20261202_business_members_self_read.sql",
  "supabase/migrations/20261203_employee_management.sql",
  "supabase/migrations/20261203_accounting_vouchers.sql",
];
for (const path of migrations) read(path);

const checks = [
  ["Invoice draft uses an atomic permission-checked RPC", /create_om_invoice_draft/.test(app) && existsSync("supabase/migrations/20261204_employee_invoice_draft_rpc.sql")],
  ["Saved drafts and posted invoices reload for the current business", /async function loadDraftInvoices\(\)/.test(app) && /\.eq\(['"]owner_id['"],\s*businessOwnerId\)/.test(app) && /\.in\(['"]status['"],\s*\[['"]draft['"],\s*['"]posted['"]\]\)/.test(app)],
  ["Invoice item details are loaded for printing", /invoice_items\(quantity,rate,gst_percent,amount,description/.test(app)],
  ["Invoice posting is delegated to the stock/accounting RPC", /rpc\(['"]post_om_invoice['"]/.test(app)],
  ["Product stock balance is displayed", /current_stock/.test(app) && /function renderProducts\(/.test(app)],
  ["GSTR-1 and GSTR-3B summaries and exports exist", /function buildGstReturnSummary\(/.test(app) && /function exportGstr1Csv\(/.test(app) && /function exportGstr3bCsv\(/.test(app)],
  ["GSTR-2B reconciliation exists", /async function importGstr2bCsv\(/.test(app)],
  ["Employee invitation and activation flows exist", /async function inviteEmployee\(/.test(app) && /async function toggleEmployee\(/.test(app) && existsSync("supabase/functions/manage-employees/index.ts")],
  ["Role permissions are enforced in UI and database migrations", /function applyRolePermissions\(/.test(app) && /has_business_permission/.test(read("supabase/migrations/20261203_employee_management.sql"))],
  ["Ledger and Day Book reports exist", /async function loadPartyLedger\(/.test(app) && /async function loadDayBook\(/.test(app)],
  ["Financial statements exist", /Trial Balance/.test(html) && /Profit & Loss/.test(html) && /Balance Sheet/.test(html)],
  ["Calculator is implemented without eval", /data-calc-key/.test(html) && /function calcKey\(/.test(app) && !/\beval\s*\(/.test(app)],
  ["Go To launcher supports Ctrl+K and permission-filtered destinations", /id="goToButton"/.test(html) && /id="goToDialog"/.test(html) && /function openGoTo\(/.test(app) && /function goToAllowed\(/.test(app)],
  ["Stock Summary shows item counts and exports CSV", /id="stockSummaryItems"/.test(html) && /id="stockSummaryValue"/.test(html) && /function exportStockSummaryCsv\(/.test(app)],
  ["Signed Android release checks signing secrets and exports an AAB", /ANDROID_KEYSTORE_BASE64/.test(read(".github/workflows/android-release.yml")) && /bundleRelease/.test(read(".github/workflows/android-release.yml")) && /LekhaNova-release\.aab/.test(read(".github/workflows/android-release.yml"))],
];

let failed = 0;
for (const [name, passed] of checks) {
  console.log(`${passed ? "PASS" : "FAIL"}  ${name}`);
  if (!passed) failed += 1;
}
const syntax = spawnSync(process.execPath, ["--check", "app.js"], { encoding: "utf8" });
if (syntax.status === 0) console.log("PASS  app.js JavaScript syntax");
else {
  failed += 1;
  console.log("FAIL  app.js JavaScript syntax");
  process.stderr.write(syntax.stderr || "");
}
console.log(`\\nReadiness checks: ${checks.length + 1 - failed}/${checks.length + 1} passed`);
if (failed) process.exitCode = 1;
