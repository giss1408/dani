"""entry number, creation and cancellation time: a saved line is never rewritten or removed"""

import sqlalchemy as sa
from alembic import op

revision = "0005"
down_revision = "0004"


def upgrade() -> None:
    op.add_column("entries", sa.Column("seq", sa.Integer(), nullable=False, server_default="0"))
    op.add_column("entries", sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()))
    op.add_column("entries", sa.Column("cancelled_at", sa.DateTime(timezone=True)))
    op.execute("""UPDATE entries e SET seq = n.seq FROM (SELECT user_id, id, row_number() OVER (PARTITION BY user_id ORDER BY day, id) AS seq FROM entries) n
                  WHERE e.user_id = n.user_id AND e.id = n.id""")
    op.alter_column("entries", "seq", server_default=None)
    op.create_unique_constraint("uq_entry_number", "entries", ["user_id", "seq"])


def downgrade() -> None:
    op.drop_constraint("uq_entry_number", "entries")
    for name in ("cancelled_at", "created_at", "seq"):
        op.drop_column("entries", name)
