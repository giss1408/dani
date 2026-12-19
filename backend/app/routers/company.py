"""The signed-in person's company and monthly declarations. Every query is keyed by the token's user id: no id comes from the request.
Totals are computed here from the entries; the client's own figures are never stored."""

import json
import uuid
from datetime import UTC, datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Path, Response
from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from regisse_kit.sso import Principal
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app import security, tax
from app.db import get_session
from app.deps import current_principal
from app.errors import DomainError, Unauthorized
from app.models import Company, Declaration, Entry, Receipt
from app.routers.calc import Amount

router = APIRouter(prefix="/v1")

Text = Annotated[str, StringConstraints(strip_whitespace=True, max_length=80)]
Period = Annotated[str, Path(pattern=r"^20\d{2}-(0[1-9]|1[0-2])$")]
Activity = Literal["negoce", "services", "commerce", "general", "CGA"]


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Employee(Strict):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
    gross: Amount
    bonus: Amount = 0
    benefit: Amount = 0
    transport: Amount = 0
    city: Literal["abidjan", "bouake", "autres"] = "abidjan"
    parts: Literal[1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5] = 1


Employees = Annotated[list[Employee], Field(max_length=100)]


class CompanyIn(Strict):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
    ncc: Annotated[str, StringConstraints(strip_whitespace=True, to_upper=True, pattern=r"^\d{7}[A-Za-z]$")]
    rccm: Text = ""
    naf: Text = ""
    annual_turnover: Amount
    regime: Literal["TCE", "TEE", "RME", "RSI", "RNI"] | None = None  # None: from the annual turnover
    activity: Activity | None = None
    employees: Employees = []


class DeclarationIn(Strict):
    activity: Activity | None = None
    turnover: Amount = 0
    vat_collected: Amount = 0
    vat_deductible: Amount = 0
    vat_credit: Amount = 0
    employees: Employees = []
    filed: bool = False  # the person says she submitted it on e-impots: dani does not submit anything


def _uid(p: Principal) -> uuid.UUID:
    try:
        return uuid.UUID(p.sub)
    except ValueError:
        raise Unauthorized("invalid_token") from None


def _seal(data: dict) -> bytes:
    return security.encrypt(json.dumps(data, separators=(",", ":")))


def _open(blob: bytes) -> dict:
    return json.loads(security.decrypt(blob))


def _company_view(data: dict) -> dict:
    return {**data, "effective_regime": data["regime"] or tax.determine_regime(data["annual_turnover"])}


@router.get("/company")
async def read_company(p: Principal = Depends(current_principal), db: AsyncSession = Depends(get_session)) -> dict:
    row = await db.get(Company, _uid(p))
    return {"company": _company_view(_open(row.data_enc)) if row else None}


@router.put("/company")
async def save_company(body: CompanyIn, p: Principal = Depends(current_principal), db: AsyncSession = Depends(get_session)) -> dict:
    uid = _uid(p)
    row = await db.get(Company, uid) or Company(user_id=uid)
    data = body.model_dump()
    row.data_enc, row.updated_at = _seal(data), datetime.now(UTC)
    db.add(row)
    await db.commit()
    return {"company": _company_view(data)}


@router.delete("/company", status_code=204)
async def erase_company(p: Principal = Depends(current_principal), db: AsyncSession = Depends(get_session)) -> Response:
    uid = _uid(p)
    await db.execute(delete(Declaration).where(Declaration.user_id == uid))
    await db.execute(delete(Company).where(Company.user_id == uid))
    await db.execute(delete(Entry).where(Entry.user_id == uid))
    await db.execute(delete(Receipt).where(Receipt.user_id == uid))
    await db.commit()
    return Response(status_code=204)


@router.get("/declarations")
async def history(p: Principal = Depends(current_principal), db: AsyncSession = Depends(get_session)) -> dict:
    rows = (await db.scalars(select(Declaration).where(Declaration.user_id == _uid(p)).order_by(Declaration.period.desc()).limit(36))).all()
    items = []
    for row in rows:
        d = _open(row.data_enc)
        items.append({"period": row.period, "total": d["result"]["total"], "vat_credit_forward": d["result"]["vat_credit_forward"], "filed": d["entry"]["filed"]})
    return {"items": items}


@router.get("/declarations/{period}")
async def read_declaration(period: Period, p: Principal = Depends(current_principal), db: AsyncSession = Depends(get_session)) -> dict:
    row = await db.get(Declaration, (_uid(p), period))
    return {"declaration": _open(row.data_enc) if row else None}


@router.put("/declarations/{period}")
async def save_declaration(period: Period, body: DeclarationIn, p: Principal = Depends(current_principal), db: AsyncSession = Depends(get_session)) -> dict:
    uid = _uid(p)
    company = await db.get(Company, uid)
    if company is None:
        raise DomainError("company_required")
    regime = _company_view(_open(company.data_enc))["effective_regime"]
    entry = body.model_dump()
    try:
        result = tax.monthly(regime, body.activity, body.turnover, body.vat_collected, body.vat_deductible, body.vat_credit, entry["employees"])
    except ValueError:
        raise DomainError("activity_required") from None
    row = await db.get(Declaration, (uid, period)) or Declaration(user_id=uid, period=period)
    from app.routers.books import month_entries, vat_trace  # books imports this module

    data = {"period": period, "entry": entry, "result": result}
    if regime not in tax.ACTIVITY_RATES:  # VAT regimes: keep the sales that justify the figure, as they were on that day
        data["vat_trace"] = vat_trace(await month_entries(db, uid, period), body.vat_collected)
    row.data_enc, row.updated_at = _seal(data), datetime.now(UTC)
    db.add(row)
    await db.commit()
    return {"declaration": data}
