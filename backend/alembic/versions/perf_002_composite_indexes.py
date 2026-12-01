"""Add composite indexes for files and folders query performance

Revision ID: b2c3d4e5f6g7
Revises: a1b2c3d4e5f6
Create Date: 2026-11-20 13:35:00.000000
"""
from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa

# revision identifiers, used by Alembic.
revision: str = 'b2c3d4e5f6g7'
down_revision: Union[str, Sequence[str], None] = 'a1b2c3d4e5f6'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table('files', schema=None) as batch_op:
        batch_op.create_index('ix_files_user_folder_alive', ['user_id', 'folder_id', 'deleted_at'], unique=False)
        batch_op.create_index('ix_files_user_taken', ['user_id', 'taken_at'], unique=False)
        batch_op.create_index('ix_files_user_created', ['user_id', 'created_at'], unique=False)
        batch_op.create_index('ix_files_user_sha256', ['user_id', 'sha256'], unique=False)
        batch_op.create_index('ix_files_user_name', ['user_id', 'name'], unique=False)

    with op.batch_alter_table('folders', schema=None) as batch_op:
        batch_op.create_index('ix_folders_user_parent_alive', ['user_id', 'parent_id', 'deleted_at'], unique=False)


def downgrade() -> None:
    with op.batch_alter_table('folders', schema=None) as batch_op:
        batch_op.drop_index('ix_folders_user_parent_alive')

    with op.batch_alter_table('files', schema=None) as batch_op:
        batch_op.drop_index('ix_files_user_name')
        batch_op.drop_index('ix_files_user_sha256')
        batch_op.drop_index('ix_files_user_created')
        batch_op.drop_index('ix_files_user_taken')
        batch_op.drop_index('ix_files_user_folder_alive')

