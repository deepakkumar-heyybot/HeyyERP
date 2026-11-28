"""Security (BRD 9.4): vendor PAN is stored encrypted, so its column must hold the sealed text.

Values already stored stay readable; `python -m heyyerp_api.cli encrypt-pans` seals them (it needs
DATA_ENCRYPTION_KEY, which a migration must not depend on).
"""

from alembic import op

revision = "0038"
down_revision = "0037"


def upgrade() -> None:
    op.execute("ALTER TABLE erp.vendor ALTER COLUMN pan TYPE text")


def downgrade() -> None:
    # Fails on purpose while sealed values exist: shortening the column would destroy them.
    op.execute("ALTER TABLE erp.vendor ALTER COLUMN pan TYPE varchar(10)")
