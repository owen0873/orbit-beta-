"""Encryption for integration credentials stored in the database (Fernet, with key rotation)."""
from functools import lru_cache

from cryptography.fernet import Fernet, InvalidToken, MultiFernet

from ..config import get_settings


class SecretDecryptError(Exception):
    pass


class SecretBox:
    def __init__(self, keys: str) -> None:
        parts = [k.strip() for k in keys.split(",") if k.strip()]
        self._fernet = MultiFernet([Fernet(k) for k in parts])

    def encrypt(self, plaintext: str) -> str:
        return self._fernet.encrypt(plaintext.encode()).decode()

    def decrypt(self, token: str) -> str:
        try:
            return self._fernet.decrypt(token.encode()).decode()
        except InvalidToken as exc:
            raise SecretDecryptError("Could not decrypt value; wrong or retired key") from exc

    def rotate(self, token: str) -> str:
        """Re-encrypt with the newest key (call after adding a new key at the front of ENCRYPTION_KEY)."""
        try:
            return self._fernet.rotate(token.encode()).decode()
        except InvalidToken as exc:
            raise SecretDecryptError("Could not rotate value; wrong or retired key") from exc


@lru_cache
def get_secret_box() -> SecretBox:
    return SecretBox(get_settings().encryption_key)
