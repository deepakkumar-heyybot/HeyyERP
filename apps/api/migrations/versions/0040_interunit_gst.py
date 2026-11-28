"""GST on inter-unit invoices and their e-invoice and e-way bill (BRD FR-SAL-06, FR-INV-07).

`lines` is the invoice as it was raised: item, quantity, taxable value, GST rate and tax. Invoices
raised before this revision keep no lines and no tax.
"""

from alembic import op

revision = "0040"
down_revision = "0039"

UPGRADE = (
    """ALTER TABLE erp.inter_unit_invoice
    ADD COLUMN IF NOT EXISTS irn_ack_no text,
    ADD COLUMN lines jsonb,
    ADD COLUMN irn_status text NOT NULL DEFAULT 'NONE' CHECK (irn_status IN
        ('NONE', 'QUEUED', 'GENERATED', 'FAILED', 'CANCELLED')),
    ADD COLUMN irn_ack_date timestamptz,
    ADD COLUMN signed_qr text,
    ADD COLUMN irn_cancelled_at timestamptz,
    ADD COLUMN ewb_valid_till timestamptz,
    ADD COLUMN ewb_vehicle_no text,
    ADD COLUMN ewb_distance_km integer CHECK (ewb_distance_km >= 0),
    ADD COLUMN ewb_transport_mode text CHECK (ewb_transport_mode IN
        ('ROAD', 'RAIL', 'AIR', 'SHIP')),
    ADD COLUMN gsp_error text,
    ADD COLUMN from_tax_journal_id uuid,
    ADD COLUMN to_tax_journal_id uuid,
    ADD CONSTRAINT fk_iu_from_tax_journal FOREIGN KEY (tenant_id, from_tax_journal_id)
        REFERENCES erp.journal(tenant_id, journal_id),
    ADD CONSTRAINT fk_iu_to_tax_journal FOREIGN KEY (tenant_id, to_tax_journal_id)
        REFERENCES erp.journal(tenant_id, journal_id)""",
    "CREATE INDEX ix_iu_from_tax_journal ON erp.inter_unit_invoice "
    "(tenant_id, from_tax_journal_id)",
    "CREATE INDEX ix_iu_to_tax_journal ON erp.inter_unit_invoice "
    "(tenant_id, to_tax_journal_id)",
)


def upgrade() -> None:
    for statement in UPGRADE:
        op.execute(statement)


def downgrade() -> None:
    op.execute("ALTER TABLE erp.inter_unit_invoice DROP COLUMN to_tax_journal_id, DROP COLUMN "
               "from_tax_journal_id, DROP COLUMN gsp_error, DROP COLUMN ewb_transport_mode, "
               "DROP COLUMN ewb_distance_km, DROP COLUMN ewb_vehicle_no, DROP COLUMN "
               "ewb_valid_till, DROP COLUMN irn_cancelled_at, DROP COLUMN signed_qr, "
               "DROP COLUMN irn_ack_date, DROP COLUMN irn_status, DROP COLUMN lines")
