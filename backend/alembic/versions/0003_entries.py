"""cash book entries"""

import sqlalchemy as sa
from alembic import op

revision = "0003"
down_revision = "0002"


def upgrade() -> None:
    op.create_table(
        "entries",
        sa.Column("user_id", sa.Uuid(), primary_key=True),
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("day", sa.Date(), nullable=False),
        sa.Column("data_enc", sa.LargeBinary(), nullable=False),
    )
    op.create_index("ix_entries_day", "entries", ["day"])


def downgrade() -> None:
    op.drop_table("entries")
