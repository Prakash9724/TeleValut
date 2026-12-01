"""Tier 1 Feature T1-3: Redundant Copy (Mirrors)

Revision ID: h8i9j0k1l2m3
Revises: g7h8i9j0k1l2
Create Date: 2026-11-24 12:12:00.000000
"""
from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa

revision: str = 'h8i9j0k1l2m3'
down_revision: Union[str, Sequence[str], None] = 'g7h8i9j0k1l2'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = inspector.get_table_names()

    # 1. mirror_targets table
    if 'mirror_targets' not in tables:
        op.create_table(
            'mirror_targets',
            sa.Column('id', sa.String(length=36), primary_key=True),
            sa.Column('user_id', sa.Integer(), sa.ForeignKey('users.id', ondelete='CASCADE'), nullable=False),
            sa.Column('name', sa.String(length=128), nullable=False),
            sa.Column('target_type', sa.String(length=32), nullable=False),
            sa.Column('status', sa.String(length=32), nullable=False, server_default='healthy'),
            sa.Column('is_enabled', sa.Boolean(), nullable=False, server_default=sa.true()),
            sa.Column('config_json', sa.Text(), nullable=False),
            sa.Column('scope_json', sa.Text(), nullable=True),
            sa.Column('schedule_type', sa.String(length=32), nullable=False, server_default='continuous'),
            sa.Column('schedule_time', sa.String(length=5), nullable=True),
            sa.Column('bandwidth_limit_kbps', sa.Integer(), nullable=False, server_default='0'),
            sa.Column('delete_policy', sa.String(length=32), nullable=False, server_default='never'),
            sa.Column('retention_days', sa.Integer(), nullable=False, server_default='30'),
            sa.Column('encryption_enabled', sa.Boolean(), nullable=False, server_default=sa.false()),
            sa.Column('encryption_salt', sa.String(length=64), nullable=True),
            sa.Column('encryption_key_check', sa.String(length=128), nullable=True),
            sa.Column('total_items', sa.Integer(), nullable=False, server_default='0'),
            sa.Column('mirrored_items', sa.Integer(), nullable=False, server_default='0'),
            sa.Column('failed_items', sa.Integer(), nullable=False, server_default='0'),
            sa.Column('total_bytes', sa.BigInteger(), nullable=False, server_default='0'),
            sa.Column('mirrored_bytes', sa.BigInteger(), nullable=False, server_default='0'),
            sa.Column('last_run_at', sa.DateTime(), nullable=True),
            sa.Column('last_error', sa.Text(), nullable=True),
            sa.Column('created_at', sa.DateTime(), nullable=False),
            sa.Column('updated_at', sa.DateTime(), nullable=False),
        )
        op.create_index('ix_mirror_targets_user_id', 'mirror_targets', ['user_id'])
        op.create_index('ix_mirror_targets_status', 'mirror_targets', ['status'])

    # 2. mirror_items table
    if 'mirror_items' not in tables:
        op.create_table(
            'mirror_items',
            sa.Column('id', sa.String(length=36), primary_key=True),
            sa.Column('target_id', sa.String(length=36), sa.ForeignKey('mirror_targets.id', ondelete='CASCADE'), nullable=False),
            sa.Column('file_id', sa.String(length=36), sa.ForeignKey('files.id', ondelete='CASCADE'), nullable=False),
            sa.Column('part_id', sa.String(length=36), sa.ForeignKey('file_parts.id', ondelete='CASCADE'), nullable=True),
            sa.Column('object_key', sa.String(length=512), nullable=False),
            sa.Column('status', sa.String(length=32), nullable=False, server_default='pending'),
            sa.Column('part_sha256', sa.String(length=64), nullable=False),
            sa.Column('bytes_transferred', sa.BigInteger(), nullable=False, server_default='0'),
            sa.Column('consecutive_failures', sa.Integer(), nullable=False, server_default='0'),
            sa.Column('last_error', sa.Text(), nullable=True),
            sa.Column('mirrored_at', sa.DateTime(), nullable=True),
            sa.Column('last_verified_at', sa.DateTime(), nullable=True),
            sa.Column('deleted_from_source_at', sa.DateTime(), nullable=True),
            sa.Column('created_at', sa.DateTime(), nullable=False),
            sa.Column('updated_at', sa.DateTime(), nullable=False),
            sa.UniqueConstraint('target_id', 'file_id', 'part_id', name='uq_mirror_target_file_part'),
        )
        op.create_index('ix_mirror_items_target_id', 'mirror_items', ['target_id'])
        op.create_index('ix_mirror_items_file_id', 'mirror_items', ['file_id'])
        op.create_index('ix_mirror_items_part_id', 'mirror_items', ['part_id'])
        op.create_index('ix_mirror_items_status', 'mirror_items', ['status'])
        op.create_index('ix_mirror_items_target_status', 'mirror_items', ['target_id', 'status'])
        op.create_index('ix_mirror_items_target_verified', 'mirror_items', ['target_id', 'last_verified_at'])


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = inspector.get_table_names()

    if 'mirror_items' in tables:
        op.drop_table('mirror_items')
    if 'mirror_targets' in tables:
        op.drop_table('mirror_targets')
