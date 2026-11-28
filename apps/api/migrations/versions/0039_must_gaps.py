"""t90 and specific gravity in batch QA (FR-QA-03), purchase returns with their debit note
(FR-PRC-08) and the proposed price of an asset awaiting approval to be sold (FR-SAL-08).

Returns raised before this revision have no lines; they are filled from the rejected receipt lines.
"""

from alembic import op

revision = "0039"
down_revision = "0038"

UPGRADE = (
    """ALTER TABLE erp.compound
    ADD COLUMN t90_min numeric(8,2) CHECK (t90_min > 0),
    ADD COLUMN t90_max numeric(8,2) CHECK (t90_max > 0),
    ADD COLUMN sg_min numeric(6,3) CHECK (sg_min > 0),
    ADD COLUMN sg_max numeric(6,3) CHECK (sg_max > 0),
    ADD CONSTRAINT ck_compound_t90 CHECK (t90_max >= t90_min),
    ADD CONSTRAINT ck_compound_sg CHECK (sg_max >= sg_min)""",
    """ALTER TABLE erp.compound_batch
    ADD COLUMN t90_minutes numeric(8,2) CHECK (t90_minutes > 0),
    ADD COLUMN specific_gravity numeric(6,3) CHECK (specific_gravity > 0)""",
    """ALTER TABLE erp.purchase_return
    ADD COLUMN taxable_amount numeric(18,2) CHECK (taxable_amount >= 0),
    ADD COLUMN tax_amount numeric(18,2) CHECK (tax_amount >= 0),
    ADD COLUMN issued_at timestamptz,
    ADD COLUMN issued_by uuid,
    ADD COLUMN applied_bill_id uuid,
    ADD COLUMN applied_journal_id uuid,
    ADD COLUMN applied_at timestamptz,
    ADD CONSTRAINT fk_return_issued_by FOREIGN KEY (tenant_id, issued_by)
        REFERENCES erp.app_user(tenant_id, user_id),
    ADD CONSTRAINT fk_return_bill FOREIGN KEY (tenant_id, applied_bill_id)
        REFERENCES erp.supplier_bill(tenant_id, bill_id),
    ADD CONSTRAINT fk_return_journal FOREIGN KEY (tenant_id, applied_journal_id)
        REFERENCES erp.journal(tenant_id, journal_id)""",
    "CREATE UNIQUE INDEX uq_return_debit_note ON erp.purchase_return (tenant_id, debit_note_no)",
    "CREATE INDEX ix_purchase_return_issued_by ON erp.purchase_return (tenant_id, issued_by)",
    "CREATE INDEX ix_purchase_return_bill ON erp.purchase_return (tenant_id, applied_bill_id)",
    "CREATE INDEX ix_purchase_return_journal ON erp.purchase_return "
    "(tenant_id, applied_journal_id)",
    "ALTER TABLE erp.fixed_asset ADD COLUMN proposed_sale_value numeric(18,2) "
    "CHECK (proposed_sale_value >= 0)",
    """INSERT INTO erp.purchase_return_line(tenant_id, return_id, grn_line_id, lot_id, quantity,
        reason)
    SELECT l.tenant_id, r.return_id, l.grn_line_id, l.lot_id, l.rejected_qty,
        'Rejected at incoming QA'
    FROM erp.grn_line l JOIN erp.purchase_return r ON r.grn_id = l.grn_id
    WHERE l.rejected_qty > 0 AND NOT EXISTS (
        SELECT 1 FROM erp.purchase_return_line x WHERE x.grn_line_id = l.grn_line_id)""",
)


def upgrade() -> None:
    for statement in UPGRADE:
        op.execute(statement)


def downgrade() -> None:
    op.execute("ALTER TABLE erp.fixed_asset DROP COLUMN proposed_sale_value")
    op.execute("ALTER TABLE erp.purchase_return DROP COLUMN applied_at, DROP COLUMN "
               "applied_journal_id, DROP COLUMN applied_bill_id, DROP COLUMN issued_by, "
               "DROP COLUMN issued_at, DROP COLUMN tax_amount, DROP COLUMN taxable_amount")
    op.execute("DROP INDEX IF EXISTS erp.uq_return_debit_note")
    op.execute("ALTER TABLE erp.compound_batch DROP COLUMN specific_gravity, "
               "DROP COLUMN t90_minutes")
    op.execute("ALTER TABLE erp.compound DROP COLUMN sg_max, DROP COLUMN sg_min, "
               "DROP COLUMN t90_max, DROP COLUMN t90_min")
