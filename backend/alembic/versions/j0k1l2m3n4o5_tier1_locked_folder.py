"""Tier 1 Feature T1-5: Locked Folder (Client-Side Zero-Knowledge Encryption)

Revision ID: j0k1l2m3n4o5
Revises: i9j0k1l2m3n4
Create Date: 2026-11-24 16:03:00.000000
"""
from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa

revision: str = 'j0k1l2m3n4o5'
down_revision: Union[str, Sequence[str], None] = 'i9j0k1l2m3n4'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = inspector.get_table_names()

    # 1. Create locked_vaults table
    if 'locked_vaults' not in tables:
        op.create_table(
            'locked_vaults',
            sa.Column('id', sa.String(36), primary_key=True),
            sa.Column('user_id', sa.Integer(), sa.ForeignKey('users.id', ondelete='CASCADE'), nullable=False, unique=True),
            sa.Column('kdf_params', sa.Text(), nullable=False),
            sa.Column('salt', sa.String(64), nullable=False),
            sa.Column('wrapped_vmk', sa.Text(), nullable=False),
            sa.Column('wrapped_vmk_recovery', sa.Text(), nullable=False),
            sa.Column('key_version', sa.Integer(), nullable=False, server_default='1'),
            sa.Column('auto_lock_minutes', sa.Integer(), nullable=False, server_default='5'),
            sa.Column('lock_on_tab_hidden', sa.Boolean(), nullable=False, server_default=sa.false()),
            sa.Column('created_at', sa.DateTime(), nullable=False),
            sa.Column('updated_at', sa.DateTime(), nullable=False),
        )
        op.create_index('ix_locked_vaults_user_id', 'locked_vaults', ['user_id'])

    # 2. Alter files table
    if 'files' in tables:
        file_cols = [c['name'] for c in inspector.get_columns('files')]
        if 'vault_id' not in file_cols:
            op.add_column('files', sa.Column('vault_id', sa.String(36), nullable=True))
            op.create_index('ix_files_vault_id', 'files', ['vault_id'])
        if 'is_locked' not in file_cols:
            op.add_column('files', sa.Column('is_locked', sa.Boolean(), nullable=False, server_default=sa.false()))
            op.create_index('ix_files_is_locked', 'files', ['is_locked'])
        if 'encrypted_meta' not in file_cols:
            op.add_column('files', sa.Column('encrypted_meta', sa.Text(), nullable=True))
        if 'opaque_name' not in file_cols:
            op.add_column('files', sa.Column('opaque_name', sa.String(255), nullable=True))
        if 'ciphertext_hash' not in file_cols:
            op.add_column('files', sa.Column('ciphertext_hash', sa.String(64), nullable=True))
            op.create_index('ix_files_ciphertext_hash', 'files', ['ciphertext_hash'])

    # 3. Alter folders table
    if 'folders' in tables:
        folder_cols = [c['name'] for c in inspector.get_columns('folders')]
        if 'is_locked' not in folder_cols:
            op.add_column('folders', sa.Column('is_locked', sa.Boolean(), nullable=False, server_default=sa.false()))
            op.create_index('ix_folders_is_locked', 'folders', ['is_locked'])
        if 'vault_id' not in folder_cols:
            op.add_column('folders', sa.Column('vault_id', sa.String(36), nullable=True))
            op.create_index('ix_folders_vault_id', 'folders', ['vault_id'])
        if 'encrypted_meta' not in folder_cols:
            op.add_column('folders', sa.Column('encrypted_meta', sa.Text(), nullable=True))


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = inspector.get_table_names()

    if 'locked_vaults' in tables:
        op.drop_table('locked_vaults')
