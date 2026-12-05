from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parents[1]
MIGRATIONS = ROOT / "supabase" / "migrations"

def read(name: str) -> str:
    return (MIGRATIONS / name).read_text(encoding="utf-8")

FOUNDATION = read("20261205_multi_company_scope_foundation.sql")
HELPERS = read("20261206_multi_company_membership_primitives.sql")
UNIQUENESS = read("20261207_membership_per_company_uniqueness.sql")
INVOICE = read("20261208_company_scoped_invoice_posting.sql")
COMPANY = read("20261209_company_creation.sql")
ACCOUNTING = read("20261210_company_scoped_accounting_rpcs.sql")
CORE_RLS = read("20261211_company_scoped_core_data_rls.sql")
MEMBERSHIP_RLS = read("20261212_company_scoped_membership_rls.sql")


class CompanyScopeMigrationTests(unittest.TestCase):
    def test_migration_sequence_is_present_and_ordered(self):
        expected = [
            "20261205_multi_company_scope_foundation.sql",
            "20261206_multi_company_membership_primitives.sql",
            "20261207_membership_per_company_uniqueness.sql",
            "20261208_company_scoped_invoice_posting.sql",
            "20261209_company_creation.sql",
            "20261210_company_scoped_accounting_rpcs.sql",
            "20261211_company_scoped_core_data_rls.sql",
            "20261212_company_scoped_membership_rls.sql",
        ]
        actual = sorted(p.name for p in MIGRATIONS.glob("202612*.sql"))
        positions = [actual.index(name) for name in expected]
        self.assertEqual(positions, sorted(positions))
        self.assertTrue(all(name in actual for name in expected))

    def test_foundation_scopes_all_expected_accounting_tables(self):
        expected = [
            "business_members", "parties", "products", "invoices",
            "invoice_items", "transactions", "accounts", "journal_entries",
            "journal_entry_lines", "accounting_vouchers",
            "accounting_voucher_lines", "stock_movements",
        ]
        for table in expected:
            with self.subTest(table=table):
                self.assertIn(f"'{table}'", FOUNDATION)
        self.assertIn("references public.businesses(id)", FOUNDATION)

    def test_authorization_helpers_are_private_and_hardened(self):
        for signature in (
            "private.is_business_member(uuid)",
            "private.has_business_scope_permission(uuid, text)",
        ):
            with self.subTest(function=signature):
                self.assertIn(f"revoke all on function {signature} from public, anon", HELPERS.lower())
                self.assertIn(f"grant execute on function {signature} to authenticated", HELPERS.lower())
        self.assertIn("security definer", HELPERS.lower())
        self.assertIn("set search_path = ''", HELPERS.lower())
        self.assertIn("bm.is_active = true", HELPERS)
        self.assertIn("bm.business_id = p_business_id", HELPERS)

    def test_membership_uniqueness_is_per_company_and_null_guarded(self):
        self.assertIn("where business_id is null", UNIQUENESS)
        self.assertIn("alter column business_id set not null", UNIQUENESS.lower())
        self.assertIn("on public.business_members (business_id, user_id)", UNIQUENESS)

    def test_invoice_posting_checks_membership_permission_and_company_links(self):
        sql = INVOICE.lower()
        for required in (
            "private.is_business_member(v_invoice.business_id)",
            "private.has_business_scope_permission(v_invoice.business_id, v_permission)",
            "v_invoice.business_id",
            "ii.business_id is distinct from v_invoice.business_id",
            "p.business_id = v_invoice.business_id",
            "p.business_id = v_invoice.business_id",
            "set search_path = ''",
        ):
            with self.subTest(required=required):
                self.assertIn(required.lower(), sql)

    def test_company_creation_rpc_requires_auth_and_is_not_public(self):
        sql = COMPANY.lower()
        self.assertIn("auth.uid()", sql)
        self.assertIn("security definer", sql)
        self.assertIn("set search_path = ''", sql)
        self.assertIn("revoke all on function public.create_om_business(text,text,text,text) from public, anon", sql)
        self.assertIn("grant execute on function public.create_om_business(text,text,text,text) to authenticated", sql)
        self.assertIn("businesses_owner_id_key", sql)

    def test_accounting_rpc_permissions_and_company_validation(self):
        sql = ACCOUNTING.lower()
        self.assertIn("security invoker", sql)
        self.assertIn("private.has_business_scope_permission(p_business_id, 'reports')", sql)
        self.assertIn("private.has_business_scope_permission(p_business_id, 'vouchers')", sql)
        self.assertIn("p_owner_id is distinct from v_business_owner", sql)
        self.assertIn("a.business_id = p_business_id", sql)
        self.assertIn("revoke insert, update, delete on public.accounting_vouchers from authenticated", sql)
        self.assertIn("revoke insert, update, delete on public.accounting_voucher_lines from authenticated", sql)
        self.assertIn("grant execute on function public.create_om_accounting_voucher", sql)

    def test_all_core_data_policies_are_company_scoped(self):
        expected = {
            "parties_company_access": "business_id",
            "products_company_access": "business_id",
            "invoices_company_access": "business_id",
            "invoice_items_company_access": "business_id",
            "transactions_company_access": "business_id",
            "stock_movements_company_read": "business_id",
        }
        for policy, scope in expected.items():
            match = re.search(
                rf"create policy\s+{policy}\b(.*?);",
                CORE_RLS,
                flags=re.IGNORECASE | re.DOTALL,
            )
            with self.subTest(policy=policy):
                self.assertIsNotNone(match, f"Missing policy {policy}")
                self.assertIn(scope, match.group(1).lower())
                if policy != "stock_movements_company_read":
                    self.assertIn("with check", match.group(1).lower())

    def test_old_owner_wide_permissive_policies_are_removed(self):
        for old_policy in (
            "parties_owner_access", "products_owner_access", "invoices_owner_access",
            "invoice_items_owner_access", "transactions_owner_access",
            "stock_movements_owner_all",
        ):
            with self.subTest(policy=old_policy):
                self.assertIn(f"drop policy if exists {old_policy}", CORE_RLS.lower())
        for old_policy in (
            "accounts_owner_all", "journal_entries_owner_all", "journal_lines_owner_all",
            "accounting_vouchers_read", "accounting_voucher_lines_read",
        ):
            with self.subTest(policy=old_policy):
                self.assertIn(f"drop policy if exists {old_policy}", ACCOUNTING.lower())

    def test_membership_admin_management_is_scoped_to_business_and_active_admin(self):
        sql = MEMBERSHIP_RLS.lower()
        self.assertIn("bm.business_id = p_business_id", sql)
        self.assertIn("bm.is_active = true", sql)
        self.assertIn("bm.role = 'admin'", sql)
        self.assertIn("private.can_manage_business_members(business_id, owner_id)", sql)
        self.assertIn("user_id = (select auth.uid())", sql)
        for action in ("insert", "update", "delete"):
            with self.subTest(action=action):
                self.assertIn(f"for {action} to authenticated", sql)


if __name__ == "__main__":
    unittest.main()
