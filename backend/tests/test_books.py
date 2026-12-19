import uuid

import pytest
from sqlalchemy import select

from app import tax
from app.db import Base, SessionLocal, engine
from app.models import Entry
from tests.conftest import make_token

pytestmark = pytest.mark.anyio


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


def line(**kw):
    return {"id": str(uuid.uuid4()), "day": "2027-01-10", "kind": "sale", "label": "Vente comptoir", "amount": 118_000, "vat_rate": 18, **kw}


def test_totals_and_included_vat():
    r = tax.books([{"kind": "sale", "amount": 118_000, "vat_rate": 18}, {"kind": "purchase", "amount": 59_000, "vat_rate": 18}, {"kind": "expense", "amount": 10_000, "vat_rate": 0}])
    assert r == {"sales": 118_000, "purchases": 59_000, "expenses": 10_000, "vat_collected": 18_000, "vat_deductible": 9_000, "balance": 49_000}


async def test_private_encrypted_idempotent_and_erasable(client, db):
    me, other = str(uuid.uuid4()), str(uuid.uuid4())
    assert (await client.get("/v1/entries?period=2027-01")).status_code == 401
    e = line()
    for _ in range(2):
        assert (await client.post("/v1/entries", json={"entries": [e]}, headers=bearer(me))).status_code == 200
    got = (await client.get("/v1/entries?period=2027-01", headers=bearer(me))).json()
    assert len(got["entries"]) == 1 and got["totals"]["vat_collected"] == 18_000
    assert (await client.get("/v1/entries?period=2027-02", headers=bearer(me))).json()["entries"] == []
    async with SessionLocal() as s:
        assert b"Vente" not in (await s.scalars(select(Entry))).one().data_enc
    assert (await client.get("/v1/entries?period=2027-01", headers=bearer(other))).json()["entries"] == []
    await client.delete(f"/v1/entries/{e['id']}", headers=bearer(other))
    assert len((await client.get("/v1/entries?period=2027-01", headers=bearer(me))).json()["entries"]) == 1
    await client.delete("/v1/company", headers=bearer(me))
    assert (await client.get("/v1/entries?period=2027-01", headers=bearer(me))).json()["entries"] == []


async def test_strict_input(client, db):
    h = bearer(str(uuid.uuid4()))
    for bad in (line(amount=0), line(vat_rate=20), line(kind="loan"), line(label=""), {**line(), "user_id": "x"}, line(day="1990-01-01")):
        assert (await client.post("/v1/entries", json={"entries": [bad]}, headers=h)).status_code == 422, bad
    assert (await client.post("/v1/entries", json={"entries": [line() for _ in range(101)]}, headers=h)).status_code == 422
    assert (await client.get("/v1/entries?period=2027-13", headers=h)).status_code == 422
