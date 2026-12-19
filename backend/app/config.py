import base64
from functools import lru_cache
from typing import Literal

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict
from regisse_kit.db_url import to_asyncpg_url


class Settings(BaseSettings):
    """Everything comes from the environment (`.env.platform` on the platform). The only personal data dani keeps is the reminder
    subscription: the verified phone number (encrypted) and the person's choices. Calculations are never stored."""

    model_config = SettingsConfigDict(env_file=".env", env_prefix="DANI_", extra="ignore")

    env: Literal["dev", "test", "staging", "prod"] = "dev"
    database_url: str = "postgresql+asyncpg://dani:dani@localhost:5440/dani"
    # base64 (or 64 hex characters) of 32 random bytes each
    field_encryption_key: str = ""
    hash_key: str = ""
    # SSO: tokens of the platform `auth` service are verified locally with its JWKS.
    sso_issuer: str = ""
    sso_jwks_url: str = ""
    sso_audience: str = "dani"
    # Asked before each reminder: is this account still active? (service key of the product `dani`)
    auth_url: str = ""
    service_key: str = ""
    metrics_token: str = ""

    # WhatsApp Business Cloud API. `log` (default) sends nothing. `live` needs an approved template (docs in README).
    wa_mode: Literal["log", "live"] = "log"
    wa_token: str = ""
    wa_phone_number_id: str = ""
    wa_api_version: str = "v21.0"
    wa_app_secret: str = ""  # verifies X-Hub-Signature-256 of the webhook
    wa_verify_token: str = ""  # handshake token Meta sends when the webhook is registered
    wa_template: str = "dani_rappel_echeance"
    wa_language: str = "fr"
    # background loop that sends due reminders. Off in tests.
    scheduler: bool | None = None
    scheduler_seconds: int = 300

    @field_validator("database_url")
    @classmethod
    def _asyncpg(cls, v: str) -> str:
        return to_asyncpg_url(v)

    @field_validator("field_encryption_key", "hash_key")
    @classmethod
    def _key(cls, v: str) -> str:
        v = v.strip()
        if not v:
            return v
        if len(v) == 64 and all(c in "0123456789abcdefABCDEF" for c in v):
            return base64.b64encode(bytes.fromhex(v)).decode()  # what make-product-env.sh generates for `@random`
        if len(base64.b64decode(v)) != 32:
            raise ValueError("must be 32 random bytes (base64) or 64 hex characters")
        return v

    @property
    def scheduler_on(self) -> bool:
        return self.scheduler if self.scheduler is not None else self.env != "test"

    def validate_for_env(self) -> None:
        """Fail closed: a half-configured service must not start."""
        bad = []
        if self.wa_mode == "live":
            missing = [n for n in ("wa_token", "wa_phone_number_id", "wa_app_secret", "wa_verify_token", "auth_url", "service_key") if not getattr(self, n)]
            if missing:
                bad.append("wa_mode=live needs " + ", ".join(missing))
        if self.env in ("staging", "prod"):
            if not self.sso_issuer or not self.sso_jwks_url:
                bad.append("sso_issuer and sso_jwks_url are required")
            if self.env == "prod" and (not self.sso_issuer.startswith("https://") or "localhost" in self.sso_issuer):
                bad.append("sso_issuer must be a public https URL")
            if len(self.metrics_token) < 32:
                bad.append("metrics_token must be at least 32 characters")
            if "dani:dani@" in self.database_url:
                bad.append("database_url still has dev defaults")
            if not self.field_encryption_key or not self.hash_key or self.field_encryption_key == self.hash_key:
                bad.append("field_encryption_key and hash_key are required and must differ")
            if not self.auth_url or len(self.service_key) < 32:
                bad.append("auth_url and a service_key of at least 32 characters are required")
        if bad:
            raise RuntimeError("invalid configuration: " + "; ".join(bad))


@lru_cache
def get_settings() -> Settings:
    s = Settings()
    s.validate_for_env()
    return s
