"""
Quick sanity check for crypto and JWT token utilities.
"""
from app.services.crypto import (
    create_access_token,
    decode_access_token,
    decrypt_session,
    encrypt_session,
)


def test_crypto():
    secret = "test_super_secret_key_12345"

    # Test session encryption & decryption
    sample_session = "1B2c3D4e5F6g7H8i9J0kLMNopqrstuvwxyzTelegramSessionString"
    encrypted = encrypt_session(sample_session, secret=secret)
    assert encrypted != sample_session, "Session was not encrypted"

    decrypted = decrypt_session(encrypted, secret=secret)
    assert decrypted == sample_session, f"Decryption failed: {decrypted} != {sample_session}"
    print("[PASS] Session encryption & decryption verified.")

    # Test JWT access token
    payload = {"sub": "42", "tg_id": 987654321}
    token = create_access_token(payload)
    decoded = decode_access_token(token)
    assert decoded["sub"] == "42", "JWT sub claim mismatch"
    assert decoded["tg_id"] == 987654321, "JWT tg_id claim mismatch"
    assert "exp" in decoded, "JWT missing exp claim"
    print("[PASS] JWT access token creation & verification verified.")

    print("\nAll crypto sanity checks passed successfully!")


if __name__ == "__main__":
    test_crypto()

