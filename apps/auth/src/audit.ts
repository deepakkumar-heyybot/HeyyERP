// Sign-in, sign-out and lockout rows in the ERP's append-only audit log (FR-ADM-05). The ERP
// keeps them under the company's tenant with row-level security, so the tenant is set for the
// insert. A failure to write is logged and never stops the person from signing in or out.
import type { Pool } from "pg";

export type AuthEvent =
  | "auth.sign_in" | "auth.sign_in_failed" | "auth.locked" | "auth.sign_out" | "auth.password_reset";

export function auditor(pool: Pool, organizationSlug: string) {
  return async function record(
    action: AuthEvent,
    who: { userId?: string | null; email?: string | null },
    details: Record<string, unknown> = {},
  ): Promise<void> {
    const client = await pool.connect().catch(() => null);
    if (!client) return;
    try {
      await client.query("BEGIN");
      let tenant = process.env.ERP_TENANT_ID;
      if (!tenant) {
        const found = await client.query("SELECT tenant_id FROM erp.tenant WHERE code = $1", [organizationSlug]);
        tenant = found.rows[0]?.tenant_id as string | undefined;
      }
      if (!tenant) throw new Error("no ERP tenant for the organization; set ERP_TENANT_ID");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenant]);
      await client.query(
        `INSERT INTO erp.audit_log(tenant_id, actor_user_id, actor_role_code, action, entity_type, entity_id, details)
         SELECT $1::uuid, u.user_id, r.code, $2, 'session', $3, $4::jsonb
           FROM (SELECT 1) one
           LEFT JOIN erp.app_user u ON u.tenant_id = $1::uuid AND (u.auth_subject = $3 OR ($3 IS NULL AND lower(u.email) = lower($5)))
           LEFT JOIN erp.role r ON r.role_id = u.role_id
          LIMIT 1`,
        [tenant, action, who.userId ?? null, JSON.stringify({ ...details, email: who.email ?? null }), who.email ?? null],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      console.error(`[auth] could not write the audit row ${action}:`, (error as Error).message);
    } finally {
      client.release();
    }
  };
}
