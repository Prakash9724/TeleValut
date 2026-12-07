"""Add sync_runs and sync_items tables for P5 unified Sync & Backup experience.

Revision ID: n4o5p6q7r8s9
Revises: m3n4o5p6q7r8
Create Date: 2026-12-05 12:45:00.000000
"""

from alembic import op
import sqlalchemy as sa
from sqlalchemy import inspect


revision = "n4o5p6q7r8s9"
down_revision = "m3n4o5p6q7r8"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = inspect(bind)
    tables = set(inspector.get_table_names())

    if "sync_runs" not in tables:
        op.create_table(
            "sync_runs",
            sa.Column("id", sa.String(length=36), primary_key=True),
            sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
            sa.Column("source", sa.String(length=255), nullable=False),
            sa.Column("source_id", sa.String(length=128), nullable=True),
            sa.Column("type", sa.String(length=16), nullable=False, server_default="import"),
            sa.Column("job_id", sa.String(length=36), nullable=True),
            sa.Column("started_at", sa.DateTime(), nullable=False),
            sa.Column("finished_at", sa.DateTime(), nullable=True),
            sa.Column("status", sa.String(length=32), nullable=False, server_default="running"),
            sa.Column("phase", sa.String(length=32), nullable=False, server_default="counting"),
            sa.Column("total_count", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("synced_count", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("photo_count", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("video_count", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("document_count", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("audio_count", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("other_count", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("bytes_total", sa.BigInteger(), nullable=False, server_default="0"),
            sa.Column("failed_count", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("skipped_count", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("items_per_s", sa.Float(), nullable=False, server_default="0"),
            sa.Column("eta_seconds", sa.Float(), nullable=True),
            sa.Column("error_summary", sa.Text(), nullable=True),
        )
        op.create_index("ix_sync_runs_user_id", "sync_runs", ["user_id"])
        op.create_index("ix_sync_runs_source_id", "sync_runs", ["source_id"])
        op.create_index("ix_sync_runs_job_id", "sync_runs", ["job_id"])
        op.create_index("ix_sync_runs_started_at", "sync_runs", ["started_at"])
        op.create_index("ix_sync_runs_status", "sync_runs", ["status"])
        op.create_index("ix_sync_runs_user_started", "sync_runs", ["user_id", "started_at"])

    if "sync_items" not in tables:
        op.create_table(
            "sync_items",
            sa.Column("id", sa.String(length=36), primary_key=True),
            sa.Column("run_id", sa.String(length=36), sa.ForeignKey("sync_runs.id", ondelete="CASCADE"), nullable=False),
            sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
            sa.Column("file_id", sa.String(length=36), nullable=True),
            sa.Column("file_ref", sa.String(length=255), nullable=True),
            sa.Column("name", sa.String(length=255), nullable=False),
            sa.Column("kind", sa.String(length=32), nullable=False, server_default="other"),
            sa.Column("size", sa.BigInteger(), nullable=False, server_default="0"),
            sa.Column("status", sa.String(length=32), nullable=False, server_default="synced"),
            sa.Column("error_code", sa.String(length=64), nullable=True),
            sa.Column("error_message", sa.Text(), nullable=True),
            sa.Column("processed_at", sa.DateTime(), nullable=False),
        )
        op.create_index("ix_sync_items_run_status", "sync_items", ["run_id", "status"])
        op.create_index("ix_sync_items_run_processed", "sync_items", ["run_id", "processed_at"])
        op.create_index("ix_sync_items_user_status", "sync_items", ["user_id", "status"])


def downgrade() -> None:
    bind = op.get_bind()
    inspector = inspect(bind)
    tables = set(inspector.get_table_names())
    if "sync_items" in tables:
        op.drop_table("sync_items")
    if "sync_runs" in tables:
        op.drop_table("sync_runs")
