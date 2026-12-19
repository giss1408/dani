"""The signed-in person's cash book (sales, purchases, expenses). Keyed by the token's user id, so one person never reaches another's lines.
This is a cash book, not SYSCOHADA accounting."""

import json
import uuid
from datetime import date
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from regisse_kit.sso import Principal
from sqlalchemy import delete, func, select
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


class BatchIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    entries: list[EntryIn] = Field(min_length=1, max_length=100)


def _view(row: Entry) -> dict:
    return {"id": str(row.id), "day": row.day.isoformat(), **json.loads(security.decrypt(row.data_enc))}


@router.get("")
async def month(period: str = Query(pattern=r"^20\d{2}-(0[1-9]|1[0-2])$"), p: Principal = Depends(current_principal), db: AsyncSession = Depends(get_session)) -> dict:
    y, m = int(period[:4]), int(period[5:])
    start, end = date(y, m, 1), date(y + m // 12, m % 12 + 1, 1)
    rows = (await db.scalars(select(Entry).where(Entry.user_id == _uid(p), Entry.day >= start, Entry.day < end).order_by(Entry.day))).all()
    with_photo = set((await db.scalars(select(Receipt.entry_id).where(Receipt.user_id == _uid(p), Receipt.entry_id.in_([r.id for r in rows])))).all())
    items = [{**_view(r), "receipt": r.id in with_photo} for r in rows]
    return {"entries": items, "totals": tax.books(items)}


@router.post("")
async def save(body: BatchIn, p: Principal = Depends(current_principal), db: AsyncSession = Depends(get_session)) -> dict:
    uid = _uid(p)
    count = await db.scalar(select(func.count()).select_from(Entry).where(Entry.user_id == uid))
    if count + len(body.entries) > MAX_PER_PERSON:
        raise DomainError("too_many_entries")
    for e in {x.id: x for x in body.entries}.values():
        row = await db.get(Entry, (uid, e.id)) or Entry(user_id=uid, id=e.id)
        row.day = e.day
        row.data_enc = security.encrypt(json.dumps(e.model_dump(exclude={"id", "day"}), separators=(",", ":")))
        db.add(row)
    await db.commit()
    return {"saved": len(body.entries)}


@router.delete("/{entry_id}", status_code=204)
async def remove(entry_id: uuid.UUID, p: Principal = Depends(current_principal), db: AsyncSession = Depends(get_session)) -> Response:
    await db.execute(delete(Receipt).where(Receipt.user_id == _uid(p), Receipt.entry_id == entry_id))
    await db.execute(delete(Entry).where(Entry.user_id == _uid(p), Entry.id == entry_id))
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
    if row is None:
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
