"""Tier 1 Feature T1-4: TOTP Two-Factor Authentication, Trusted Devices & Activity Trail

Revision ID: i9j0k1l2m3n4
Revises: h8i9j0k1l2m3
Create Date: 2026-11-24 13:04:00.000000
"""
from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa

revision: str = 'i9j0k1l2m3n4'
down_revision: Union[str, Sequence[str], None] = 'h8i9j0k1l2m3'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = inspector.get_table_names()

    # 1. Alter users table
    if 'users' in tables:
        user_cols = [c['name'] for c in inspector.get_columns('users')]
        if 'totp_enabled' not in user_cols:
            op.add_column('users', sa.Column('totp_enabled', sa.Boolean(), nullable=False, server_default=sa.false()))
        if 'totp_secret_encrypted' not in user_cols:
            op.add_column('users', sa.Column('totp_secret_encrypted', sa.Text(), nullable=True))
        if 'totp_last_counter' not in user_cols:
            op.add_column('users', sa.Column('totp_last_counter', sa.BigInteger(), nullable=False, server_default='0'))
        if 'totp_failed_attempts' not in user_cols:
            op.add_column('users', sa.Column('totp_failed_attempts', sa.Integer(), nullable=False, server_default='0'))
        if 'totp_locked_until' not in user_cols:
            op.add_column('users', sa.Column('totp_locked_until', sa.DateTime(), nullable=True))
        if 'audit_retention_days' not in user_cols:
            op.add_column('users', sa.Column('audit_retention_days', sa.Integer(), nullable=False, server_default='180'))
        if 'send_telegram_alerts' not in user_cols:
            op.add_column('users', sa.Column('send_telegram_alerts', sa.Boolean(), nullable=False, server_default=sa.true()))

    # 2. Alter audit_logs table
    if 'audit_logs' in tables:
        audit_cols = [c['name'] for c in inspector.get_columns('audit_logs')]
        if 'session_id' not in audit_cols:
            op.add_column('audit_logs', sa.Column('session_id', sa.String(length=36), nullable=True))
        if 'severity' not in audit_cols:
            op.add_column('audit_logs', sa.Column('severity', sa.String(length=16), nullable=False, server_default='info'))
        if 'ip_coarse' not in audit_cols:
            op.add_column('audit_logs', sa.Column('ip_coarse', sa.String(length=45), nullable=True))
        if 'user_agent_summary' not in audit_cols:
            op.add_column('audit_logs', sa.Column('user_agent_summary', sa.String(length=255), nullable=True))
        if 'country' not in audit_cols:
            op.add_column('audit_logs', sa.Column('country', sa.String(length=64), nullable=True))
        if 'target_label' not in audit_cols:
            op.add_column('audit_logs', sa.Column('target_label', sa.String(length=255), nullable=True))
        if 'result' not in audit_cols:
            op.add_column('audit_logs', sa.Column('result', sa.String(length=16), nullable=False, server_default='success'))
        if 'prev_hash' not in audit_cols:
            op.add_column('audit_logs', sa.Column('prev_hash', sa.String(length=64), nullable=True))
        if 'row_hash' not in audit_cols:
            op.add_column('audit_logs', sa.Column('row_hash', sa.String(length=64), nullable=True))

    # 3. totp_recovery_codes table
    if 'totp_recovery_codes' not in tables:
        op.create_table(
            'totp_recovery_codes',
            sa.Column('id', sa.String(length=36), primary_key=True),
            sa.Column('user_id', sa.Integer(), sa.ForeignKey('users.id', ondelete='CASCADE'), nullable=False),
            sa.Column('code_hash', sa.String(length=64), nullable=False),
            sa.Column('is_used', sa.Boolean(), nullable=False, server_default=sa.false()),
            sa.Column('used_at', sa.DateTime(), nullable=True),
            sa.Column('created_at', sa.DateTime(), nullable=False),
        )
        op.create_index('ix_totp_recovery_codes_user_id', 'totp_recovery_codes', ['user_id'])
        op.create_index('ix_totp_recovery_codes_code_hash', 'totp_recovery_codes', ['code_hash'])

    # 4. trusted_devices table
    if 'trusted_devices' not in tables:
        op.create_table(
            'trusted_devices',
            sa.Column('id', sa.String(length=36), primary_key=True),
            sa.Column('user_id', sa.Integer(), sa.ForeignKey('users.id', ondelete='CASCADE'), nullable=False),
            sa.Column('device_token_hash', sa.String(length=64), nullable=False),
            sa.Column('device_name', sa.String(length=128), nullable=False),
            sa.Column('ip_coarse', sa.String(length=45), nullable=True),
            sa.Column('user_agent_summary', sa.String(length=255), nullable=True),
            sa.Column('expires_at', sa.DateTime(), nullable=False),
            sa.Column('last_used_at', sa.DateTime(), nullable=True),
            sa.Column('created_at', sa.DateTime(), nullable=False),
        )
        op.create_index('ix_trusted_devices_user_id', 'trusted_devices', ['user_id'])
        op.create_index('ix_trusted_devices_device_token_hash', 'trusted_devices', ['device_token_hash'])
        op.create_index('ix_trusted_devices_expires_at', 'trusted_devices', ['expires_at'])


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = inspector.get_table_names()

    if 'trusted_devices' in tables:
        op.drop_table('trusted_devices')
    if 'totp_recovery_codes' in tables:
        op.drop_table('totp_recovery_codes')
