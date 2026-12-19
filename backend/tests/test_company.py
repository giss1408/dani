import uuid

import pytest
from sqlalchemy import select

from app import tax
from app.db import Base, SessionLocal, engine
from app.models import Company, Declaration
from tests.conftest import make_token

pytestmark = pytest.mark.anyio

PERSON = {"name": "Awa Koné", "gross": 450_000, "transport": 30_000, "parts": 2}
COMPANY = {"name": "Boutique Plateau", "ncc": "1234567a", "annual_turnover": 380_000_000, "employees": [PERSON]}


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.fixture
async def db():
    async with engine.begin() as c:
        await c.run_sync(Base.metadata.drop_all)
        await c.run_sync(Base.metadata.create_all)


def bearer(uid: str):
    return {"Authorization": f"Bearer {make_token(sub=uid)}"}


def test_monthly_real_regime_carries_vat_credit():
    r = tax.monthly("RSI", None, 0, 100_000, 250_000, 50_000, [])
    assert r["total"] == 0 and r["vat_credit_forward"] == 200_000 and r["social"] == []


def test_monthly_flat_regime_with_salaries():
    staff = [{"gross": 450_000, "bonus": 0, "benefit": 0, "transport": 30_000, "city": "abidjan", "parts": 2}] * 2
    r = tax.monthly("TEE", "general", 3_000_000, 999, 0, 0, staff)
    assert r["dgi"][0][1] == 150_000 and r["dgi"][1][1] == 2 * 59_500
    assert r["total"] == r["total_dgi"] + r["total_social"] == 150_000 + 119_000 + 2 * (28_350 + 34_650 + 2_250 + 6_750)
    with pytest.raises(ValueError):
        tax.monthly("TEE", None, 1, 0, 0, 0, [])


async def test_needs_token_and_a_company_first(client, db):
    for path in ("/v1/company", "/v1/declarations", "/v1/declarations/2027-01"):
        assert (await client.get(path)).status_code == 401
    r = await client.put("/v1/declarations/2027-01", json={}, headers=bearer(str(uuid.uuid4())))
    assert r.status_code == 400 and r.json()["detail"] == "company_required"


async def test_input_is_strict(client, db):
    h = bearer(str(uuid.uuid4()))
    for bad in ({**COMPANY, "ncc": "12A"}, {**COMPANY, "employees": [PERSON] * 101}, {**COMPANY, "user_id": "x"}, {**COMPANY, "employees": [{**PERSON, "parts": 9}]}):
        assert (await client.put("/v1/company", json=bad, headers=h)).status_code == 422
    await client.put("/v1/company", json=COMPANY, headers=h)
    assert (await client.put("/v1/declarations/2027-13", json={}, headers=h)).status_code == 422
    assert (await client.put("/v1/declarations/2027-01", json={"result": {"total": 0}}, headers=h)).status_code == 422


async def test_saved_encrypted_computed_by_server_and_private(client, db):
    me, other = str(uuid.uuid4()), str(uuid.uuid4())
    r = await client.put("/v1/company", json=COMPANY, headers=bearer(me))
    assert r.json()["company"]["effective_regime"] == "RSI" and r.json()["company"]["ncc"] == "1234567A"
    entry = {"vat_collected": 1_800_000, "vat_deductible": 650_000, "employees": [PERSON]}
    saved = (await client.put("/v1/declarations/2027-01", json=entry, headers=bearer(me))).json()["declaration"]
    assert saved["result"]["total_dgi"] == 1_150_000 + 59_500
    async with SessionLocal() as s:
        blobs = [x.data_enc for x in (await s.scalars(select(Company))).all()] + [x.data_enc for x in (await s.scalars(select(Declaration))).all()]
    assert blobs and not any("Koné".encode() in b or b"1234567A" in b or b"Kon" in b for b in blobs)
    assert (await client.get("/v1/company", headers=bearer(other))).json()["company"] is None
    assert (await client.get("/v1/declarations/2027-01", headers=bearer(other))).json()["declaration"] is None
    await client.delete("/v1/company", headers=bearer(other))
    assert len((await client.get("/v1/declarations", headers=bearer(me))).json()["items"]) == 1
    assert (await client.delete("/v1/company", headers=bearer(me))).status_code == 204
    assert (await client.get("/v1/declarations", headers=bearer(me))).json()["items"] == []
