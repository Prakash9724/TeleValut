"""Add canonical category and subtype columns and composite index to files.

Revision ID: m3n4o5p6q7r8
Revises: l2m3n4o5p6q7
Create Date: 2026-12-05 11:42:00.000000
"""

from alembic import op
import sqlalchemy as sa
from sqlalchemy import inspect


revision = "m3n4o5p6q7r8"
down_revision = "l2m3n4o5p6q7"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = inspect(bind)
    existing_cols = {col["name"] for col in inspector.get_columns("files")}
    existing_indexes = {idx["name"] for idx in inspector.get_indexes("files")}

    if "category" not in existing_cols:
        op.add_column(
            "files",
            sa.Column("category", sa.String(length=32), nullable=False, server_default="other"),
        )
    if "subtype" not in existing_cols:
        op.add_column(
            "files",
            sa.Column("subtype", sa.String(length=32), nullable=False, server_default="other"),
        )
    if "ix_files_category" not in existing_indexes:
        op.create_index("ix_files_category", "files", ["category"])
    if "ix_files_subtype" not in existing_indexes:
        op.create_index("ix_files_subtype", "files", ["subtype"])
    if "ix_files_user_cat_deleted_locked" not in existing_indexes:
        op.create_index(
            "ix_files_user_cat_deleted_locked",
            "files",
            ["user_id", "category", "deleted_at", "is_locked"],
        )


def downgrade() -> None:
    bind = op.get_bind()
    inspector = inspect(bind)
    existing_cols = {col["name"] for col in inspector.get_columns("files")}
    existing_indexes = {idx["name"] for idx in inspector.get_indexes("files")}

    for idx_name in ("ix_files_user_cat_deleted_locked", "ix_files_subtype", "ix_files_category"):
        if idx_name in existing_indexes:
            op.drop_index(idx_name, table_name="files")
    for col_name in ("subtype", "category"):
        if col_name in existing_cols:
            op.drop_column("files", col_name)
