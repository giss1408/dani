import uuid
from datetime import date, datetime

from sqlalchemy import Date, DateTime, LargeBinary, String, UniqueConstraint, func
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base


class Subscription(Base):
    """One person who asked to be reminded. Erased (not flagged) when she stops."""

    __tablename__ = "subscriptions"

    user_id: Mapped[uuid.UUID] = mapped_column(primary_key=True)  # the `auth` user id (token `sub`)
    phone_enc: Mapped[bytes] = mapped_column(LargeBinary)
    phone_hash: Mapped[str] = mapped_column(String(64), index=True)
    kinds: Mapped[str] = mapped_column(String(64))  # comma-separated
    lead_days: Mapped[int]
    consent_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    consent_version: Mapped[str] = mapped_column(String(16))


class ReminderLog(Base):
    """One line per (person, kind, due date): the unique constraint is what stops a second message. No phone number here."""

    __tablename__ = "reminder_log"
    __table_args__ = (UniqueConstraint("user_id", "kind", "due_date", name="uq_reminder_once"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(index=True)
    kind: Mapped[str] = mapped_column(String(16))
    due_date: Mapped[date] = mapped_column(Date)
    status: Mapped[str] = mapped_column(String(16))  # sending | sent | failed
    provider_id: Mapped[str | None] = mapped_column(String(128))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class Company(Base):
    """One company per account. The whole profile (NCC, RCCM, employees' names and pay) is one encrypted document."""

    __tablename__ = "companies"

    user_id: Mapped[uuid.UUID] = mapped_column(primary_key=True)
    data_enc: Mapped[bytes] = mapped_column(LargeBinary)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class Declaration(Base):
    """One month of one account: what was entered and what was computed, encrypted."""

    __tablename__ = "declarations"

    user_id: Mapped[uuid.UUID] = mapped_column(primary_key=True)
    period: Mapped[str] = mapped_column(String(7), primary_key=True)  # YYYY-MM
    data_enc: Mapped[bytes] = mapped_column(LargeBinary)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class Entry(Base):
    """One line of the cash book. The day stays readable to list a month; label, amount and type are encrypted."""

    __tablename__ = "entries"
    __table_args__ = (UniqueConstraint("user_id", "seq", name="uq_entry_number"),)

    user_id: Mapped[uuid.UUID] = mapped_column(primary_key=True)
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True)  # chosen by the client: saving twice does not duplicate
    day: Mapped[date] = mapped_column(Date, index=True)
    data_enc: Mapped[bytes] = mapped_column(LargeBinary)
    seq: Mapped[int]  # number given by the server, per person, never reused
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    cancelled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class Receipt(Base):
    """The photo of a receipt, attached to one cash book line. Encrypted."""

    __tablename__ = "receipts"

    user_id: Mapped[uuid.UUID] = mapped_column(primary_key=True)
    entry_id: Mapped[uuid.UUID] = mapped_column(primary_key=True)
    data_enc: Mapped[bytes] = mapped_column(LargeBinary)
