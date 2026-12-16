"""Sources selected for the admin assistant and their citation fragments."""
from alembic import op
import sqlalchemy as sa

revision = "0003_sag2"
down_revision = "0002_task_collaboration"
branch_labels = None
depends_on = None


def upgrade() -> None:
    existing = set(sa.inspect(op.get_bind()).get_table_names())
    if "sag_sources" not in existing:
        op.create_table(
            "sag_sources",
            sa.Column("id", sa.String(36), primary_key=True),
            sa.Column("kind", sa.String(16), nullable=False),
            sa.Column("title", sa.String(200), nullable=False),
            sa.Column("url", sa.String(2048)),
            sa.Column("fingerprint", sa.String(64), unique=True),
            sa.Column("document_id", sa.String(36), sa.ForeignKey("documents.id", ondelete="CASCADE"), unique=True),
            sa.Column("document_type", sa.String(20)),
            sa.Column("revision_id", sa.String(36)),
            sa.Column("enabled", sa.Boolean(), nullable=False),
            sa.Column("chunk_count", sa.Integer(), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        )
    if "sag_chunks" not in existing:
        op.create_table(
            "sag_chunks",
            sa.Column("source_id", sa.String(36), sa.ForeignKey("sag_sources.id", ondelete="CASCADE"), primary_key=True),
            sa.Column("ordinal", sa.Integer(), primary_key=True),
            sa.Column("section", sa.String(300)),
            sa.Column("body", sa.Text(), nullable=False),
        )


def downgrade() -> None:
    op.drop_table("sag_chunks")
    op.drop_table("sag_sources")
