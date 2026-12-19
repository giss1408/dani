from datetime import date
from typing import Annotated, Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field
from regisse_kit.sso import Principal

from app import tax
from app.deps import current_principal
from app.errors import DomainError

router = APIRouter(prefix="/v1", dependencies=[Depends(current_principal)])

Amount = Annotated[int, Field(ge=0, le=tax.MAX_AMOUNT)]


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class CompanyIn(Strict):
    turnover_ttc: Amount
    activity: Literal["negoce", "services", "commerce", "general", "CGA"] | None = None
    profit: Amount = 0
    is_rate: Literal[0.25, 0.3] = 0.25


class VatIn(Strict):
    collected: Amount
    deductible: Amount


class PayrollIn(Strict):
    gross: Amount
    bonus: Amount = 0
    benefit: Amount = 0
    transport: Amount = 0
    city: Literal["abidjan", "bouake", "autres"] = "abidjan"
    parts: Literal[1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5] = 1


class PropertyIn(Strict):
    kind: Literal["bati", "non_bati"]
    zone: Literal["abidjan_ext", "abidjan_centre", "province", "abidjan"]
    area_m2: float = Field(gt=0, le=1e9)
    location_rate: float = Field(default=0, ge=0, le=1e6)
    build_coef: float = Field(default=1, ge=0, le=100)
    year_built: int | None = Field(default=None, ge=1800, le=2100)
    occupied: bool = True
    land_value_per_ha: Amount = 0


@router.post("/company-tax")
async def company_tax(body: CompanyIn) -> dict:
    try:
        return tax.company_tax(body.turnover_ttc, body.activity, body.profit, body.is_rate)
    except ValueError:
        raise DomainError("activity_required") from None


@router.post("/vat")
async def vat(body: VatIn) -> dict:
    return tax.vat(body.collected, body.deductible)


@router.post("/payroll")
async def payroll(body: PayrollIn) -> dict:
    return tax.payroll(body.gross, body.bonus, body.benefit, body.transport, body.city, body.parts)


@router.post("/property-tax")
async def property_tax(body: PropertyIn) -> dict:
    valid = tax.BUILT_RATES if body.kind == "bati" else tax.LAND_RATES
    if body.zone not in valid:
        raise DomainError("zone_invalid")
    return tax.property_tax(body.kind, body.zone, body.area_m2, body.location_rate, body.build_coef, body.year_built, body.occupied, body.land_value_per_ha)


@router.get("/deadlines")
async def deadlines() -> dict:
    return {"items": tax.deadlines(date.today())}


@router.get("/me")
async def me(p: Principal = Depends(current_principal)) -> dict:
    return {"role": p.role}
