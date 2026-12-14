"""Initial schema for drone_learning backend.

Revision ID: 0001_initial
Revises:
Create Date: 2026-12-14 00:00:00
"""
from __future__ import annotations

from alembic import op

import app.models  # noqa: F401 - register all ORM models on Base.metadata
from app.core.db import Base

revision = "0001_initial"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    Base.metadata.create_all(bind=bind)


def downgrade() -> None:
    bind = op.get_bind()
    Base.metadata.drop_all(bind=bind)
