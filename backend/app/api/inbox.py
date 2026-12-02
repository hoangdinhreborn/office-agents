"""Settings and notifications for the currently verified Gmail Inbox."""
from datetime import datetime
from typing import Literal
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, ConfigDict, Field, PositiveInt, model_validator
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.database.database import get_db
from app.database.models import InboxNotificationRecord
from app.integrations.gmail import GmailInboxProfile
from app.services import inbox_routing

router = APIRouter(prefix="/api/emails/inbox", tags=["Gmail Inbox"])


class SettingsUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: bool | None = Field(default=None, strict=True)
    ai_classification_enabled: bool | None = Field(default=None, strict=True)

    @model_validator(mode="after")
    def require_boolean_update(self):
        if not self.model_fields_set or any(getattr(self, field) is None for field in self.model_fields_set):
            raise ValueError("Cần truyền ít nhất một tùy chọn boolean.")
        return self


class SettingsResponse(BaseModel):
    enabled: bool
    ai_classification_enabled: bool
    connected: bool
    warning: str | None


class NotificationItem(BaseModel):
    id: int
    message_id: str
    subject: str
    sender_email: str
    received_at: str
    status: Literal["pending", "routed", "labeled", "needs_review", "uncertain"]
    detail: str | None
    project_id: str | None
    label_id: str | None = None
    label_name: str | None = None
    seen_at: str | None
    gmail_url: str


class NotificationPage(BaseModel):
    items: list[NotificationItem]
    unseen_count: int
    latest_id: int
    next_before_id: int | None
    account_key: str | None


class ReadRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ids: list[PositiveInt] | None = Field(None, min_length=1, max_length=500)
    all: Literal[True] | None = None

    @model_validator(mode="after")
    def require_one_selector(self):
        if (self.ids is None) == (self.all is None):
            raise ValueError("Chọn ids hoặc all=true.")
        return self


class ReadResponse(BaseModel):
    unseen_count: int


class RouteRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    project_id: str | None = Field(default=None, min_length=1, max_length=36)
    label_id: str | None = Field(default=None, min_length=1, max_length=255)

    @model_validator(mode="after")
    def require_one_destination(self):
        if len(self.model_fields_set) != 1 or (self.project_id is None and self.label_id is None):
            raise ValueError("Chọn đúng một label_id hoặc project_id.")
        return self


class GmailLabel(BaseModel):
    id: str
    name: str


class UserLabel(GmailLabel):
    model_config = ConfigDict(from_attributes=True)
    project_id: str | None
    project_title: str | None


class LabelList(BaseModel):
    items: list[UserLabel]


class NotificationPreview(BaseModel):
    body: str
    truncated: bool
    labels: list[GmailLabel]


def _gmail_mailbox_url(email: str | None = None) -> str:
    url = "https://mail.google.com/mail/"
    return f"{url}?authuser={quote(email, safe='')}" if email else url


def _payload(row: InboxNotificationRecord, profile: GmailInboxProfile) -> dict:
    return {
        "id": row.id, "message_id": row.message_id, "subject": row.subject,
        "sender_email": row.sender_email, "received_at": row.received_at.isoformat() + "Z",
        "status": row.status, "detail": row.detail, "project_id": row.project_id,
        "label_id": row.target_label_id, "label_name": row.target_label_name,
        "seen_at": row.seen_at.isoformat() + "Z" if row.seen_at else None,
        "gmail_url": _gmail_mailbox_url(profile.email),
    }


def _notifications(db: Session, key: str):
    return db.query(InboxNotificationRecord).filter(InboxNotificationRecord.account_key == key)


@router.get("/settings", response_model=SettingsResponse)
def get_settings(db: Session = Depends(get_db)):
    return inbox_routing.get_inbox_settings(db)


@router.put("/settings", response_model=SettingsResponse)
def put_settings(req: SettingsUpdate, db: Session = Depends(get_db)):
    return inbox_routing.set_inbox_settings(db, req.enabled, ai_classification_enabled=req.ai_classification_enabled)


