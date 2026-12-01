"""
S3-Compatible Mirror Target.

Supports:
- Backblaze B2, Cloudflare R2, Wasabi, AWS S3, MinIO
- Multipart streaming uploads for parts > 10MB
- Encrypted credentials at rest (decrypted via Fernet)
- Retry backoff on transient network errors
- Content-addressed hashing and metadata tagging
"""

import asyncio
import hashlib
import io
import logging
from typing import Any, AsyncIterator, Dict, List, Optional
import boto3
from botocore.client import Config
from botocore.exceptions import ClientError
from app.services.crypto import decrypt_session
from app.services.mirror.base import MirrorTarget

logger = logging.getLogger("televault.mirror.s3")

MULTIPART_THRESHOLD = 10 * 1024 * 1024  # 10 MB
MULTIPART_CHUNK_SIZE = 8 * 1024 * 1024  # 8 MB


class S3CompatibleTarget(MirrorTarget):
    def __init__(self, target_id: str, config: Dict[str, Any]):
        super().__init__(target_id, config)
        self.endpoint_url = config.get("endpoint_url")
        self.region = config.get("region", "us-east-1")
        self.bucket = config.get("bucket", "")
        self.access_key = config.get("access_key", "")
        self.path_prefix = config.get("path_prefix", "").strip("/").strip()
        self.use_ssl = config.get("use_ssl", True)
        self.sse = config.get("sse", False)

        # Resolve secret key (decrypt if encrypted)
        raw_secret = config.get("secret_key_encrypted") or config.get("secret_key", "")
        if raw_secret.startswith("gAAAAA"):
            try:
                self.secret_key = decrypt_session(raw_secret)
            except Exception:
                self.secret_key = raw_secret
        else:
            self.secret_key = raw_secret

        self._client = None

    def _get_client(self):
        if self._client is None:
            boto_config = Config(
                signature_version="s3v4",
                max_pool_connections=10,
                retries={"max_attempts": 3, "mode": "standard"},
            )
            kwargs = {
                "service_name": "s3",
                "aws_access_key_id": self.access_key,
                "aws_secret_access_key": self.secret_key,
                "region_name": self.region or "us-east-1",
                "use_ssl": self.use_ssl,
                "config": boto_config,
            }
            if self.endpoint_url:
                kwargs["endpoint_url"] = self.endpoint_url

            self._client = boto3.client(**kwargs)
        return self._client

    def _full_key(self, object_key: str) -> str:
        clean = object_key.lstrip("/")
        if self.path_prefix:
            return f"{self.path_prefix}/{clean}"
        return clean

    async def test_connection(self) -> Dict[str, Any]:
        """Validates S3 credentials, bucket existence, and write permissions."""
        def _sync_test():
            client = self._get_client()
            try:
                # Check bucket existence
                client.head_bucket(Bucket=self.bucket)
            except ClientError as e:
                err_code = e.response.get("Error", {}).get("Code", "")
                if err_code in ("404", "NoSuchBucket"):
                    return {"ok": False, "message": f"Bucket '{self.bucket}' does not exist."}
                if err_code in ("403", "AccessDenied"):
                    return {"ok": False, "message": f"Access denied for bucket '{self.bucket}'."}
                return {"ok": False, "message": f"S3 connection test failed: {str(e)}"}
            except Exception as e:
                return {"ok": False, "message": f"S3 connection error: {str(e)}"}

            # Test write access with small probe object
            probe_key = self._full_key(f".televault_probe_{self.target_id}.tmp")
            try:
                client.put_object(
                    Bucket=self.bucket,
                    Key=probe_key,
                    Body=b"probe",
                    Metadata={"purpose": "connectivity_test"},
                )
                client.delete_object(Bucket=self.bucket, Key=probe_key)
            except Exception as e:
                return {"ok": False, "message": f"Bucket is accessible but write permission failed: {str(e)}"}

            return {
                "ok": True,
                "message": f"Successfully connected to S3 bucket '{self.bucket}'.",
                "bucket": self.bucket,
                "region": self.region,
                "endpoint_url": self.endpoint_url,
            }

        return await asyncio.to_thread(_sync_test)

    async def put(
        self,
        object_key: str,
        stream: AsyncIterator[bytes],
        size: int,
        metadata: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        """
        Uploads object to S3. Uses single put_object for small files and multipart upload for large files.
        Calculates SHA-256 during streaming.
        """
        full_key = self._full_key(object_key)
        client = self._get_client()
        s3_metadata = {k: str(v) for k, v in (metadata or {}).items()}

        hasher = hashlib.sha256()
        total_bytes = 0

        extra_args = {}
        if self.sse:
            extra_args["ServerSideEncryption"] = "AES256"

        # Check if multipart upload should be used
        if size > MULTIPART_THRESHOLD:
            # Multipart upload
            upload_id = await asyncio.to_thread(
                lambda: client.create_multipart_upload(
                    Bucket=self.bucket,
                    Key=full_key,
                    Metadata=s3_metadata,
                    **extra_args,
                )["UploadId"]
            )

            parts = []
            part_number = 1
            buffer = bytearray()

            try:
                async for chunk in stream:
                    hasher.update(chunk)
                    total_bytes += len(chunk)
                    buffer.extend(chunk)

                    while len(buffer) >= MULTIPART_CHUNK_SIZE:
                        part_data = bytes(buffer[:MULTIPART_CHUNK_SIZE])
                        buffer = buffer[MULTIPART_CHUNK_SIZE:]

                        p_num = part_number
                        etag = await asyncio.to_thread(
                            lambda: client.upload_part(
                                Bucket=self.bucket,
                                Key=full_key,
                                PartNumber=p_num,
                                UploadId=upload_id,
                                Body=part_data,
                            )["ETag"]
                        )
                        parts.append({"PartNumber": p_num, "ETag": etag})
                        part_number += 1

                # Upload any leftover buffer
                if len(buffer) > 0 or part_number == 1:
                    p_num = part_number
                    etag = await asyncio.to_thread(
                        lambda: client.upload_part(
                            Bucket=self.bucket,
                            Key=full_key,
                            PartNumber=p_num,
                            UploadId=upload_id,
                            Body=bytes(buffer),
                        )["ETag"]
                    )
                    parts.append({"PartNumber": p_num, "ETag": etag})

                # Complete multipart upload
                await asyncio.to_thread(
                    lambda: client.complete_multipart_upload(
                        Bucket=self.bucket,
                        Key=full_key,
                        UploadId=upload_id,
                        MultipartUpload={"Parts": parts},
                    )
                )
            except Exception as e:
                # Abort multipart upload on error
                try:
                    await asyncio.to_thread(
                        lambda: client.abort_multipart_upload(
                            Bucket=self.bucket,
                            Key=full_key,
                            UploadId=upload_id,
                        )
                    )
                except Exception:
                    pass
                raise IOError(f"S3 multipart upload failed for {full_key}: {str(e)}") from e

        else:
            # Single put_object for files <= 10MB
            buf = bytearray()
            async for chunk in stream:
                hasher.update(chunk)
                total_bytes += len(chunk)
                buf.extend(chunk)

            await asyncio.to_thread(
                lambda: client.put_object(
                    Bucket=self.bucket,
                    Key=full_key,
                    Body=bytes(buf),
                    Metadata=s3_metadata,
                    **extra_args,
                )
            )

        return {
            "object_key": object_key,
            "size": total_bytes,
            "sha256": hasher.hexdigest(),
        }

    async def get(self, object_key: str) -> AsyncIterator[bytes]:
        """Streams object bytes from S3."""
        full_key = self._full_key(object_key)
        client = self._get_client()

        try:
            resp = await asyncio.to_thread(
                lambda: client.get_object(Bucket=self.bucket, Key=full_key)
            )
        except ClientError as e:
            if e.response.get("Error", {}).get("Code") in ("404", "NoSuchKey"):
                raise FileNotFoundError(f"S3 object not found: {full_key}")
            raise

        body = resp["Body"]
        chunk_size = 256 * 1024

        def _fetch_chunk():
            return body.read(chunk_size)

        while True:
            chunk = await asyncio.to_thread(_fetch_chunk)
            if not chunk:
                break
            yield chunk

    async def exists(
        self,
        object_key: str,
        size: Optional[int] = None,
        sha256: Optional[str] = None,
    ) -> bool:
        full_key = self._full_key(object_key)
        client = self._get_client()

        try:
            head = await asyncio.to_thread(
                lambda: client.head_object(Bucket=self.bucket, Key=full_key)
            )
        except ClientError as e:
            if e.response.get("Error", {}).get("Code") in ("404", "NoSuchKey"):
                return False
            logger.warning(f"S3 head_object error on {full_key}: {e}")
            return False
        except Exception:
            return False

        if size is not None:
            content_len = head.get("ContentLength", 0)
            if content_len != size:
                return False

        if sha256 is not None:
            # Check metadata or streaming hash
            stored_sha = head.get("Metadata", {}).get("sha256")
            if stored_sha:
                return stored_sha.lower() == sha256.lower()
            # If not in metadata, stream and compute
            hasher = hashlib.sha256()
            async for chunk in self.get(object_key):
                hasher.update(chunk)
            if hasher.hexdigest().lower() != sha256.lower():
                return False

        return True

    async def delete(self, object_key: str) -> bool:
        full_key = self._full_key(object_key)
        client = self._get_client()
        try:
            await asyncio.to_thread(
                lambda: client.delete_object(Bucket=self.bucket, Key=full_key)
            )
            return True
        except Exception as e:
            logger.warning(f"Failed to delete S3 object {full_key}: {e}")
            return False

    async def list(self, prefix: str = "") -> List[Dict[str, Any]]:
        full_prefix = self._full_key(prefix)
        client = self._get_client()

        def _sync_list():
            items = []
            paginator = client.get_paginator("list_objects_v2")
            for page in paginator.paginate(Bucket=self.bucket, Prefix=full_prefix):
                for obj in page.get("Contents", []):
                    key = obj["Key"]
                    if self.path_prefix and key.startswith(self.path_prefix + "/"):
                        rel_key = key[len(self.path_prefix) + 1:]
                    else:
                        rel_key = key
                    items.append({
                        "object_key": rel_key,
                        "size": obj.get("Size", 0),
                        "last_modified": obj.get("LastModified"),
                    })
            return items

        return await asyncio.to_thread(_sync_list)

    @property
    def capabilities(self) -> Dict[str, Any]:
        return {
            "supports_encryption": True,
            "supports_direct_forward": False,
            "supports_free_space_check": False,
            "is_independent_account": True,
        }
