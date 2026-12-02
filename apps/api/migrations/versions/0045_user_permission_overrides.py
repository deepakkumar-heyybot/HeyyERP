"""Per-person changes to a role's access (FR-ADM-02): extras added, or role access removed.

A person's permissions and modules are their role's, plus each GRANT here, minus each DENY here.
A role change keeps these rows, so the person sees them again if the role changes back.
"""

from alembic import op

revision = "0045"
down_revision = "0044"

UPGRADE = (
    """CREATE TABLE erp.user_access_override (
    tenant_id uuid NOT NULL REFERENCES erp.tenant (tenant_id),
    user_id uuid NOT NULL,
    kind text NOT NULL CHECK (kind IN ('PERMISSION', 'MODULE')),
    code text NOT NULL,
    effect text NOT NULL CHECK (effect IN ('GRANT', 'DENY')),
    changed_by uuid,
    changed_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, kind, code),
    FOREIGN KEY (tenant_id, user_id) REFERENCES erp.app_user (tenant_id, user_id)
)""",
    "CREATE INDEX ix_user_access_override_tenant ON erp.user_access_override (tenant_id, user_id)",
    "ALTER TABLE erp.user_access_override ENABLE ROW LEVEL SECURITY",
    "CREATE POLICY tenant_isolation ON erp.user_access_override USING "
    "(tenant_id = erp.current_tenant_id()) WITH CHECK (tenant_id = erp.current_tenant_id())",
    "GRANT SELECT, INSERT, UPDATE, DELETE ON erp.user_access_override TO heyyerp_app_rw",
)


def upgrade() -> None:
    for statement in UPGRADE:
        op.execute(statement)


def downgrade() -> None:
    op.execute("DROP TABLE erp.user_access_override")
