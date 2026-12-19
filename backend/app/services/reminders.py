"""Which deadlines exist, who is due today, and one message per person, deadline and date."""

import asyncio
import logging
from datetime import UTC, date, datetime

import httpx
from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError

from app import security
from app.config import get_settings
from app.db import SessionLocal, engine
from app.models import Company, Declaration, Entry, Receipt, ReminderLog, Subscription
from app.services import whatsapp

log = logging.getLogger("dani.reminders")
LOCK_ID = 7240101
CONSENT_VERSION = "2026-12"
# kind -> (wording in the message, (month, day) pairs; month None = every month)
KINDS: dict[str, tuple[str, tuple[tuple[int | None, int], ...]]] = {
    "monthly": ("TVA, ITS, CNPS et taxe de votre régime", ((None, 15),)),
    "annual": ("la déclaration annuelle et le bilan", ((5, 30),)),
    "property": ("l'impôt foncier", ((1, 31), (3, 31))),
}
_MONTHS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"]


def next_due(kind: str, today: date) -> date:
    """The first deadline of this kind on or after today."""
    found = []
    for month, day in KINDS[kind][1]:
        if month is None:
            y, m = today.year, today.month
            if today.day > day:
                y, m = (y + 1, 1) if m == 12 else (y, m + 1)
            found.append(date(y, m, day))
        else:
            d = date(today.year, month, day)
            found.append(d if d >= today else date(today.year + 1, month, day))
    return min(found)


def french(d: date) -> str:
    return f"{d.day} {_MONTHS[d.month - 1]} {d.year}"


async def account_active(user_id) -> bool | None:
    """True / False from auth; None when we cannot know (then nothing is sent and we try again later)."""
    s = get_settings()
    if not s.auth_url or not s.service_key:
        return True if s.wa_mode == "log" else None
    try:
        async with httpx.AsyncClient(base_url=s.auth_url, headers={"X-Service-Key": s.service_key}, timeout=8) as c:
            r = await c.get(f"/v1/service/users/{user_id}")
    except httpx.HTTPError:
        return None
    return True if r.status_code == 200 else False if r.status_code == 404 else None


async def erase(db, user_id) -> None:
    await db.execute(delete(ReminderLog).where(ReminderLog.user_id == user_id))
    await db.execute(delete(Subscription).where(Subscription.user_id == user_id))


async def erase_all(db, user_id) -> None:
    """Everything dani keeps about one person (closed account)."""
    await erase(db, user_id)
    await db.execute(delete(Declaration).where(Declaration.user_id == user_id))
    await db.execute(delete(Company).where(Company.user_id == user_id))
    await db.execute(delete(Entry).where(Entry.user_id == user_id))
    await db.execute(delete(Receipt).where(Receipt.user_id == user_id))


async def _send_one(user_id, phone_enc: bytes, kind: str, due: date) -> bool:
    async with SessionLocal() as db:
        entry = ReminderLog(user_id=user_id, kind=kind, due_date=due, status="sending")  # claim first: never twice
        db.add(entry)
        try:
            await db.commit()
        except IntegrityError:
            return False
        try:
            entry.provider_id = await whatsapp.send_template(security.decrypt(phone_enc), [KINDS[kind][0], french(due)])
            entry.status = "sent"
        except whatsapp.WhatsAppError as e:
            if e.permanent:
                entry.status = "failed"
            else:
                await db.delete(entry)  # retried at a later tick, while the deadline has not passed
        await db.commit()
        return entry.status == "sent"


async def tick(now: datetime | None = None) -> int:
    now = now or datetime.now(UTC)
    if not 8 <= now.hour < 18:  # Abidjan is UTC: no message at night
        return 0
    today, sent = now.date(), 0
    async with SessionLocal() as db:
        subs = (await db.scalars(select(Subscription))).all()
        done = set((await db.execute(select(ReminderLog.user_id, ReminderLog.kind, ReminderLog.due_date).where(ReminderLog.due_date >= today))).all())
    for sub in subs:
        due = [(k, next_due(k, today)) for k in sub.kinds.split(",") if k in KINDS]
        due = [(k, d) for k, d in due if (d - today).days <= sub.lead_days and (sub.user_id, k, d) not in done]
        if not due:
            continue
        active = await account_active(sub.user_id)
        if active is False:  # account switched off or deleted at auth: forget the number
            async with SessionLocal() as db:
                await erase_all(db, sub.user_id)
                await db.commit()
        if not active:
            continue
        for kind, d in due:
            sent += int(await _send_one(sub.user_id, sub.phone_enc, kind, d))
    return sent


async def run_forever() -> None:
    while True:
        try:
            async with engine.connect() as conn:  # one runner across workers; the lock dies with the connection
                if await conn.scalar(select(func.pg_try_advisory_lock(LOCK_ID))):
                    try:
                        log.info("reminders sent: %s", await tick())
                    finally:
                        await conn.scalar(select(func.pg_advisory_unlock(LOCK_ID)))
        except Exception:  # noqa: BLE001: a failing tick must never stop the loop
            log.exception("reminder tick failed")
        await asyncio.sleep(get_settings().scheduler_seconds)
