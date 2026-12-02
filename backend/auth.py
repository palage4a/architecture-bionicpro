import os
import time
import logging
import threading
import httpx
from jose import jwt, JWTError
from fastapi import HTTPException, Depends
from fastapi.security import HTTPBearer

logger = logging.getLogger(__name__)

KEYCLOAK_URL = os.getenv('KEYCLOAK_URL', 'http://localhost:8080')
REALM = os.getenv('KEYCLOAK_REALM', 'reports-realm')
CLIENT_ID = os.getenv('KEYCLOAK_CLIENT_ID', 'reports-api')
JWKS_URL = f"{KEYCLOAK_URL}/realms/{REALM}/protocol/openid-connect/certs"
ALLOWED_AUDIENCES = os.getenv('ALLOWED_AUDIENCES', 'reports-api,reports-frontend').split(',')

try:
    JWKS_CACHE_TTL = int(os.getenv('JWKS_CACHE_TTL', '3600'))
except ValueError:
    JWKS_CACHE_TTL = 3600

security = HTTPBearer(auto_error=False)

_jwks_cache = {"keys": None, "fetched_at": 0}
_jwks_lock = threading.Lock()

def _get_jwks(force=False):
    now = time.time()
    if not force and _jwks_cache["keys"] and (now - _jwks_cache["fetched_at"]) < JWKS_CACHE_TTL:
        return _jwks_cache["keys"]
    with _jwks_lock:
        if not force and _jwks_cache["keys"] and (time.time() - _jwks_cache["fetched_at"]) < JWKS_CACHE_TTL:
            return _jwks_cache["keys"]
        resp = httpx.get(JWKS_URL, timeout=10)
        resp.raise_for_status()
        _jwks_cache["keys"] = resp.json()
        _jwks_cache["fetched_at"] = time.time()
        return _jwks_cache["keys"]

def _find_key_by_kid(jwks, kid):
    for key in jwks.get('keys', []):
        if key.get('kid') == kid:
            return key
    return None

def get_current_user(credentials=Depends(security)):
    if credentials is None:
        raise HTTPException(401, detail="Not authenticated")
    try:
        jwks = _get_jwks()
        header = jwt.get_unverified_header(credentials.credentials)
        rsa_key = _find_key_by_kid(jwks, header.get('kid'))
        if not rsa_key:
            try:
                jwks = _get_jwks(force=True)
                rsa_key = _find_key_by_kid(jwks, header.get('kid'))
            except Exception:
                logger.warning("JWKS force-refresh failed", exc_info=True)
        if not rsa_key:
            raise HTTPException(401, detail="No matching JWK")
        payload = jwt.decode(
            credentials.credentials,
            rsa_key,
            algorithms=['RS256'],
            options={'verify_aud': False},
        )
        aud = payload.get('aud', '')
        if isinstance(aud, str):
            aud = [aud]
        azp = payload.get('azp', '')
        valid_client = any(a in ALLOWED_AUDIENCES for a in aud if a) or azp in ALLOWED_AUDIENCES
        if not valid_client:
            raise HTTPException(401, detail="Invalid audience")
        return payload
    except jwt.ExpiredSignatureError:
        raise HTTPException(401, detail="Token expired")
    except JWTError as e:
        raise HTTPException(401, detail=f"Invalid token: {e}")

def verify_own_report(user_id: str, payload: dict = Depends(get_current_user)):
    token_user = payload.get('preferred_username')
    if not token_user:
        raise HTTPException(401, detail="Token missing preferred_username claim")
    if token_user != user_id:
        raise HTTPException(403, detail="Access denied: not your report")
    return user_id
