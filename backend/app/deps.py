"""Who is calling: a token of the platform `auth` service, verified locally, for the `taxpayer` app of product `dani`."""

from functools import lru_cache

import httpx
from anyio import to_thread
from fastapi import Header
from regisse_kit.sso import Principal, SsoError, SsoVerifier

from app.config import get_settings
from app.errors import Forbidden, Unauthorized


@lru_cache
def verifier() -> SsoVerifier:
    s = get_settings()
    return SsoVerifier(issuer=s.sso_issuer, audience=s.sso_audience, jwks_fetch=lambda: httpx.get(s.sso_jwks_url, timeout=5).raise_for_status().json())


def reset_verifier() -> None:
    verifier.cache_clear()


async def current_principal(authorization: str | None = Header(default=None)) -> Principal:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise Unauthorized("missing_token")
    try:
        p = await to_thread.run_sync(verifier().verify, authorization[7:].strip())
    except (SsoError, httpx.HTTPError, ValueError):
        raise Unauthorized("invalid_token") from None
    if p.app != "taxpayer":
        raise Forbidden("wrong_app")
    if p.must_change_password:
        raise Forbidden("password_change_required")
    return p
