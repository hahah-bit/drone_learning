"""Hardware books with publishable, illustrated entries."""
from alembic import op
import sqlalchemy as sa

revision = "0006_hardware"
down_revision = "0005_flows"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # On a fresh install 0001 already created all columns from current metadata.
    inspector = sa.inspect(op.get_bind())
    if "template" not in {col["name"] for col in inspector.get_columns("courses")}:
        op.add_column("courses", sa.Column("template", sa.String(16), server_default="standard", nullable=False))
    if not inspector.has_table("hardware"):
        op.create_table(
            "hardware",
            sa.Column("id", sa.String(36), primary_key=True),
            sa.Column("book_id", sa.String(36), sa.ForeignKey("courses.id"), nullable=False, index=True),
            sa.Column("draft", sa.JSON(), nullable=False),
            sa.Column("draft_asset_id", sa.String(36), sa.ForeignKey("assets.id"), index=True),
            sa.Column("snapshot", sa.JSON(none_as_null=True)),
            sa.Column("published_asset_id", sa.String(36), sa.ForeignKey("assets.id"), index=True),
            sa.Column("version", sa.Integer(), nullable=False),
            sa.Column("published_version", sa.Integer()),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("deleted_at", sa.DateTime(timezone=True)),
        )


def downgrade() -> None:
    op.drop_table("hardware")
    op.drop_column("courses", "template")
