"""WhatsApp Business Cloud API (official). Outside the 24-hour window only APPROVED TEMPLATES can be sent. Template to submit:

    dani_rappel_echeance (category: UTILITY, language: fr)
    "Rappel dani : {{1}} à régler avant le {{2}}. Répondez STOP pour ne plus recevoir ces messages."
"""

import logging
import uuid

import httpx

from app.config import get_settings

log = logging.getLogger("dani.whatsapp")


class WhatsAppError(Exception):
    """`permanent` errors (bad number, template not approved) are not retried."""

    def __init__(self, message: str, *, permanent: bool = False):
        super().__init__(message)
        self.permanent = permanent


async def send_template(to_e164: str, params: list[str], *, client: httpx.AsyncClient | None = None) -> str:
    s = get_settings()
    if s.wa_mode == "log":
        log.info("whatsapp (log mode): message not sent")  # never the number nor the text
        return f"log-{uuid.uuid4().hex[:16]}"
    body = {"messaging_product": "whatsapp", "to": to_e164.lstrip("+"), "type": "template",
            "template": {"name": s.wa_template, "language": {"code": s.wa_language},
                         "components": [{"type": "body", "parameters": [{"type": "text", "text": p} for p in params]}]}}
    own = client is None
    c = client or httpx.AsyncClient(timeout=10)
    try:
        r = await c.post(f"https://graph.facebook.com/{s.wa_api_version}/{s.wa_phone_number_id}/messages", json=body,
                         headers={"Authorization": f"Bearer {s.wa_token}"})
    except httpx.HTTPError:
        raise WhatsAppError("network") from None
    finally:
        if own:
            await c.aclose()
    if r.status_code == 200:
        try:
            return r.json()["messages"][0]["id"]
        except (KeyError, IndexError, ValueError):
            raise WhatsAppError("unusable answer") from None
    code = None
    try:
        code = r.json().get("error", {}).get("code")
    except ValueError:
        pass
    permanent = r.status_code in (400, 404) and code not in (130429, 131056, 190)
    log.warning("whatsapp refused the message (status %s, code %s)", r.status_code, code)
    raise WhatsAppError(f"http {r.status_code}", permanent=permanent)
