"""PPAP trackers and SPC characteristics with their readings (BRD FR-QA-06)."""

from alembic import op

revision = "0043"
down_revision = "0042"

TABLES = (
    """CREATE TABLE erp.ppap (
    ppap_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES erp.tenant (tenant_id),
    customer_id uuid NOT NULL,
    item_id uuid NOT NULL,
    level integer NOT NULL CHECK (level BETWEEN 1 AND 5),
    revision text NOT NULL,
    reason text NOT NULL,
    status text NOT NULL DEFAULT 'OPEN' CHECK (status IN
        ('OPEN', 'SUBMITTED', 'APPROVED', 'INTERIM', 'REJECTED')),
    due_date date,
    submitted_on date,
    decided_on date,
    remarks text,
    created_by uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, ppap_id),
    UNIQUE (tenant_id, customer_id, item_id, revision),
    FOREIGN KEY (tenant_id, customer_id) REFERENCES erp.customer (tenant_id, customer_id),
    FOREIGN KEY (tenant_id, item_id) REFERENCES erp.item (tenant_id, item_id),
    FOREIGN KEY (tenant_id, created_by) REFERENCES erp.app_user (tenant_id, user_id)
)""",
    "CREATE INDEX ix_ppap_item ON erp.ppap (tenant_id, item_id)",
    "CREATE INDEX ix_ppap_created_by ON erp.ppap (tenant_id, created_by)",
    """CREATE TABLE erp.ppap_element (
    element_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES erp.tenant (tenant_id),
    ppap_id uuid NOT NULL,
    element_no integer NOT NULL CHECK (element_no BETWEEN 1 AND 18),
    status text NOT NULL DEFAULT 'PENDING' CHECK (status IN
        ('PENDING', 'READY', 'NOT_APPLICABLE')),
    note text,
    updated_by uuid,
    updated_at timestamptz,
    UNIQUE (tenant_id, ppap_id, element_no),
    FOREIGN KEY (tenant_id, ppap_id) REFERENCES erp.ppap (tenant_id, ppap_id),
    FOREIGN KEY (tenant_id, updated_by) REFERENCES erp.app_user (tenant_id, user_id)
)""",
    "CREATE INDEX ix_ppap_element_by ON erp.ppap_element (tenant_id, updated_by)",
    """CREATE TABLE erp.spc_characteristic (
    characteristic_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES erp.tenant (tenant_id),
    unit_id uuid NOT NULL,
    item_id uuid NOT NULL,
    name text NOT NULL,
    uom text NOT NULL,
    nominal numeric(18,6),
    lsl numeric(18,6),
    usl numeric(18,6),
    subgroup_size integer NOT NULL CHECK (subgroup_size BETWEEN 1 AND 10),
    active boolean NOT NULL DEFAULT true,
    CHECK (usl > lsl),
    UNIQUE (tenant_id, characteristic_id),
    UNIQUE (tenant_id, unit_id, item_id, name),
    FOREIGN KEY (tenant_id, unit_id) REFERENCES erp.unit (tenant_id, unit_id),
    FOREIGN KEY (tenant_id, item_id) REFERENCES erp.item (tenant_id, item_id)
)""",
    "CREATE INDEX ix_spc_characteristic_item ON erp.spc_characteristic (tenant_id, item_id)",
    """CREATE TABLE erp.spc_subgroup (
    subgroup_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES erp.tenant (tenant_id),
    characteristic_id uuid NOT NULL,
    seq bigint GENERATED ALWAYS AS IDENTITY,
    taken_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    readings jsonb NOT NULL,
    lot_no text,
    note text,
    excluded_reason text,
    entered_by uuid,
    FOREIGN KEY (tenant_id, characteristic_id)
        REFERENCES erp.spc_characteristic (tenant_id, characteristic_id),
    FOREIGN KEY (tenant_id, entered_by) REFERENCES erp.app_user (tenant_id, user_id)
)""",
    "CREATE INDEX ix_spc_subgroup_char ON erp.spc_subgroup (tenant_id, characteristic_id, seq)",
    "CREATE INDEX ix_spc_subgroup_by ON erp.spc_subgroup (tenant_id, entered_by)",
)
NAMES = ("ppap", "ppap_element", "spc_characteristic", "spc_subgroup")


def upgrade() -> None:
    for statement in TABLES:
        op.execute(statement)
    for table in NAMES:
        op.execute(f"ALTER TABLE erp.{table} ENABLE ROW LEVEL SECURITY")
        op.execute(f"CREATE POLICY tenant_isolation ON erp.{table} USING "
                   "(tenant_id = erp.current_tenant_id()) "
                   "WITH CHECK (tenant_id = erp.current_tenant_id())")
        op.execute(f"GRANT SELECT, INSERT, UPDATE, DELETE ON erp.{table} TO heyyerp_app_rw")
    op.execute("ALTER TABLE erp.attachment DROP CONSTRAINT attachment_entity_type_check")
    op.execute("ALTER TABLE erp.attachment ADD CONSTRAINT attachment_entity_type_check "
               "CHECK (entity_type IN ('kaizen', 'breakdown', 'ppap_element'))")


def downgrade() -> None:
    op.execute("ALTER TABLE erp.attachment DROP CONSTRAINT attachment_entity_type_check")
    op.execute("ALTER TABLE erp.attachment ADD CONSTRAINT attachment_entity_type_check "
               "CHECK (entity_type IN ('kaizen', 'breakdown'))")
    for table in reversed(NAMES):
        op.execute(f"DROP TABLE erp.{table}")
