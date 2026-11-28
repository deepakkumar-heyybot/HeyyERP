"""Customer portal logins (BRD FR-SAL-10): a sign-in linked to one customer, not an ERP user."""

from alembic import op

revision = "0044"
down_revision = "0043"

UPGRADE = (
    """CREATE TABLE erp.portal_user (
    portal_user_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES erp.tenant (tenant_id),
    customer_id uuid NOT NULL,
    auth_subject text NOT NULL,
    email text NOT NULL CHECK (email = lower(email)),
    name text NOT NULL,
    active boolean NOT NULL DEFAULT true,
    created_by uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, auth_subject),
    UNIQUE (tenant_id, email),
    FOREIGN KEY (tenant_id, customer_id) REFERENCES erp.customer (tenant_id, customer_id),
    FOREIGN KEY (tenant_id, created_by) REFERENCES erp.app_user (tenant_id, user_id)
)""",
    "CREATE INDEX ix_portal_user_customer ON erp.portal_user (tenant_id, customer_id)",
    "CREATE INDEX ix_portal_user_created_by ON erp.portal_user (tenant_id, created_by)",
    "ALTER TABLE erp.portal_user ENABLE ROW LEVEL SECURITY",
    "CREATE POLICY tenant_isolation ON erp.portal_user USING "
    "(tenant_id = erp.current_tenant_id()) WITH CHECK (tenant_id = erp.current_tenant_id())",
    "GRANT SELECT, INSERT, UPDATE, DELETE ON erp.portal_user TO heyyerp_app_rw",
)


def upgrade() -> None:
    for statement in UPGRADE:
        op.execute(statement)


def downgrade() -> None:
    op.execute("DROP TABLE erp.portal_user")
