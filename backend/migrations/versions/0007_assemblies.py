"""Private assembly projects referencing the existing hardware books."""
from alembic import op
import sqlalchemy as sa

revision = "0007_assemblies"
down_revision = "0006_hardware"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # The initial migration also creates current metadata on fresh installs.
    if not sa.inspect(op.get_bind()).has_table("assemblies"):
        op.create_table(
            "assemblies",
            sa.Column("id", sa.String(36), primary_key=True),
            sa.Column("name", sa.String(150), nullable=False),
            sa.Column("notes", sa.Text(), nullable=False),
            sa.Column("lines", sa.JSON(), nullable=False),
            sa.Column("version", sa.Integer(), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("deleted_at", sa.DateTime(timezone=True)),
        )


def downgrade() -> None:
    op.drop_table("assemblies")
