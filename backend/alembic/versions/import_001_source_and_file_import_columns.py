"""Add import_sources table and import-related columns to files table

Revision ID: c3d4e5f6g7h8
Revises: b2c3d4e5f6g7
Create Date: 2026-11-20 16:45:00.000000
"""
from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa

revision: str = 'c3d4e5f6g7h8'
down_revision: Union[str, Sequence[str], None] = 'b2c3d4e5f6g7'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # 1. Create import_sources table
    op.create_table(
        'import_sources',
        sa.Column('id', sa.String(length=36), primary_key=True),
        sa.Column('user_id', sa.Integer(), sa.ForeignKey('users.id', ondelete='CASCADE'), nullable=False),
        sa.Column('tg_channel_id', sa.BigInteger(), nullable=False),
        sa.Column('access_hash', sa.BigInteger(), nullable=True),
        sa.Column('title', sa.String(length=255), nullable=False),
        sa.Column('username', sa.String(length=255), nullable=True),
        sa.Column('last_synced_message_id', sa.BigInteger(), server_default=sa.text('0'), nullable=True),
        sa.Column('last_synced_at', sa.DateTime(), nullable=True),
        sa.Column('auto_sync', sa.String(length=32), server_default=sa.text("'off'"), nullable=False),
        sa.Column('status', sa.String(length=32), server_default=sa.text("'idle'"), nullable=False),
        sa.Column('destination', sa.String(length=32), server_default=sa.text("'by_year_month'"), nullable=False),
        sa.Column('root_folder_id', sa.String(length=36), nullable=True),
        sa.Column('use_caption_as_name', sa.Boolean(), server_default=sa.text('0'), nullable=False),
        sa.Column('created_at', sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.Column('updated_at', sa.DateTime(), server_default=sa.func.now(), nullable=False),
    )
    op.create_index('ix_import_sources_user_id', 'import_sources', ['user_id'])
    op.create_index('ix_import_sources_tg_channel_id', 'import_sources', ['tg_channel_id'])

    # 2. Add columns to files table
    with op.batch_alter_table('files', schema=None) as batch_op:
        batch_op.add_column(sa.Column('source', sa.String(length=32), server_default=sa.text("'uploaded'"), nullable=False))
        batch_op.add_column(sa.Column('is_compressed_photo', sa.Boolean(), server_default=sa.text('0'), nullable=False))
        batch_op.add_column(sa.Column('grouped_id', sa.BigInteger(), nullable=True))
        batch_op.add_column(sa.Column('description', sa.Text(), nullable=True))
        batch_op.add_column(sa.Column('duplicate_of', sa.String(length=36), nullable=True))
        batch_op.add_column(sa.Column('is_missing', sa.Boolean(), server_default=sa.text('0'), nullable=False))
        batch_op.add_column(sa.Column('tg_document_id', sa.BigInteger(), nullable=True))
        batch_op.alter_column('sha256', existing_type=sa.String(length=64), nullable=True)
        batch_op.create_index('ix_files_grouped_id', ['grouped_id'], unique=False)
        batch_op.create_index('ix_files_tg_document_id', ['tg_document_id'], unique=False)
        batch_op.create_unique_constraint('uq_files_channel_message', ['tg_channel_id', 'tg_message_id'])

    # 3. Alter file_parts table
    with op.batch_alter_table('file_parts', schema=None) as batch_op:
        batch_op.alter_column('part_sha256', existing_type=sa.String(length=64), nullable=True)


def downgrade() -> None:
    with op.batch_alter_table('files', schema=None) as batch_op:
        batch_op.drop_constraint('uq_files_channel_message', type_='unique')
        batch_op.drop_index('ix_files_tg_document_id')
        batch_op.drop_index('ix_files_grouped_id')
        batch_op.drop_column('tg_document_id')
        batch_op.drop_column('is_missing')
        batch_op.drop_column('duplicate_of')
        batch_op.drop_column('description')
        batch_op.drop_column('grouped_id')
        batch_op.drop_column('is_compressed_photo')
        batch_op.drop_column('source')

    op.drop_index('ix_import_sources_tg_channel_id', table_name='import_sources')
    op.drop_index('ix_import_sources_user_id', table_name='import_sources')
    op.drop_table('import_sources')

