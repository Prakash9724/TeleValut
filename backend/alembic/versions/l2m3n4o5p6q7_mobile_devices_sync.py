"""Add mobile sync columns to devices table.

Revision ID: l2m3n4o5p6q7
Revises: k1l2m3n4o5p6
Create Date: 2026-12-04 13:38:00.000000
"""

from alembic import op
import sqlalchemy as sa
from sqlalchemy import inspect


revision = "l2m3n4o5p6q7"
down_revision = "k1l2m3n4o5p6"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = inspect(bind)
    existing_cols = {col["name"] for col in inspector.get_columns("devices")}

    if "model" not in existing_cols:
        op.add_column("devices", sa.Column("model", sa.String(length=255), nullable=True))
    if "platform" not in existing_cols:
        op.add_column(
            "devices",
            sa.Column("platform", sa.String(length=32), nullable=False, server_default="android"),
        )
    if "app_version" not in existing_cols:
        op.add_column("devices", sa.Column("app_version", sa.String(length=32), nullable=True))
    if "auto_backup_enabled" not in existing_cols:
        op.add_column(
            "devices",
            sa.Column("auto_backup_enabled", sa.Boolean(), nullable=False, server_default=sa.text("1")),
        )
    if "pending_sync_count" not in existing_cols:
        op.add_column(
            "devices",
            sa.Column("pending_sync_count", sa.Integer(), nullable=False, server_default=sa.text("0")),
        )


def downgrade() -> None:
    bind = op.get_bind()
    inspector = inspect(bind)
    existing_cols = {col["name"] for col in inspector.get_columns("devices")}

    for col in ("pending_sync_count", "auto_backup_enabled", "app_version", "platform", "model"):
        if col in existing_cols:
            op.drop_column("devices", col)
