"""Milestones, draft snapshots and references to uploaded media."""
from alembic import op
import sqlalchemy as sa

revision = "0005_flows"
down_revision = "0004_books"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # 0001 already creates the current metadata on fresh installations.
    existing = set(sa.inspect(op.get_bind()).get_table_names())
    if "flows" not in existing:
        op.create_table(
            "flows",
            sa.Column("id", sa.String(36), primary_key=True),
            sa.Column("draft", sa.JSON(), nullable=False),
            sa.Column("snapshot", sa.JSON(none_as_null=True)),
            sa.Column("version", sa.Integer(), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("published_at", sa.DateTime(timezone=True)),
            sa.Column("deleted_at", sa.DateTime(timezone=True)),
        )
    if "flow_asset_references" not in existing:
        op.create_table(
            "flow_asset_references",
            sa.Column("asset_id", sa.String(36), sa.ForeignKey("assets.id"), primary_key=True),
            sa.Column("flow_id", sa.String(36), sa.ForeignKey("flows.id", ondelete="CASCADE"), primary_key=True),
            sa.Column("published", sa.Boolean(), primary_key=True),
        )
        op.create_index("ix_flow_asset_references_flow_id", "flow_asset_references", ["flow_id"])


def downgrade() -> None:
    op.drop_table("flow_asset_references")
    op.drop_table("flows")
