"""The signed-in person manages HER reminders only. The phone number comes from the verified token, never from the request."""

import uuid
from datetime import UTC, date, datetime
from typing import Literal

from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel, ConfigDict, Field
from regisse_kit.phone import mask_phone
from regisse_kit.sso import Principal
from sqlalchemy.ext.asyncio import AsyncSession

from app import security
from app.db import get_session
from app.deps import current_principal
from app.errors import DomainError, Unauthorized
from app.models import Subscription
from app.services import reminders

router = APIRouter(prefix="/v1/reminders")


class ReminderIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kinds: list[Literal["monthly", "annual", "property"]] = Field(min_length=1, max_length=3)
    lead_days: Literal[3, 7]
    consent: bool


def _identity(p: Principal) -> tuple[uuid.UUID, str]:
    phone = (p.phone_key or "").removeprefix("tel:")
    if not phone.startswith("+") or not phone[1:].isdigit():
        raise DomainError("phone_required")
    try:
        return uuid.UUID(p.sub), phone
    except ValueError:
        raise Unauthorized("invalid_token") from None


def _view(sub: Subscription | None, phone: str) -> dict:
    out = {"active": sub is not None, "phone": mask_phone(phone), "kinds": [], "lead_days": 7, "next": []}
    if sub:
        kinds = sub.kinds.split(",")
        out.update(kinds=kinds, lead_days=sub.lead_days, next=sorted(({"kind": k, "due": reminders.next_due(k, date.today()).isoformat()} for k in kinds), key=lambda x: x["due"]))
    return out


@router.get("")
async def read(p: Principal = Depends(current_principal), db: AsyncSession = Depends(get_session)) -> dict:
    uid, phone = _identity(p)
    return _view(await db.get(Subscription, uid), phone)


@router.put("")
async def save(body: ReminderIn, p: Principal = Depends(current_principal), db: AsyncSession = Depends(get_session)) -> dict:
    uid, phone = _identity(p)
    if not body.consent:
        raise DomainError("consent_required")
    sub = await db.get(Subscription, uid) or Subscription(user_id=uid)
    sub.phone_enc, sub.phone_hash = security.encrypt(phone), security.phone_hash(phone)
    sub.kinds, sub.lead_days = ",".join(sorted(set(body.kinds))), body.lead_days
    sub.consent_at, sub.consent_version = datetime.now(UTC), reminders.CONSENT_VERSION
    db.add(sub)
    await db.commit()
    return _view(sub, phone)


@router.delete("", status_code=204)
async def stop(p: Principal = Depends(current_principal), db: AsyncSession = Depends(get_session)) -> Response:
    uid, _ = _identity(p)
    await reminders.erase(db, uid)
    await db.commit()
    return Response(status_code=204)
