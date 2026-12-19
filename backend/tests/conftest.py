import base64
import os
import time
import uuid

os.environ.update({
    "DANI_ENV": "test",
    "DANI_SSO_ISSUER": "http://auth.test",
    "DANI_METRICS_TOKEN": "t" * 40,
    "DANI_FIELD_ENCRYPTION_KEY": base64.b64encode(b"e" * 32).decode(),
    "DANI_HASH_KEY": base64.b64encode(b"h" * 32).decode(),
    "DANI_WA_APP_SECRET": "app-secret",
    "DANI_WA_VERIFY_TOKEN": "verify-me",
    "DANI_DATABASE_URL": os.environ.get("TEST_DATABASE_URL", "postgresql+asyncpg://dani:dani@localhost:5440/dani_test"),
})

import jwt  # noqa: E402
import pytest  # noqa: E402
from cryptography.hazmat.primitives import serialization  # noqa: E402
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey  # noqa: E402
from httpx import ASGITransport, AsyncClient  # noqa: E402
from regisse_kit.sso import SsoVerifier  # noqa: E402

from app import deps  # noqa: E402
from app.main import app  # noqa: E402

_KEY = Ed25519PrivateKey.generate()
_PEM = _KEY.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())
_X = base64.urlsafe_b64encode(_KEY.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)).rstrip(b"=").decode()
JWKS = {"keys": [{"kty": "OKP", "crv": "Ed25519", "kid": "k1", "x": _X}]}


def make_token(*, sub: str | None = None, phone: str = "+2250102030405", app_name: str = "taxpayer", aud: str = "dani", pw_change: bool = False, exp_in: int = 600) -> str:
    now = int(time.time())
    claims = {"sub": sub or str(uuid.uuid4()), "iss": "http://auth.test", "aud": aud, "iat": now, "exp": now + exp_in, "sid": "sid-12345678",
              "role": "taxpayer", "roles": ["taxpayer"], "app": app_name, "amr": ["pwd"], "auth_time": now, "ph": f"tel:{phone}", "mcp": pw_change}
    return jwt.encode(claims, _PEM, algorithm="EdDSA", headers={"kid": "k1"})


@pytest.fixture(autouse=True)
def _verifier(monkeypatch):
    v = SsoVerifier(issuer="http://auth.test", audience="dani", jwks_fetch=lambda: JWKS)
    monkeypatch.setattr(deps, "verifier", lambda: v)


@pytest.fixture
async def client():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://dani.test") as c:
        yield c


@pytest.fixture
def auth():
    return {"Authorization": f"Bearer {make_token()}"}
