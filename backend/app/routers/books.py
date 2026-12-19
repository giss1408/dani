"""The signed-in person's cash book (sales, purchases, expenses). Keyed by the token's user id, so one person never reaches another's lines.
This is a cash book, not SYSCOHADA accounting."""

import json
import uuid
from datetime import UTC, date, datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from regisse_kit.sso import Principal
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app import security, tax
from app.db import get_session
from app.deps import current_principal
from app.errors import DomainError
from app.models import Entry, Receipt
from app.routers.company import _uid

router = APIRouter(prefix="/v1/entries")
MAX_PER_PERSON = 20_000
MAX_RECEIPTS = 1_000
MAX_PHOTO = 1_048_576  # bytes; the app sends a reduced JPEG, far below this


class EntryIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: uuid.UUID
    day: date = Field(ge=date(2000, 1, 1), le=date(2100, 12, 31))
    kind: Literal["sale", "purchase", "expense"]
    label: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
    amount: int = Field(gt=0, le=tax.MAX_AMOUNT)
    vat_rate: Literal[0, 9, 12, 18] = 0
    reference: Annotated[str, StringConstraints(strip_whitespace=True, max_length=40)] = ""  # invoice or receipt number
    party: Annotated[str, StringConstraints(strip_whitespace=True, max_length=80)] = ""  # client or supplier


class BatchIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    entries: list[EntryIn] = Field(min_length=1, max_length=100)


def _view(row: Entry) -> dict:
    return {"id": str(row.id), "number": row.seq, "day": row.day.isoformat(), "created_at": row.created_at.isoformat(),
            "cancelled": row.cancelled_at is not None, "reference": "", "party": "", **json.loads(security.decrypt(row.data_enc))}


async def month_entries(db: AsyncSession, uid: uuid.UUID, period: str) -> list[dict]:
    y, m = int(period[:4]), int(period[5:])
    start, end = date(y, m, 1), date(y + m // 12, m % 12 + 1, 1)
    rows = (await db.scalars(select(Entry).where(Entry.user_id == uid, Entry.day >= start, Entry.day < end).order_by(Entry.day, Entry.seq))).all()
    return [_view(r) for r in rows]


def vat_trace(entries: list[dict], declared: int) -> dict:
    """The sales behind a declared VAT figure, frozen with the declaration, and what they do not explain."""
    lines = []
    for e in entries:
        if e["kind"] == "sale" and e["vat_rate"] and not e["cancelled"]:
            vat = tax.books([e])["vat_collected"]
            lines.append({k: e[k] for k in ("number", "day", "reference", "party", "label", "vat_rate")} | {"base": e["amount"] - vat, "vat": vat})
    traced = sum(x["vat"] for x in lines)
    return {"lines": lines, "traced": traced, "declared": declared, "difference": declared - traced}


@router.get("")
async def month(period: str = Query(pattern=r"^20\d{2}-(0[1-9]|1[0-2])$"), p: Principal = Depends(current_principal), db: AsyncSession = Depends(get_session)) -> dict:
    uid = _uid(p)
    items = await month_entries(db, uid, period)
    with_photo = set((await db.scalars(select(Receipt.entry_id).where(Receipt.user_id == uid, Receipt.entry_id.in_([uuid.UUID(e["id"]) for e in items])))).all())
    items = [{**e, "receipt": uuid.UUID(e["id"]) in with_photo} for e in items]
    return {"entries": items, "totals": tax.books(items)}


@router.post("")
async def save(body: BatchIn, p: Principal = Depends(current_principal), db: AsyncSession = Depends(get_session)) -> dict:
    uid = _uid(p)
    count = await db.scalar(select(func.count()).select_from(Entry).where(Entry.user_id == uid))
    if count + len(body.entries) > MAX_PER_PERSON:
        raise DomainError("too_many_entries")
    number = await db.scalar(select(func.coalesce(func.max(Entry.seq), 0)).where(Entry.user_id == uid))
    for e in {x.id: x for x in body.entries}.values():
        content = e.model_dump(exclude={"id", "day"})
        row = await db.get(Entry, (uid, e.id))
        if row is not None:  # sending the same line again is harmless; changing a recorded line is refused
            if row.day != e.day or json.loads(security.decrypt(row.data_enc)) != content:
                raise DomainError("entry_locked")
            continue
        number += 1
        db.add(Entry(user_id=uid, id=e.id, day=e.day, seq=number, data_enc=security.encrypt(json.dumps(content, separators=(",", ":")))))
    await db.commit()
    return {"saved": len(body.entries)}


@router.delete("/{entry_id}", status_code=204)
async def cancel(entry_id: uuid.UUID, p: Principal = Depends(current_principal), db: AsyncSession = Depends(get_session)) -> Response:
    """A recorded line is cancelled, not removed: it stays in the journal, with its number and receipt, and no longer counts."""
    row = await db.get(Entry, (_uid(p), entry_id))
    if row is not None and row.cancelled_at is None:
        row.cancelled_at = datetime.now(UTC)
        await db.commit()
    return Response(status_code=204)


async def _photo_body(request: Request) -> bytes:
    """Read at most MAX_PHOTO bytes and accept only a JPEG: the declared type is not trusted, the first bytes are."""
    data = bytearray()
    async for chunk in request.stream():
        data += chunk
        if len(data) > MAX_PHOTO:
            raise DomainError("photo_too_large")
    if request.headers.get("content-type") != "image/jpeg" or not data.startswith(b"\xff\xd8\xff"):
        raise DomainError("photo_invalid")
    return bytes(data)


@router.put("/{entry_id}/receipt", status_code=204)
async def attach(entry_id: uuid.UUID, request: Request, p: Principal = Depends(current_principal), db: AsyncSession = Depends(get_session)) -> Response:
    uid = _uid(p)
    if await db.get(Entry, (uid, entry_id)) is None:  # only on a line that is hers
        raise DomainError("entry_not_found")
    data = await _photo_body(request)
    row = await db.get(Receipt, (uid, entry_id))
    if row is not None:
        if security.decrypt_bytes(row.data_enc) != data:
            raise DomainError("entry_locked")
    else:
        if await db.scalar(select(func.count()).select_from(Receipt).where(Receipt.user_id == uid)) >= MAX_RECEIPTS:
            raise DomainError("too_many_receipts")
        row = Receipt(user_id=uid, entry_id=entry_id)
    row.data_enc = security.encrypt_bytes(data)
    db.add(row)
    await db.commit()
    return Response(status_code=204)


@router.get("/{entry_id}/receipt")
async def photo(entry_id: uuid.UUID, p: Principal = Depends(current_principal), db: AsyncSession = Depends(get_session)) -> Response:
    row = await db.get(Receipt, (_uid(p), entry_id))
    if row is None:
        return Response(status_code=404)
    return Response(content=security.decrypt_bytes(row.data_enc), media_type="image/jpeg")
