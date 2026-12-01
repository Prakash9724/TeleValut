"""Tier 1 Feature T1-2: Integrity checks, health scores, and denormalized columns

Revision ID: g7h8i9j0k1l2
Revises: f6g7h8i9j0k1
Create Date: 2026-11-23 15:00:00.000000
"""
from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa

revision: str = 'g7h8i9j0k1l2'
down_revision: Union[str, Sequence[str], None] = 'f6g7h8i9j0k1'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = inspector.get_table_names()

    # 1. integrity_checks table
    if 'integrity_checks' not in tables:
        op.create_table(
            'integrity_checks',
            sa.Column('id', sa.String(length=36), primary_key=True),
            sa.Column('user_id', sa.Integer(), sa.ForeignKey('users.id', ondelete='CASCADE'), nullable=False),
            sa.Column('file_id', sa.String(length=36), sa.ForeignKey('files.id', ondelete='CASCADE'), nullable=False),
            sa.Column('part_id', sa.String(length=36), sa.ForeignKey('file_parts.id', ondelete='CASCADE'), nullable=True),
            sa.Column('check_type', sa.String(length=16), nullable=False),
            sa.Column('result', sa.String(length=32), nullable=False),
            sa.Column('bytes_checked', sa.BigInteger(), nullable=False, server_default='0'),
            sa.Column('duration_ms', sa.Integer(), nullable=False, server_default='0'),
            sa.Column('error', sa.Text(), nullable=True),
            sa.Column('checked_at', sa.DateTime(), nullable=False),
        )
        op.create_index('ix_integrity_checks_user_id', 'integrity_checks', ['user_id'])
        op.create_index('ix_integrity_checks_file_id', 'integrity_checks', ['file_id'])
        op.create_index('ix_integrity_checks_part_id', 'integrity_checks', ['part_id'])
        op.create_index('ix_integrity_checks_result', 'integrity_checks', ['result'])
        op.create_index('ix_integrity_checks_checked_at', 'integrity_checks', ['checked_at'])
        op.create_index('ix_integrity_part_checked', 'integrity_checks', ['part_id', 'checked_at'])
        op.create_index('ix_integrity_file_checked', 'integrity_checks', ['file_id', 'checked_at'])
        op.create_index('ix_integrity_user_checked', 'integrity_checks', ['user_id', 'checked_at'])
        op.create_index('ix_integrity_result_checked', 'integrity_checks', ['result', 'checked_at'])

    # 2. Add denormalized columns on files
    file_cols = [c['name'] for c in inspector.get_columns('files')]
    if 'last_verified_at' not in file_cols:
        op.add_column('files', sa.Column('last_verified_at', sa.DateTime(), nullable=True))
        op.create_index('ix_files_last_verified_at', 'files', ['last_verified_at'])
    if 'last_check_result' not in file_cols:
        op.add_column('files', sa.Column('last_check_result', sa.String(length=32), nullable=True))
    if 'consecutive_failures' not in file_cols:
        op.add_column('files', sa.Column('consecutive_failures', sa.Integer(), nullable=False, server_default='0'))
    if 'is_lost' not in file_cols:
        op.add_column('files', sa.Column('is_lost', sa.Boolean(), nullable=False, server_default='0'))

    # 3. Add denormalized columns on file_parts
    if 'file_parts' in tables:
        part_cols = [c['name'] for c in inspector.get_columns('file_parts')]
        if 'last_verified_at' not in part_cols:
            op.add_column('file_parts', sa.Column('last_verified_at', sa.DateTime(), nullable=True))
            op.create_index('ix_file_parts_last_verified_at', 'file_parts', ['last_verified_at'])
        if 'last_check_result' not in part_cols:
            op.add_column('file_parts', sa.Column('last_check_result', sa.String(length=32), nullable=True))
        if 'consecutive_failures' not in part_cols:
            op.add_column('file_parts', sa.Column('consecutive_failures', sa.Integer(), nullable=False, server_default='0'))

    # 4. Add user integrity settings on users
    user_cols = [c['name'] for c in inspector.get_columns('users')]
    if 'integrity_enabled' not in user_cols:
        op.add_column('users', sa.Column('integrity_enabled', sa.Boolean(), nullable=False, server_default='1'))
    if 'integrity_daily_budget_bytes' not in user_cols:
        op.add_column('users', sa.Column('integrity_daily_budget_bytes', sa.BigInteger(), nullable=False, server_default='5368709120'))
    if 'integrity_window_start' not in user_cols:
        op.add_column('users', sa.Column('integrity_window_start', sa.String(length=5), nullable=False, server_default='01:00'))
    if 'integrity_window_end' not in user_cols:
        op.add_column('users', sa.Column('integrity_window_end', sa.String(length=5), nullable=False, server_default='06:00'))
    if 'integrity_max_concurrent' not in user_cols:
        op.add_column('users', sa.Column('integrity_max_concurrent', sa.Integer(), nullable=False, server_default='1'))
    if 'integrity_bytes_checked_today' not in user_cols:
        op.add_column('users', sa.Column('integrity_bytes_checked_today', sa.BigInteger(), nullable=False, server_default='0'))
    if 'integrity_budget_date' not in user_cols:
        op.add_column('users', sa.Column('integrity_budget_date', sa.String(length=10), nullable=True))
    if 'last_integrity_run_at' not in user_cols:
        op.add_column('users', sa.Column('last_integrity_run_at', sa.DateTime(), nullable=True))


def downgrade() -> None:
    pass
