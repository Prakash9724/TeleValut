"""Add thumbnail and media metadata columns to files table

Revision ID: a1b2c3d4e5f6
Revises: 32a350c89b5d
Create Date: 2026-11-20 13:30:00.000000
"""
from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa

# revision identifiers, used by Alembic.
revision: str = 'a1b2c3d4e5f6'
down_revision: Union[str, Sequence[str], None] = '32a350c89b5d'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table('files', schema=None) as batch_op:
        batch_op.add_column(sa.Column('width', sa.Integer(), nullable=True))
        batch_op.add_column(sa.Column('height', sa.Integer(), nullable=True))
        batch_op.add_column(sa.Column('aspect_ratio', sa.Float(), nullable=True))
        batch_op.add_column(sa.Column('dominant_color', sa.String(length=7), nullable=True))
        batch_op.add_column(sa.Column('blurhash', sa.String(length=64), nullable=True))
        batch_op.add_column(sa.Column('duration_seconds', sa.Float(), nullable=True))
        batch_op.add_column(sa.Column('has_thumbnail', sa.Boolean(), server_default=sa.text('0'), nullable=False))
        batch_op.add_column(sa.Column('thumbnail_status', sa.String(length=16), server_default=sa.text("'pending'"), nullable=False))


def downgrade() -> None:
    with op.batch_alter_table('files', schema=None) as batch_op:
        batch_op.drop_column('thumbnail_status')
        batch_op.drop_column('has_thumbnail')
        batch_op.drop_column('duration_seconds')
        batch_op.drop_column('blurhash')
        batch_op.drop_column('dominant_color')
        batch_op.drop_column('aspect_ratio')
        batch_op.drop_column('height')
        batch_op.drop_column('width')

