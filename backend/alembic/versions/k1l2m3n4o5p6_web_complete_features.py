"""Complete Web App Features: Favorites, Share Links, and Active Sessions

Revision ID: k1l2m3n4o5p6
Revises: j0k1l2m3n4o5
Create Date: 2026-12-01 13:20:00.000000
"""
from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa

revision: str = "k1l2m3n4o5p6"
down_revision: Union[str, Sequence[str], None] = "j0k1l2m3n4o5"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = inspector.get_table_names()

    # 1. files.is_favorite
    if "files" in tables:
        file_cols = [c["name"] for c in inspector.get_columns("files")]
        if "is_favorite" not in file_cols:
            op.add_column("files", sa.Column("is_favorite", sa.Boolean(), nullable=False, server_default=sa.false()))
            op.create_index("ix_files_is_favorite", "files", ["is_favorite"])

    # 2. folders.is_favorite
    if "folders" in tables:
        folder_cols = [c["name"] for c in inspector.get_columns("folders")]
        if "is_favorite" not in folder_cols:
            op.add_column("folders", sa.Column("is_favorite", sa.Boolean(), nullable=False, server_default=sa.false()))
            op.create_index("ix_folders_is_favorite", "folders", ["is_favorite"])

    # 3. share_links enhancements (support folder_id, nullable file_id, allow_download, views_count, is_revoked, user_id)
    if "share_links" in tables:
        share_cols = {c["name"]: c for c in inspector.get_columns("share_links")}
        needs_recreate = (
            "file_id" in share_cols and share_cols["file_id"].get("nullable") is False
        )
        if needs_recreate:
            # SQLite cannot ALTER COLUMN DROP NOT NULL directly; recreate table safely
            op.execute("""
                CREATE TABLE share_links_new (
                    id VARCHAR(36) NOT NULL PRIMARY KEY,
                    user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
                    file_id VARCHAR(36) REFERENCES files(id) ON DELETE CASCADE,
                    folder_id VARCHAR(36) REFERENCES folders(id) ON DELETE CASCADE,
                    token VARCHAR(64) NOT NULL UNIQUE,
                    expires_at DATETIME,
                    password_hash VARCHAR(255),
                    allow_download BOOLEAN NOT NULL DEFAULT 1,
                    views_count INTEGER NOT NULL DEFAULT 0,
                    is_revoked BOOLEAN NOT NULL DEFAULT 0,
                    created_at DATETIME NOT NULL
                )
            """)
            op.execute("""
                INSERT INTO share_links_new (id, file_id, token, expires_at, password_hash, created_at)
                SELECT id, file_id, token, expires_at, password_hash, created_at FROM share_links
            """)
            op.drop_table("share_links")
            op.rename_table("share_links_new", "share_links")
            op.create_index("ix_share_links_user_id", "share_links", ["user_id"])
            op.create_index("ix_share_links_file_id", "share_links", ["file_id"])
            op.create_index("ix_share_links_folder_id", "share_links", ["folder_id"])
            op.create_index("ix_share_links_token", "share_links", ["token"], unique=True)
            op.create_index("ix_share_links_is_revoked", "share_links", ["is_revoked"])
        else:
            if "user_id" not in share_cols:
                op.add_column("share_links", sa.Column("user_id", sa.Integer(), nullable=True))
                op.create_index("ix_share_links_user_id", "share_links", ["user_id"])
            if "folder_id" not in share_cols:
                op.add_column("share_links", sa.Column("folder_id", sa.String(36), nullable=True))
                op.create_index("ix_share_links_folder_id", "share_links", ["folder_id"])
            if "allow_download" not in share_cols:
                op.add_column("share_links", sa.Column("allow_download", sa.Boolean(), nullable=False, server_default=sa.true()))
            if "views_count" not in share_cols:
                op.add_column("share_links", sa.Column("views_count", sa.Integer(), nullable=False, server_default="0"))
            if "is_revoked" not in share_cols:
                op.add_column("share_links", sa.Column("is_revoked", sa.Boolean(), nullable=False, server_default=sa.false()))
                op.create_index("ix_share_links_is_revoked", "share_links", ["is_revoked"])

    # 4. user_sessions table
    if "user_sessions" not in tables:
        op.create_table(
            "user_sessions",
            sa.Column("id", sa.String(36), primary_key=True),
            sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
            sa.Column("token_jti", sa.String(64), nullable=False, unique=True),
            sa.Column("device_name", sa.String(128), nullable=False, server_default="Web Browser"),
            sa.Column("ip_coarse", sa.String(64), nullable=True),
            sa.Column("user_agent", sa.Text(), nullable=True),
            sa.Column("created_at", sa.DateTime(), nullable=False),
            sa.Column("last_active_at", sa.DateTime(), nullable=False),
            sa.Column("expires_at", sa.DateTime(), nullable=True),
            sa.Column("revoked_at", sa.DateTime(), nullable=True),
        )
        op.create_index("ix_user_sessions_user_id", "user_sessions", ["user_id"])
        op.create_index("ix_user_sessions_token_jti", "user_sessions", ["token_jti"], unique=True)
        op.create_index("ix_user_sessions_revoked_at", "user_sessions", ["revoked_at"])


def downgrade() -> None:
    op.drop_table("user_sessions")
    op.drop_index("ix_folders_is_favorite", table_name="folders")
    op.drop_column("folders", "is_favorite")
    op.drop_index("ix_files_is_favorite", table_name="files")
    op.drop_column("files", "is_favorite")
