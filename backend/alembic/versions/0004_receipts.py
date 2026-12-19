"""receipt photos"""

import sqlalchemy as sa
from alembic import op

revision = "0004"
down_revision = "0003"


def upgrade() -> None:
    op.create_table(
        "receipts",
        sa.Column("user_id", sa.Uuid(), primary_key=True),
        sa.Column("entry_id", sa.Uuid(), primary_key=True),
        sa.Column("data_enc", sa.LargeBinary(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("receipts")
