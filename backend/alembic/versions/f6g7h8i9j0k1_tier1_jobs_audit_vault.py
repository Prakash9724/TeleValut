"""Tier 1 shared foundations: jobs, audit_logs, and user vault metadata

Revision ID: f6g7h8i9j0k1
Revises: e5f6g7h8i9j0
Create Date: 2026-11-23 12:45:00.000000
"""
from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa

revision: str = 'f6g7h8i9j0k1'
down_revision: Union[str, Sequence[str], None] = 'e5f6g7h8i9j0'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = inspector.get_table_names()

    # 1. jobs table
    if 'jobs' not in tables:
        op.create_table(
            'jobs',
            sa.Column('id', sa.String(length=36), primary_key=True),
            sa.Column('user_id', sa.Integer(), sa.ForeignKey('users.id', ondelete='CASCADE'), nullable=False),
            sa.Column('type', sa.String(length=64), nullable=False),
            sa.Column('status', sa.String(length=32), nullable=False, server_default='queued'),
            sa.Column('priority', sa.Integer(), nullable=False, server_default='3'),
            sa.Column('progress', sa.Integer(), nullable=False, server_default='0'),
            sa.Column('total', sa.Integer(), nullable=False, server_default='0'),
            sa.Column('payload_json', sa.Text(), nullable=True),
            sa.Column('result_json', sa.Text(), nullable=True),
            sa.Column('error', sa.Text(), nullable=True),
            sa.Column('attempts', sa.Integer(), nullable=False, server_default='0'),
            sa.Column('max_attempts', sa.Integer(), nullable=False, server_default='5'),
            sa.Column('retry_after', sa.Integer(), nullable=False, server_default='0'),
            sa.Column('next_run_at', sa.DateTime(), nullable=True),
            sa.Column('created_at', sa.DateTime(), nullable=False),
            sa.Column('updated_at', sa.DateTime(), nullable=False),
        )
        op.create_index('ix_jobs_user_id', 'jobs', ['user_id'])
        op.create_index('ix_jobs_type', 'jobs', ['type'])
        op.create_index('ix_jobs_status', 'jobs', ['status'])
        op.create_index('ix_jobs_priority', 'jobs', ['priority'])

    # 2. audit_logs table
    if 'audit_logs' not in tables:
        op.create_table(
            'audit_logs',
            sa.Column('id', sa.Integer(), primary_key=True, autoincrement=True),
            sa.Column('user_id', sa.Integer(), sa.ForeignKey('users.id', ondelete='SET NULL'), nullable=True),
            sa.Column('event_type', sa.String(length=64), nullable=False),
            sa.Column('target_type', sa.String(length=64), nullable=True),
            sa.Column('target_id', sa.String(length=128), nullable=True),
            sa.Column('details_json', sa.Text(), nullable=True),
            sa.Column('ip_address', sa.String(length=45), nullable=True),
            sa.Column('created_at', sa.DateTime(), nullable=False),
        )
        op.create_index('ix_audit_logs_user_id', 'audit_logs', ['user_id'])
        op.create_index('ix_audit_logs_event_type', 'audit_logs', ['event_type'])
        op.create_index('ix_audit_logs_created_at', 'audit_logs', ['created_at'])

    # 3. users table vault metadata
    user_cols = [c['name'] for c in inspector.get_columns('users')]
    with op.batch_alter_table('users', schema=None) as batch_op:
        if 'vault_id' not in user_cols:
            batch_op.add_column(sa.Column('vault_id', sa.String(length=36), nullable=True))
            batch_op.create_index('ix_users_vault_id', ['vault_id'])
        if 'caption_privacy' not in user_cols:
            batch_op.add_column(sa.Column('caption_privacy', sa.String(length=16), nullable=False, server_default='readable'))
        if 'vault_salt' not in user_cols:
            batch_op.add_column(sa.Column('vault_salt', sa.String(length=64), nullable=True))
        if 'vault_key_check' not in user_cols:
            batch_op.add_column(sa.Column('vault_key_check', sa.String(length=128), nullable=True))
        if 'last_checkpoint_at' not in user_cols:
            batch_op.add_column(sa.Column('last_checkpoint_at', sa.DateTime(), nullable=True))
        if 'last_checkpoint_msg_id' not in user_cols:
            batch_op.add_column(sa.Column('last_checkpoint_msg_id', sa.BigInteger(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table('users', schema=None) as batch_op:
        batch_op.drop_index('ix_users_vault_id')
        batch_op.drop_column('last_checkpoint_msg_id')
        batch_op.drop_column('last_checkpoint_at')
        batch_op.drop_column('vault_key_check')
        batch_op.drop_column('vault_salt')
        batch_op.drop_column('caption_privacy')
        batch_op.drop_column('vault_id')

    op.drop_index('ix_audit_logs_created_at', table_name='audit_logs')
    op.drop_index('ix_audit_logs_event_type', table_name='audit_logs')
    op.drop_index('ix_audit_logs_user_id', table_name='audit_logs')
    op.drop_table('audit_logs')

    op.drop_index('ix_jobs_priority', table_name='jobs')
    op.drop_index('ix_jobs_status', table_name='jobs')
    op.drop_index('ix_jobs_type', table_name='jobs')
    op.drop_index('ix_jobs_user_id', table_name='jobs')
    op.drop_table('jobs')
