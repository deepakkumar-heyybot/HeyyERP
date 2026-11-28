"""The sales mailbox watcher (BRD FR-SAL-04).

* schedule_sender: which customer an e-mail address sends schedules for.
* mail_intake: one row for each message handled from a known sender, so it is read once.
"""

from alembic import op

revision = "0042"
down_revision = "0041"

UPGRADE = (
    """CREATE TABLE erp.schedule_sender (
    tenant_id uuid NOT NULL REFERENCES erp.tenant (tenant_id),
    address text NOT NULL CHECK (address = lower(address)),
    customer_id uuid NOT NULL,
    created_by uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, address),
    FOREIGN KEY (tenant_id, customer_id) REFERENCES erp.customer (tenant_id, customer_id),
    FOREIGN KEY (tenant_id, created_by) REFERENCES erp.app_user (tenant_id, user_id)
)""",
    "CREATE INDEX ix_schedule_sender_customer ON erp.schedule_sender (tenant_id, customer_id)",
    "CREATE INDEX ix_schedule_sender_created_by ON erp.schedule_sender (tenant_id, created_by)",
    """CREATE TABLE erp.mail_intake (
    intake_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES erp.tenant (tenant_id),
    message_key text NOT NULL,
    sender text NOT NULL,
    subject text NOT NULL,
    outcome text NOT NULL CHECK (outcome IN ('PREVIEW', 'UNREADABLE')),
    import_id uuid,
    error text,
    received_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, message_key),
    FOREIGN KEY (tenant_id, import_id) REFERENCES erp.schedule_import (tenant_id, import_id)
)""",
    "CREATE INDEX ix_mail_intake_import ON erp.mail_intake (tenant_id, import_id)",
    "ALTER TABLE erp.schedule_sender ENABLE ROW LEVEL SECURITY",
    "ALTER TABLE erp.mail_intake ENABLE ROW LEVEL SECURITY",
    "CREATE POLICY tenant_isolation ON erp.schedule_sender USING "
    "(tenant_id = erp.current_tenant_id()) WITH CHECK (tenant_id = erp.current_tenant_id())",
    "CREATE POLICY tenant_isolation ON erp.mail_intake USING "
    "(tenant_id = erp.current_tenant_id()) WITH CHECK (tenant_id = erp.current_tenant_id())",
    "GRANT SELECT, INSERT, UPDATE, DELETE ON erp.schedule_sender TO heyyerp_app_rw",
    "GRANT SELECT, INSERT, UPDATE, DELETE ON erp.mail_intake TO heyyerp_app_rw",
)


def upgrade() -> None:
    for statement in UPGRADE:
        op.execute(statement)


def downgrade() -> None:
    op.execute("DROP TABLE erp.mail_intake")
    op.execute("DROP TABLE erp.schedule_sender")
