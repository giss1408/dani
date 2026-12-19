import hashlib
import hmac
import json
import uuid
from datetime import UTC, date, datetime

import pytest
from sqlalchemy import select

from app.db import Base, SessionLocal, engine
from app.models import ReminderLog, Subscription
from app.services import reminders, whatsapp
from tests.conftest import make_token

pytestmark = pytest.mark.anyio
ON = {"kinds": ["monthly"], "lead_days": 7, "consent": True}
MORNING = datetime(2027, 1, 10, 9, 0, tzinfo=UTC)


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.fixture
async def db():
    async with engine.begin() as c:
        await c.run_sync(Base.metadata.drop_all)
        await c.run_sync(Base.metadata.create_all)


@pytest.fixture
def sent(monkeypatch):
    out = []

    async def fake(to, params, **_):
        out.append((to, params))
        return f"id-{len(out)}"

    monkeypatch.setattr(whatsapp, "send_template", fake)
    return out


def bearer(uid: str, **kw):
    return {"Authorization": f"Bearer {make_token(sub=uid, **kw)}"}


async def rows(model):
    async with SessionLocal() as s:
        return (await s.scalars(select(model))).all()


def test_next_due():
    assert reminders.next_due("monthly", date(2026, 12, 16)) == date(2027, 1, 15)
    assert reminders.next_due("monthly", date(2027, 1, 15)) == date(2027, 1, 15)
    assert reminders.next_due("annual", date(2027, 6, 1)) == date(2028, 5, 30)
    assert reminders.next_due("property", date(2027, 2, 1)) == date(2027, 3, 31)


async def test_requires_token_and_consent(client, db):
    assert (await client.get("/v1/reminders")).status_code == 401
    h = bearer(str(uuid.uuid4()))
    r = await client.put("/v1/reminders", json={**ON, "consent": False}, headers=h)
    assert r.status_code == 400 and r.json()["detail"] == "consent_required"
    for bad in ({**ON, "kinds": []}, {**ON, "lead_days": 30}, {**ON, "phone": "+2250700000000"}):
        assert (await client.put("/v1/reminders", json=bad, headers=h)).status_code == 422
    assert await rows(Subscription) == []


async def test_phone_from_token_is_encrypted_and_isolated(client, db):
    me, other = str(uuid.uuid4()), str(uuid.uuid4())
    r = await client.put("/v1/reminders", json=ON, headers=bearer(me))
    assert r.status_code == 200 and r.json()["active"] and "0102030405" not in r.text
    [sub] = await rows(Subscription)
    assert b"2250102030405" not in sub.phone_enc
    assert (await client.get("/v1/reminders", headers=bearer(other))).json()["active"] is False
    await client.delete("/v1/reminders", headers=bearer(other))
    assert len(await rows(Subscription)) == 1
    assert (await client.delete("/v1/reminders", headers=bearer(me))).status_code == 204
    assert await rows(Subscription) == []


async def test_one_message_per_deadline_in_daytime_only(client, db, sent):
    await client.put("/v1/reminders", json=ON, headers=bearer(str(uuid.uuid4())))
    assert await reminders.tick(MORNING.replace(hour=2)) == 0
    assert await reminders.tick(MORNING.replace(day=7)) == 0  # 8 days before: too early
    assert await reminders.tick(MORNING) == 1
    assert await reminders.tick(MORNING.replace(day=12)) == 0  # already sent
    assert sent == [("+2250102030405", ["TVA, ITS, CNPS et taxe de votre régime", "15 janvier 2027"])]


async def test_transient_error_is_retried_permanent_is_not(client, db, monkeypatch):
    await client.put("/v1/reminders", json=ON, headers=bearer(str(uuid.uuid4())))
    calls = []

    async def fail(*_, permanent=False, **__):
        calls.append(1)
        raise whatsapp.WhatsAppError("x", permanent=len(calls) > 1)

    monkeypatch.setattr(whatsapp, "send_template", fail)
    for _ in range(3):
        assert await reminders.tick(MORNING) == 0
    assert len(calls) == 2
    assert [e.status for e in await rows(ReminderLog)] == ["failed"]


async def test_closed_account_is_forgotten(client, db, sent, monkeypatch):
    await client.put("/v1/reminders", json=ON, headers=bearer(str(uuid.uuid4())))

    async def gone(_):
        return False

    monkeypatch.setattr(reminders, "account_active", gone)
    assert await reminders.tick(MORNING) == 0
    assert sent == [] and await rows(Subscription) == []


async def test_stop_reply_needs_a_valid_signature(client, db):
    await client.put("/v1/reminders", json=ON, headers=bearer(str(uuid.uuid4())))
    body = json.dumps({"entry": [{"changes": [{"value": {"messages": [{"from": "2250102030405", "text": {"body": "STOP"}}]}}]}]}).encode()
    bad = await client.post("/webhooks/whatsapp", content=body, headers={"X-Hub-Signature-256": "sha256=00"})
    assert bad.status_code == 403 and len(await rows(Subscription)) == 1
    sig = "sha256=" + hmac.new(b"app-secret", body, hashlib.sha256).hexdigest()
    ok = await client.post("/webhooks/whatsapp", content=body, headers={"X-Hub-Signature-256": sig})
    assert ok.json() == {"ok": True, "stopped": 1} and await rows(Subscription) == []
    hand = await client.get("/webhooks/whatsapp", params={"hub.mode": "subscribe", "hub.verify_token": "verify-me", "hub.challenge": "42"})
    assert hand.text == "42"
