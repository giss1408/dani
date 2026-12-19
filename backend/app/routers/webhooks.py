"""Meta's webhook (public, no login). A reply "STOP" erases the subscription. Every POST is checked by HMAC over the raw body first."""

import hmac
import json

from fastapi import APIRouter, Depends, Query, Request, Response
from regisse_kit.webhooks import verify_hmac_sha256
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app import security
from app.config import get_settings
from app.db import get_session
from app.errors import Forbidden
from app.models import Subscription
from app.services import reminders

router = APIRouter(prefix="/webhooks", tags=["webhooks"])
STOP_WORDS = {"stop", "arret", "arrêt"}
MAX_BODY = 262_144


@router.get("/whatsapp")
async def verify(mode: str | None = Query(default=None, alias="hub.mode"), token: str | None = Query(default=None, alias="hub.verify_token"),
                 challenge: str | None = Query(default=None, alias="hub.challenge")) -> Response:
    expected = get_settings().wa_verify_token
    if mode == "subscribe" and expected and token and challenge and hmac.compare_digest(token.encode(), expected.encode()):
        return Response(content=challenge, media_type="text/plain")
    raise Forbidden("bad_verify_token")


@router.post("/whatsapp")
async def receive(request: Request, db: AsyncSession = Depends(get_session)) -> dict:
    raw = await request.body()
    secret = get_settings().wa_app_secret
    if len(raw) > MAX_BODY or not secret or not verify_hmac_sha256(request.headers.get("X-Hub-Signature-256"), raw, secret):
        raise Forbidden("bad_signature")
    stopped = 0
    try:
        for entry in json.loads(raw).get("entry", []):
            for change in entry.get("changes", []):
                for msg in (change.get("value") or {}).get("messages", []):
                    text = str((msg.get("text") or {}).get("body", "")).strip().lower().rstrip(".!")
                    if text in STOP_WORDS and str(msg.get("from", "")).isdigit():
                        h = security.phone_hash("+" + msg["from"])
                        for sub in (await db.scalars(select(Subscription).where(Subscription.phone_hash == h))).all():
                            await reminders.erase(db, sub.user_id)
                            stopped += 1
    except (ValueError, AttributeError, TypeError):
        return {"ok": True, "stopped": 0}  # signed but not the shape we know: nothing to do
    await db.commit()
    return {"ok": True, "stopped": stopped}
