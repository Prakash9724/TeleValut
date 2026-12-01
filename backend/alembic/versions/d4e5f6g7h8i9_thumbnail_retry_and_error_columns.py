"""Add thumbnail retry and error tracking columns to files table

Revision ID: d4e5f6g7h8i9
Revises: c3d4e5f6g7h8
Create Date: 2026-11-21 14:35:00.000000
"""
from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa

revision: str = 'd4e5f6g7h8i9'
down_revision: Union[str, Sequence[str], None] = 'c3d4e5f6g7h8'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table('files', schema=None) as batch_op:
        batch_op.add_column(sa.Column('thumbnail_attempts', sa.Integer(), server_default='0', nullable=False))
        batch_op.add_column(sa.Column('thumbnail_last_error', sa.Text(), nullable=True))
        batch_op.add_column(sa.Column('thumbnail_next_retry_at', sa.DateTime(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table('files', schema=None) as batch_op:
        batch_op.drop_column('thumbnail_next_retry_at')
        batch_op.drop_column('thumbnail_last_error')
        batch_op.drop_column('thumbnail_attempts')
