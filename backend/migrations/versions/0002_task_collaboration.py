"""Add board palettes, gateway members and acknowledgements of task goals."""
from alembic import op
import sqlalchemy as sa


revision = "0002_task_collaboration"
down_revision = "0001_initial"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # 0001 calls create_all() with current metadata on fresh databases.
    inspector = sa.inspect(op.get_bind())
    if "priority_colors" not in {c["name"] for c in inspector.get_columns("boards")}:
        op.add_column("boards", sa.Column("priority_colors", sa.JSON(), nullable=False, server_default="{}"))

    existing = {c["name"] for c in inspector.get_columns("tasks")}
    if "priority" not in existing:
        op.add_column("tasks", sa.Column("priority", sa.String(12), nullable=False, server_default="normal"))
    if "require_ack" not in existing:
        # Existing tasks opt in when shared. Avoid a backlog of old notifications.
        op.add_column("tasks", sa.Column("require_ack", sa.Boolean(), nullable=False, server_default=sa.false()))
    if "board_member_id" not in existing:
        op.add_column("tasks", sa.Column("board_member_id", sa.String(36)))
    if not inspector.has_table("board_members"):
        op.create_table(
            "board_members",
            sa.Column("id", sa.String(36), primary_key=True),
            sa.Column("username", sa.String(64), nullable=False, unique=True),
        )
    if not inspector.has_table("task_acknowledgements"):
        op.create_table(
            "task_acknowledgements",
            sa.Column("task_id", sa.String(36), sa.ForeignKey("tasks.id"), primary_key=True),
            sa.Column("member_id", sa.String(36), primary_key=True),
            sa.Column("acknowledged_at", sa.DateTime(timezone=True), nullable=False),
        )


def downgrade() -> None:
    op.drop_table("task_acknowledgements")
    op.drop_table("board_members")
    op.drop_column("tasks", "board_member_id")
    op.drop_column("tasks", "require_ack")
    op.drop_column("tasks", "priority")
    op.drop_column("boards", "priority_colors")