@router.get("/labels", response_model=LabelList)
def list_labels(db: Session = Depends(get_db)):
    try:
        return {"items": inbox_routing.list_user_labels(db)}
    except inbox_routing.InboxConnectionError as exc:
        raise HTTPException(409, str(exc)) from exc


@router.get("/notifications", response_model=NotificationPage)
def list_notifications(
    after_id: int | None = Query(None, ge=0), before_id: int | None = Query(None, gt=0),
    limit: int = Query(30, ge=1, le=100), db: Session = Depends(get_db),
):
    profile = inbox_routing.current_profile()
    if profile is None:
        return {"items": [], "unseen_count": 0, "latest_id": 0, "next_before_id": None, "account_key": None}
    key = inbox_routing.account_key(profile)
    query = _notifications(db, key)
    latest = query.with_entities(func.max(InboxNotificationRecord.id)).scalar() or 0
    unseen = query.filter(InboxNotificationRecord.seen_at.is_(None)).count()
    if after_id is not None:
        query = query.filter(InboxNotificationRecord.id > after_id)
    if before_id is not None:
        query = query.filter(InboxNotificationRecord.id < before_id)
    incremental = after_id is not None
    sort = InboxNotificationRecord.id.asc() if incremental else InboxNotificationRecord.id.desc()
    rows = query.order_by(sort).limit(limit + 1).all()
    page = rows[:limit]
    if incremental:
        # Select the nearest newer rows first to avoid gaps, but retain UI ordering.
        page.reverse()
    return {
        "items": [_payload(row, profile) for row in page], "unseen_count": unseen, "latest_id": latest,
        "next_before_id": page[-1].id if not incremental and len(rows) > limit else None, "account_key": key,
    }


@router.post("/notifications/read", response_model=ReadResponse)
def mark_notifications_read(req: ReadRequest, db: Session = Depends(get_db)):
    profile = inbox_routing.current_profile()
    if profile is None:
        raise HTTPException(409, "Chưa xác nhận được tài khoản Gmail hiện tại.")
    unseen = _notifications(db, inbox_routing.account_key(profile)).filter(InboxNotificationRecord.seen_at.is_(None))
    selection = unseen if req.all else unseen.filter(InboxNotificationRecord.id.in_(req.ids))
    selection.update({InboxNotificationRecord.seen_at: datetime.utcnow()}, synchronize_session=False)
    db.commit()
    return {"unseen_count": unseen.count()}


@router.get("/notifications/{notification_id}/gmail-link", response_class=RedirectResponse, status_code=303)
def open_in_gmail(notification_id: PositiveInt, db: Session = Depends(get_db)):
    email, rfc_id = inbox_routing.gmail_link_identity(db, notification_id)
    url = _gmail_mailbox_url(email)
    if email and rfc_id:
        query = quote(f"in:anywhere rfc822msgid:{rfc_id}", safe="")
        url += f"#search/{query}"
    return RedirectResponse(url, status_code=303, headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"})


@router.get("/notifications/{notification_id}/preview", response_model=NotificationPreview)
def get_preview(notification_id: PositiveInt, response: Response, db: Session = Depends(get_db)):
    cache_headers = {"Cache-Control": "no-store"}
    response.headers.update(cache_headers)
    try:
        return inbox_routing.notification_preview(db, notification_id)
    except inbox_routing.InboxNotFoundError as exc:
        raise HTTPException(404, str(exc), headers=cache_headers) from exc
    except inbox_routing.InboxConnectionError as exc:
        raise HTTPException(409, str(exc), headers=cache_headers) from exc


@router.post("/notifications/{notification_id}/route", response_model=NotificationItem)
def route(req: RouteRequest, notification_id: PositiveInt, db: Session = Depends(get_db)):
    try:
        item, profile = inbox_routing.route_notification(db, notification_id, req.project_id, label_id=req.label_id)
    except inbox_routing.InboxNotFoundError as exc:
        raise HTTPException(404, str(exc)) from exc
    except (inbox_routing.InboxConnectionError, inbox_routing.InboxRouteError) as exc:
        raise HTTPException(409, str(exc)) from exc
    return _payload(item, profile)
