import base64
import os
from datetime import datetime, timedelta
from cryptography.fernet import Fernet
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC
from authlib.jose import jwt, JoseError

SECRET_KEY = os.getenv("SECRET_KEY", "dobby_super_secret_session_key_for_development_purposes_12345")

# Derive a 32-byte url-safe base64 key for Fernet from the SECRET_KEY if ENCRYPTION_KEY is not set
def get_encryption_key():
    enc_key = os.getenv("ENCRYPTION_KEY")
    if enc_key:
        # If user provided a custom key, ensure it's valid base64
        try:
            # Check if it's already a valid 32-byte Fernet key
            Fernet(enc_key.encode())
            return enc_key.encode()
        except Exception:
            pass
    
    # Derive dynamically from SECRET_KEY
    salt = b"dobby_aes_salt_constant"
    kdf = PBKDF2HMAC(
        algorithm=hashes.SHA256(),
        length=32,
        salt=salt,
        iterations=100000,
    )
    derived = base64.urlsafe_b64encode(kdf.derive(SECRET_KEY.encode()))
    return derived

def encrypt_api_key(api_key: str) -> str:
    if not api_key:
        return ""
    f = Fernet(get_encryption_key())
    return f.encrypt(api_key.encode()).decode()

def decrypt_api_key(encrypted_api_key: str) -> str:
    if not encrypted_api_key:
        return ""
    f = Fernet(get_encryption_key())
    return f.decrypt(encrypted_api_key.encode()).decode()

def create_access_token(data: dict, expires_delta: timedelta = None) -> str:
    to_encode = data.copy()
    if expires_delta:
        expire = datetime.utcnow() + expires_delta
    else:
        expire = datetime.utcnow() + timedelta(days=7)
    to_encode.update({"exp": int(expire.timestamp())})
    
    header = {"alg": "HS256"}
    token = jwt.encode(header, to_encode, SECRET_KEY)
    return token.decode("utf-8") if isinstance(token, bytes) else token

def decode_access_token(token: str) -> dict:
    try:
        claims = jwt.decode(token, SECRET_KEY)
        claims.validate()  # Validates 'exp' and other standard claims
        return dict(claims)
    except JoseError:
        return None
