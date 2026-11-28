"""Cycle-time standards for OEE (FR-MFG-11) and the details of a cash purchase (FR-PRC-09)."""

from alembic import op

revision = "0041"
down_revision = "0040"

UPGRADE = (
    "ALTER TABLE erp.mould ADD COLUMN cycle_seconds numeric(8,2) CHECK (cycle_seconds > 0), "
    "ADD COLUMN cavities integer NOT NULL DEFAULT 1 CHECK (cavities > 0)",
    "ALTER TABLE erp.machine ADD COLUMN ideal_cycle_seconds numeric(8,2) "
    "CHECK (ideal_cycle_seconds > 0)",
    """ALTER TABLE erp.cash_purchase
    ADD COLUMN supplier_name text,
    ADD COLUMN bill_no text,
    ADD COLUMN expense_account_id uuid,
    ADD COLUMN journal_id uuid,
    ADD COLUMN cancel_reason text,
    ADD CONSTRAINT fk_cash_account FOREIGN KEY (tenant_id, expense_account_id)
        REFERENCES erp.account(tenant_id, account_id),
    ADD CONSTRAINT fk_cash_journal FOREIGN KEY (tenant_id, journal_id)
        REFERENCES erp.journal(tenant_id, journal_id)""",
    "CREATE INDEX ix_cash_purchase_account ON erp.cash_purchase (tenant_id, expense_account_id)",
    "CREATE INDEX ix_cash_purchase_journal ON erp.cash_purchase (tenant_id, journal_id)",
    # one shop bill is entered once (a cancelled entry may be entered again)
    "CREATE UNIQUE INDEX uq_cash_purchase_bill ON erp.cash_purchase "
    "(tenant_id, lower(supplier_name), lower(bill_no)) WHERE status = 'RECORDED'",
)


def upgrade() -> None:
    for statement in UPGRADE:
        op.execute(statement)


def downgrade() -> None:
    op.execute("DROP INDEX erp.uq_cash_purchase_bill")
    op.execute("ALTER TABLE erp.cash_purchase DROP COLUMN cancel_reason, DROP COLUMN journal_id, "
               "DROP COLUMN expense_account_id, DROP COLUMN bill_no, DROP COLUMN supplier_name")
    op.execute("ALTER TABLE erp.machine DROP COLUMN ideal_cycle_seconds")
    op.execute("ALTER TABLE erp.mould DROP COLUMN cavities, DROP COLUMN cycle_seconds")
