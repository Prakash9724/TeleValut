"""
Client-side stream encryption for Redundant Mirror Targets (Local and S3).

Implements Argon2id/scrypt key derivation + AES-256-GCM chunk framing:
- Stream format:
  [4-byte Magic: b'TVM1']
  [16-byte Salt]
  [12-byte Base Nonce]
  Repeated Chunks:
    [4-byte Chunk Length: uint32 BE] (0 means end of stream)
    [16-byte AES-GCM Tag]
    [Ciphertext]

Zero unencrypted data reaches the external local drive or S3 bucket.
Locked vault files can be streamed as-is or wrapped cleanly.
"""

import hashlib
import os
import struct
from typing import AsyncIterator, Optional, Tuple
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

MAGIC = b"TVM1"
CHUNK_SIZE = 256 * 1024  # 256 KB plaintext chunks
KEY_CHECK_PAYLOAD = b"TELEVAULT_MIRROR_KEY_VALID"


def derive_key(passphrase: str, salt: bytes) -> bytes:
    """
    Derives a 256-bit AES key using scrypt (memory-hard, resistant to GPU attacks).
    n=16384, r=8, p=1.
    """
    return hashlib.scrypt(
        passphrase.encode("utf-8"),
        salt=salt,
        n=16384,
        r=8,
        p=1,
        maxmem=0,
        dklen=32,
    )


def generate_encryption_metadata(passphrase: str) -> Tuple[str, str]:
    """
    Generates a new random salt and key verification check string.
    Returns: (salt_hex, key_check_hex)
    """
    salt = os.urandom(16)
    key = derive_key(passphrase, salt)
    aesgcm = AESGCM(key)
    nonce = os.urandom(12)
    ciphertext = aesgcm.encrypt(nonce, KEY_CHECK_PAYLOAD, None)
    # Store check as nonce(12) + ciphertext_and_tag
    check_bytes = nonce + ciphertext
    return salt.hex(), check_bytes.hex()


def verify_encryption_metadata(passphrase: str, salt_hex: str, key_check_hex: str) -> bool:
    """
    Verifies that the provided passphrase matches the target's encryption metadata.
    """
    try:
        salt = bytes.fromhex(salt_hex)
        check_bytes = bytes.fromhex(key_check_hex)
        if len(check_bytes) < 12:
            return False
        nonce = check_bytes[:12]
        ct = check_bytes[12:]
        key = derive_key(passphrase, salt)
        aesgcm = AESGCM(key)
        decrypted = aesgcm.decrypt(nonce, ct, None)
        return decrypted == KEY_CHECK_PAYLOAD
    except Exception:
        return False


def _increment_nonce(base_nonce: bytes, counter: int) -> bytes:
    """Combines 12-byte base nonce with integer counter to ensure unique nonces."""
    # First 8 bytes from base_nonce, last 4 bytes counter
    return base_nonce[:8] + struct.pack(">I", counter)


async def encrypt_stream(
    stream: AsyncIterator[bytes],
    passphrase: str,
    salt: Optional[bytes] = None,
) -> AsyncIterator[bytes]:
    """
    Encrypts an incoming async byte stream into AES-256-GCM chunked format.
    Yields header first, followed by framed encrypted chunks.
    """
    if salt is None:
        salt = os.urandom(16)
    key = derive_key(passphrase, salt)
    aesgcm = AESGCM(key)
    base_nonce = os.urandom(12)

    # Yield header: MAGIC (4) + Salt (16) + Base Nonce (12)
    header = MAGIC + salt + base_nonce
    yield header

    chunk_counter = 0
    buffer = bytearray()

    async for chunk in stream:
        buffer.extend(chunk)
        while len(buffer) >= CHUNK_SIZE:
            to_encrypt = bytes(buffer[:CHUNK_SIZE])
            buffer = buffer[CHUNK_SIZE:]

            nonce = _increment_nonce(base_nonce, chunk_counter)
            ct_and_tag = aesgcm.encrypt(nonce, to_encrypt, None)
            tag = ct_and_tag[-16:]
            ct = ct_and_tag[:-16]

            # Yield: [4-byte len] + [16-byte tag] + [ciphertext]
            frame = struct.pack(">I", len(to_encrypt)) + tag + ct
            yield frame
            chunk_counter += 1

    # Final residual chunk if any
    if len(buffer) > 0:
        to_encrypt = bytes(buffer)
        nonce = _increment_nonce(base_nonce, chunk_counter)
        ct_and_tag = aesgcm.encrypt(nonce, to_encrypt, None)
        tag = ct_and_tag[-16:]
        ct = ct_and_tag[:-16]

        frame = struct.pack(">I", len(to_encrypt)) + tag + ct
        yield frame
        chunk_counter += 1

    # End of stream indicator (0 length)
    yield struct.pack(">I", 0)


async def decrypt_stream(
    stream: AsyncIterator[bytes],
    passphrase: str,
) -> AsyncIterator[bytes]:
    """
    Decrypts an incoming AES-256-GCM chunked stream back into plaintext bytes.
    Validates magic, salt, nonces, and authentication tags.
    """
    buffer = bytearray()
    header_read = False
    salt = None
    base_nonce = None
    aesgcm = None
    chunk_counter = 0

    HEADER_LEN = 4 + 16 + 12  # 32 bytes

    async for raw_chunk in stream:
        buffer.extend(raw_chunk)

        if not header_read:
            if len(buffer) < HEADER_LEN:
                continue
            header = buffer[:HEADER_LEN]
            buffer = buffer[HEADER_LEN:]

            magic = header[:4]
            if magic != MAGIC:
                raise ValueError("Invalid mirror encryption stream: header magic mismatch")
            salt = header[4:20]
            base_nonce = header[20:32]

            key = derive_key(passphrase, salt)
            aesgcm = AESGCM(key)
            header_read = True

        # Process frames
        while header_read:
            if len(buffer) < 4:
                break
            payload_len = struct.unpack(">I", buffer[:4])[0]
            if payload_len == 0:
                # End of stream
                return

            frame_len = 4 + 16 + payload_len
            if len(buffer) < frame_len:
                break

            tag = bytes(buffer[4:20])
            ct = bytes(buffer[20:frame_len])
            buffer = buffer[frame_len:]

            nonce = _increment_nonce(base_nonce, chunk_counter)
            ct_and_tag = ct + tag
            plaintext = aesgcm.decrypt(nonce, ct_and_tag, None)
            yield plaintext
            chunk_counter += 1
