"""company profile and monthly declarations"""

import sqlalchemy as sa
from alembic import op

revision = "0002"
down_revision = "0001"


def upgrade() -> None:
    op.create_table(
        "companies",
        sa.Column("user_id", sa.Uuid(), primary_key=True),
        sa.Column("data_enc", sa.LargeBinary(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_table(
        "declarations",
        sa.Column("user_id", sa.Uuid(), primary_key=True),
        sa.Column("period", sa.String(7), primary_key=True),
        sa.Column("data_enc", sa.LargeBinary(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("declarations")
    op.drop_table("companies")
