"""Gmail Inbox routing: metadata only, with a mailbox-local checkpoint and write journal."""
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import hashlib
import json
import logging
import re
from threading import Lock, RLock
import unicodedata

from googleapiclient.errors import HttpError
from sqlalchemy.orm import Session

from app.config import settings
from app.database.models import InboxMailboxRecord, InboxNotificationRecord, ProjectMemberRecord, ProjectRecord
from app.integrations.gmail import GmailInboxConnectionChanged, GmailInboxMetadata, GmailInboxProfile, gmail_service
from app.services import inbox_classifier

logger = logging.getLogger(__name__)
# The application runs one dispatcher in a single backend process. Manual routes and
# setting changes share this lock so they cannot compete with a dispatcher write.
_write_lock = RLock()
_ai_lock = Lock()  # Only serializes inference drains; never used by discovery or requests.
_EXCLUDED = {"SENT", "DRAFT", "SPAM", "TRASH"}
_SYSTEM_LABELS = _EXCLUDED | {"INBOX", "UNREAD", "STARRED", "IMPORTANT", "CHAT", "SNOOZED", "MUTED"}
_MAX_AI_PER_POLL = 3
_HISTORY_OVERLAP = timedelta(hours=48)
_NOT_CONNECTED = "Chưa xác nhận được tài khoản Gmail hiện tại. Kiểm tra kết nối Google và thử lại."


class InboxConnectionError(Exception):
    pass


class InboxNotFoundError(Exception):
    pass


class InboxRouteError(Exception):
    pass


def _fold(value: str) -> str:
    return unicodedata.normalize("NFKC", value).strip().casefold()


def _domain(value: str) -> str:
    try:
        return _fold(value).encode("idna").decode("ascii")
    except UnicodeError:
        return ""


def _email(value: str) -> str:
    local, at, domain = _fold(value).rpartition("@")
    domain = _domain(domain)
    return f"{local}@{domain}" if local and at and domain else ""


def _matches(rules_json: str, sender: str, subject: str) -> bool:
    try:
        rules = json.loads(rules_json)
    except (ValueError, TypeError):
        return False
    if not isinstance(rules, list):
        return False
    for rule in rules:
        if not isinstance(rule, dict) or not all(isinstance(v, str) or v is None for v in rule.values()):
            continue
        raw_email, raw_domain = rule.get("sender_email") or "", rule.get("sender_domain") or ""
        keyword = _fold(rule.get("subject_contains") or "")
        if not (raw_email or raw_domain or keyword) or (raw_email and raw_domain):
            continue
        if raw_email and (not sender or sender != _email(raw_email)):
            continue
        if raw_domain and (not sender or sender.rpartition("@")[2] != _domain(raw_domain)):
            continue
        if keyword and keyword not in subject:
            continue
        return True
    return False


def account_key(profile: GmailInboxProfile) -> str:
    return hashlib.sha256(f"gmail-inbox:{profile.email}".encode()).hexdigest()


def current_profile(*, fresh: bool = False) -> GmailInboxProfile | None:
    try:
        return gmail_service.get_inbox_profile(fresh=fresh)
    except PermissionError:
        return None
    except Exception as exc:
        logger.warning("Could not verify Inbox Gmail profile (%s)", type(exc).__name__)
        return None


def _settings_payload(db: Session, profile: GmailInboxProfile | None) -> dict:
    if profile is None:
        return {"enabled": False, "connected": False, "warning": _NOT_CONNECTED, "ai_classification_enabled": False}
    mailbox = db.get(InboxMailboxRecord, account_key(profile))
    enabled = bool(mailbox and mailbox.enabled)
    warnings = []
    if enabled and not settings.email_poller_enabled:
        warnings.append("Tác vụ kiểm tra Hộp thư đến tự động đang tạm dừng.")
    if enabled and mailbox.last_recovery_at is not None:
        warnings.append("Mốc lịch sử Gmail đã hết hạn. Chỉ khôi phục thư còn trong Hộp thư đến từ tối đa 48 giờ trước mốc kiểm tra gần nhất.")
    return {"enabled": enabled, "connected": True, "warning": " ".join(warnings) or None,
            "ai_classification_enabled": bool(mailbox and mailbox.ai_classification_enabled)}


def get_inbox_settings(db: Session) -> dict:
    return _settings_payload(db, current_profile())


def set_inbox_settings(db: Session, enabled: bool | None = None, *, ai_classification_enabled: bool | None = None) -> dict:
    with _write_lock:
        checked_at = datetime.utcnow()
        profile = current_profile(fresh=True)
        if profile is None:
            return _settings_payload(db, None)
        key = account_key(profile)
        mailbox = db.get(InboxMailboxRecord, key)
        if mailbox is None:
            mailbox = InboxMailboxRecord(account_key=key)
            db.add(mailbox)
        if enabled is True and not mailbox.enabled:
            # Baseline only, never enumerate the current inbox on enable.
            mailbox.enabled = True
            mailbox.history_id = profile.history_id
            mailbox.enabled_at = mailbox.checkpoint_at = checked_at
            mailbox.last_recovery_at = None
        elif enabled is False and mailbox.enabled:
            mailbox.enabled = False
            mailbox.history_id = mailbox.enabled_at = mailbox.checkpoint_at = None
        if ai_classification_enabled is not None:
            mailbox.ai_classification_enabled = ai_classification_enabled
        if ai_classification_enabled is False or enabled is False:
            db.query(InboxNotificationRecord).filter_by(account_key=key, stage="ai_pending").update({
                InboxNotificationRecord.status: "needs_review", InboxNotificationRecord.stage: "review",
                InboxNotificationRecord.detail: _NO_MATCH,
            }, synchronize_session=False)
        db.commit()
        return _settings_payload(db, profile)


def _any_enabled(db: Session) -> bool:
    return db.query(InboxMailboxRecord.account_key).filter(InboxMailboxRecord.enabled.is_(True)).first() is not None


def inbox_routing_enabled(db: Session) -> bool:
    """Report only the current verified mailbox's setting; never guess after an OAuth change."""
    if not _any_enabled(db):
        return False
    profile = current_profile()
    return bool(profile and _settings_payload(db, profile)["enabled"])


@dataclass(frozen=True)
class _ProjectRoute:
    id: str
    title: str
    mail_label_id: str | None
    mail_label_name: str | None
    inbox_rules_json: str


@dataclass(frozen=True)
class _Label:
    id: str
    name: str
    project_id: str | None = None
    project_title: str | None = None


@dataclass
class _Projects:
    projects: dict[str, _ProjectRoute]
    labels: dict[str, str]  # validated project -> label mapping
    owners_by_label: dict[str, set[str]]  # includes stale and ambiguous claims
    members_by_email: dict[str, set[str]]
    user_labels: dict[str, _Label]


def _project_state(db: Session) -> tuple[dict[str, _ProjectRoute], dict[str, set[str]]]:
    projects = {p.id: _ProjectRoute(p.id, p.title, p.mail_label_id, p.mail_label_name, p.inbox_rules_json)
                for p in db.query(ProjectRecord).filter(ProjectRecord.deleted_at.is_(None)).populate_existing()}
    member_rows = (db.query(ProjectMemberRecord.email, ProjectMemberRecord.project_id)
                   .join(ProjectRecord).filter(ProjectRecord.deleted_at.is_(None)).all()) if projects else []
    members: dict[str, set[str]] = {}
    for email, project_id in member_rows:
        normalized = _email(email)
        if normalized:
            members.setdefault(normalized, set()).add(project_id)
    db.rollback()  # Snapshot is detached from the read transaction before Gmail I/O.
    return projects, members


def _project_catalog(db: Session, profile: GmailInboxProfile) -> _Projects:
    projects, members = _project_state(db)
    owners_by_label: dict[str, set[str]] = {}
    labels: dict[str, str] = {}
    # IDs are mailbox-local; require ID AND name for project association.
    by_name: dict[str, set[str]] = {}
    names: dict[str, str] = {}
    for label in gmail_service.inbox_project_labels(profile):
        if label.get("id") and label.get("name"):
            names[label["id"]] = label["name"]
            by_name.setdefault(_fold(label["name"]), set()).add(label["id"])
    for project in projects.values():
        name, label_id = _fold(project.mail_label_name or ""), project.mail_label_id
        candidates = by_name.get(name, set())
        protected = candidates | ({label_id} if label_id in names else set())
        for candidate in protected:
            owners_by_label.setdefault(candidate, set()).add(project.id)
        if label_id and name and candidates == {label_id}:
            labels[project.id] = label_id
    labels = {project_id: label_id for project_id, label_id in labels.items()
              if len(owners_by_label[label_id]) == 1}
    linked = {label_id: projects[project_id] for project_id, label_id in labels.items()}
    user_labels = {label_id: _Label(label_id, name, linked[label_id].id, linked[label_id].title)
                   if label_id in linked else _Label(label_id, name) for label_id, name in names.items()}
    return _Projects(projects, labels, owners_by_label, members, user_labels)


def _http_status(exc: Exception) -> int | None:
    return exc.resp.status if isinstance(exc, HttpError) else None


def _metadata(profile: GmailInboxProfile, message_id: str) -> GmailInboxMetadata | None:
    try:
        return gmail_service.inbox_message_metadata(profile, message_id)
    except HttpError as exc:
        if exc.resp.status == 404:
            return None
        raise


def _review(db: Session, item: InboxNotificationRecord, detail: str, *, uncertain: bool = False) -> None:
    item.status = "uncertain" if uncertain else "needs_review"
    item.stage = "review"
    item.detail = detail
    if not uncertain:
        item.project_id = item.target_label_id = item.target_label_name = None
    db.commit()


def _finish(db: Session, item: InboxNotificationRecord, label: _Label, status: str) -> None:
    item.status = status
    item.stage = "done"
    item.detail = None
    item.project_id = label.project_id
    item.target_label_id, item.target_label_name = label.id, label.name
    if label.project_id is not None:
        # Commit together so a crash cannot lose the project analysis wake-up.
        db.query(ProjectRecord).filter(ProjectRecord.id == label.project_id, ProjectRecord.deleted_at.is_(None)).update(
            {ProjectRecord.inbox_sync_requested_at: datetime.utcnow()}, synchronize_session=False,
        )
    db.commit()


def _apply(db: Session, profile: GmailInboxProfile, item: InboxNotificationRecord, label: _Label,
           metadata: GmailInboxMetadata) -> None:
    # A crash on either side leaves the target for read-only reconciliation.
    item.status = "uncertain"
    item.stage = "applying"
    item.detail = "Đang chờ xác nhận từ Gmail."
    item.project_id, item.target_label_id, item.target_label_name = label.project_id, label.id, label.name
    message_id, item_id = item.message_id, item.id
    db.commit()
    try:
        labels = gmail_service.route_inbox_message(profile, message_id, label.id)
    except GmailInboxConnectionChanged:
        _review(db, item, "Kết nối Gmail đã thay đổi; hãy thử lại.")
        return
    except Exception as exc:
        if _http_status(exc) in {400, 401, 403, 404, 422, 429}:
            _review(db, item, "Gmail không chuyển được thư. Kiểm tra quyền và nhãn rồi thử lại.")
        else:
            logger.warning("Inbox modify result unknown for notification %s (%s)", item_id, type(exc).__name__)
        return
    if (label.id in labels and "INBOX" not in labels and not (labels & _EXCLUDED)
            and (metadata.label_ids - {"INBOX"}) <= labels):
        _finish(db, item, label, "routed")


def _destinations(catalog: _Projects, metadata: GmailInboxMetadata) -> set[str]:
    sender, subject = _email(metadata.sender_email), _fold(metadata.subject)
    explicit = {p.id for p in catalog.projects.values() if _matches(p.inbox_rules_json, sender, subject)}
    return explicit or catalog.members_by_email.get(sender, set())


def _existing_user_labels(catalog: _Projects, metadata: GmailInboxMetadata) -> tuple[set[str], set[str]]:
    existing = set(metadata.label_ids & catalog.user_labels.keys())
    unknown = {key for key in metadata.label_ids - existing - _SYSTEM_LABELS if not key.startswith("CATEGORY_")}
    return existing, unknown


def _process(
    db: Session, profile: GmailInboxProfile, catalog: _Projects, item: InboxNotificationRecord,
    metadata: GmailInboxMetadata | None, *, manual_project: str | None = None, manual_label: str | None = None,
    ai_label: str | None = None, allow_mutation: bool = True,
) -> bool:
    """Process a known state; return True iff there is no rule/membership and AI could arbitrate."""
    reconciling = item.status == "uncertain"
    if metadata is None or metadata.label_ids & _EXCLUDED or _email(metadata.sender_email) == _email(profile.email):
        _review(db, item, "Thư không còn phù hợp để chuyển khỏi Hộp thư đến Gmail.", uncertain=reconciling)
        return False
    existing, unknown = _existing_user_labels(catalog, metadata)
    if reconciling and "INBOX" not in metadata.label_ids and item.target_label_id in existing:
        journal_label = catalog.user_labels[item.target_label_id]
        if (journal_label.project_id == item.project_id
                and (item.target_label_name is None or item.target_label_name == journal_label.name)
                and not (journal_label.project_id is None and journal_label.id in catalog.owners_by_label)):
            _finish(db, item, journal_label, "routed")
        else:
            _review(db, item, "Nhãn Gmail đã thay đổi; không xác nhận được lần chuyển trước.", uncertain=True)
        return False
    if unknown:
        _review(db, item, "Nhãn trên thư Gmail đã thay đổi; kiểm tra rồi thử lại.", uncertain=reconciling)
        return False
    if existing and (manual_label is None or not allow_mutation):
        if len(existing) != 1:
            _review(db, item, "Thư đã có nhiều nhãn Gmail; hãy chọn nhãn.", uncertain=reconciling)
            return False
        label = catalog.user_labels[next(iter(existing))]
        if label.id in catalog.owners_by_label and label.project_id is None:
            _review(db, item, "Thư đã có nhãn nhưng cấu hình nhãn dự án đã thay đổi; không chuyển thư.",
                    uncertain=reconciling)
            return False
        _finish(db, item, label, "labeled")
        return False
    if "INBOX" not in metadata.label_ids:
        _review(db, item, "Thư không còn trong Hộp thư đến; không thay đổi nhãn Gmail.", uncertain=reconciling)
        return False
    if reconciling and manual_project is None and manual_label is None:
        _review(db, item, "Chưa xác nhận được lần chuyển trước; có thể chọn chuyển lại.", uncertain=True)
        return False
    if not allow_mutation:
        _review(db, item, "Thư đã thay đổi trong Gmail; kiểm tra rồi thử lại.", uncertain=reconciling)
        return False
    if manual_label is not None:
        label = catalog.user_labels[manual_label]
    else:
        destinations = {manual_project} if manual_project is not None else _destinations(catalog, metadata)
        if len(destinations) > 1:
            _review(db, item, "Thư khớp nhiều dự án; hãy chọn nhãn.")
            return False
        if destinations:
            label_id = catalog.labels.get(next(iter(destinations)))
            if not label_id:
                _review(db, item, "Không tìm được nhãn dự án trong tài khoản Gmail hiện tại.")
                return False
            label = catalog.user_labels[label_id]
        elif ai_label is not None:
            label = catalog.user_labels.get(ai_label)
            if label is None or (label.project_id is None and label.id in catalog.owners_by_label):
                _review(db, item, "Nhãn Gmail đã thay đổi; hãy chọn nhãn.")
                return False
        else:
            return True
    message_id = item.message_id
    if _project_state(db) != (catalog.projects, catalog.members_by_email):
        _review(db, item, "Cấu hình dự án hoặc nhãn Gmail đã thay đổi; kiểm tra rồi thử lại.")
        return False
    try:
        current_label = gmail_service.inbox_project_label(profile, label.id)
    except HttpError as exc:
        if exc.resp.status != 404:
            raise
        current_label = {}
    if current_label.get("id") != label.id or current_label.get("type") != "user" or current_label.get("name") != label.name:
        _review(db, item, "Nhãn đã thay đổi trong Gmail; kiểm tra rồi thử lại.")
        return False
    latest = _metadata(profile, message_id)
    if latest != metadata:
        _process(db, profile, catalog, item, latest, manual_project=manual_project, manual_label=manual_label,
                 allow_mutation=False)
        return False
    _apply(db, profile, item, label, metadata)
    return False


def _history_candidates(profile: GmailInboxProfile, history_id: str) -> tuple[dict[str, None], str]:
    candidates: dict[str, None] = {}
    page_token = None
    seen_tokens: set[str] = set()
    while True:
        page = gmail_service.inbox_history_page(profile, history_id, page_token)
        for event in page.get("history", []):
            for change in event.get("messagesAdded", []):
                if msg_id := change.get("message", {}).get("id"):
                    candidates[msg_id] = None
            for change in event.get("labelsAdded", []):
                if "INBOX" in change.get("labelIds", []) and (msg_id := change.get("message", {}).get("id")):
                    candidates[msg_id] = None
        page_token = page.get("nextPageToken")
        if not page_token:
            return candidates, str(page.get("historyId") or profile.history_id)
        if page_token in seen_tokens:
            raise RuntimeError("Gmail repeated a history page token")
        seen_tokens.add(page_token)


def _recovery_candidates(profile: GmailInboxProfile, since: datetime) -> dict[str, None]:
    candidates: dict[str, None] = {}
    page_token = None
    # Gmail search uses whole seconds; the exact floor is enforced using internalDate.
    after_epoch = int(since.replace(tzinfo=timezone.utc).timestamp()) - 1
    seen_tokens: set[str] = set()
    while True:
        page = gmail_service.inbox_messages_page(profile, after_epoch, page_token)
        for message in page.get("messages", []):
            if msg_id := message.get("id"):
                candidates[msg_id] = None
        page_token = page.get("nextPageToken")
        if not page_token:
            return candidates
        if page_token in seen_tokens:
            raise RuntimeError("Gmail repeated an Inbox listing page token")
        seen_tokens.add(page_token)


@dataclass(frozen=True)
class _AIJob:
    item_id: int
    metadata: GmailInboxMetadata
    candidates: tuple[inbox_classifier.Candidate, ...]
    enabled_at: datetime


def _ai_candidates(catalog: _Projects) -> tuple[inbox_classifier.Candidate, ...]:
    return tuple(inbox_classifier.Candidate(label.id, label.name) for label in
                 sorted(catalog.user_labels.values(), key=lambda label: label.id)
                 if label.project_id is not None or label.id not in catalog.owners_by_label)


_NO_MATCH = "Không tìm được nhãn phù hợp; hãy chọn nhãn."


def _poll_mailbox(db: Session, profile: GmailInboxProfile, key: str, since: datetime) -> None:
    mailbox = db.get(InboxMailboxRecord, key)
    if not mailbox or not mailbox.enabled:
        return
    ai_enabled = mailbox.ai_classification_enabled
    if not mailbox.history_id or not mailbox.enabled_at:
        mailbox.history_id = profile.history_id
        mailbox.enabled_at = mailbox.checkpoint_at = since
        db.commit()
        return
    retry_ids = {message_id: None for (message_id,) in db.query(InboxNotificationRecord.message_id).filter(
        InboxNotificationRecord.account_key == key, InboxNotificationRecord.stage.in_(("pending", "applying")),
    ).order_by(InboxNotificationRecord.id)}
    # Cap the cursor to the profile sampled before listing. If mail arrives
    # during the scan, overlap is cheap (dedupe) and cannot skip it.
    enabled_at = mailbox.enabled_at
    floor, cursor, checkpoint_at = enabled_at, mailbox.history_id, mailbox.checkpoint_at
    db.rollback()
    recovering = False
    try:
        candidates, observed_cursor = _history_candidates(profile, cursor)
        next_cursor = str(max(int(cursor), min(int(profile.history_id), int(observed_cursor))))
    except HttpError as exc:
        if exc.resp.status != 404:
            raise
        recovering = True
        floor = max(floor, (checkpoint_at or since) - _HISTORY_OVERLAP)
        candidates = _recovery_candidates(profile, floor)
        next_cursor = profile.history_id
    ready: list[tuple[InboxNotificationRecord, GmailInboxMetadata | None]] = []
    incomplete = False
    for message_id in retry_ids | candidates:
        # Gmail-generated IDs are safe to use as link fragments and API arguments.
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", message_id):
            continue
        item = db.query(InboxNotificationRecord).filter_by(account_key=key, message_id=message_id).first()
        if item and item.stage not in {"pending", "applying"}:
            continue
        db.rollback()
        try:
            metadata = _metadata(profile, message_id)
        except GmailInboxConnectionChanged:
            raise
        except Exception as exc:
            logger.warning("Could not read Inbox candidate metadata (%s)", type(exc).__name__)
            incomplete = True
            continue
        if not item:
            if (metadata is None or "INBOX" not in metadata.label_ids or metadata.label_ids & _EXCLUDED
                    or _email(metadata.sender_email) == _email(profile.email) or metadata.received_at < floor):
                continue
            item = InboxNotificationRecord(account_key=key, message_id=message_id, subject=metadata.subject,
                                           sender_email=metadata.sender_email, received_at=metadata.received_at)
            db.add(item)
            db.commit()
        ready.append((item, metadata))
    if not incomplete:
        # Discovery is durable before the checkpoint advances; failures resolving
        # project labels cannot hide notifications or strand pending routes.
        mailbox.history_id, mailbox.checkpoint_at = next_cursor, since
        if recovering:
            mailbox.last_recovery_at = since
        db.commit()
    if ready:
        catalog = _project_catalog(db, profile)
        choices = _ai_candidates(catalog) if ai_enabled else ()
        for item, metadata in ready:
            if _process(db, profile, catalog, item, metadata):
                if not choices or len(choices) > inbox_classifier.MAX_LABELS:
                    _review(db, item, _NO_MATCH)
                else:
                    item.stage = "ai_pending"
                    db.commit()


def _pending_ai_item(db: Session, key: str, job: _AIJob) -> InboxNotificationRecord | None:
    mailbox = db.get(InboxMailboxRecord, key, populate_existing=True)
    if mailbox is not None and mailbox.enabled and mailbox.enabled_at == job.enabled_at:
        item = db.query(InboxNotificationRecord).filter_by(id=job.item_id, account_key=key, stage="ai_pending").first()
        if item is not None:
            if mailbox.ai_classification_enabled:
                return item
            _review(db, item, _NO_MATCH)
    return None


def _run_ai_job(db: Session, original: GmailInboxProfile, job: _AIJob) -> None:
    key = account_key(original)
    with _write_lock:
        profile = current_profile(fresh=True)
        if profile is None or profile.email != original.email or profile.generation != original.generation:
            return
        item = _pending_ai_item(db, key, job)
        if item is None:
            return
        message_id = item.message_id
        catalog = _project_catalog(db, profile)
        metadata = _metadata(profile, message_id)
        if metadata != job.metadata or _ai_candidates(catalog) != job.candidates or _destinations(catalog, metadata):
            _process(db, profile, catalog, item, metadata, allow_mutation=False)
            return
        selection = inbox_classifier.selected_local_model(db)
        db.rollback()
        if selection is None:
            _review(db, item, _NO_MATCH)
            return
        snippet, snippet_labels, snippet_history = gmail_service.inbox_message_snippet(profile, message_id)
        if snippet_labels != metadata.label_ids or snippet_history != metadata.history_id:
            _review(db, item, "Thư đã thay đổi trong Gmail; hãy chọn nhãn.")
            return
    # Neither the DB transaction, routing lock, nor Gmail HTTP lock spans inference.
    label_id = inbox_classifier.classify(selection, subject=metadata.subject,
                                         snippet=snippet, candidates=job.candidates)
    with _write_lock:
        profile = current_profile(fresh=True)
        if profile is None or profile.email != original.email or profile.generation != original.generation:
            return
        item = _pending_ai_item(db, key, job)
        if item is None:
            return
        if label_id not in {candidate.id for candidate in job.candidates} or inbox_classifier.selected_local_model(db) != selection:
            _review(db, item, _NO_MATCH)
            return
        catalog = _project_catalog(db, profile)
        latest = _metadata(profile, message_id)
        if latest != metadata or _ai_candidates(catalog) != job.candidates or _destinations(catalog, latest):
            _process(db, profile, catalog, item, latest, allow_mutation=False)
            return
        _process(db, profile, catalog, item, latest, ai_label=label_id)


def poll_inbox(db: Session) -> None:
    """Discover new notifications and process non-AI decisions."""
    if not _write_lock.acquire(blocking=False):
        return
    try:
        if not _any_enabled(db):
            return
        db.rollback()
        since = datetime.utcnow()
        profile = current_profile(fresh=True)
        if profile is not None:
            _poll_mailbox(db, profile, account_key(profile), since)
    except Exception as exc:
        logger.warning("Inbox poll postponed (%s)", type(exc).__name__)
    finally:
        db.rollback()
        _write_lock.release()


def poll_ai(db: Session) -> None:
    """Drain at most one bounded batch independently of mailbox discovery."""
    if not _ai_lock.acquire(blocking=False):
        return
    try:
        with _write_lock:
            if not _any_enabled(db):
                return
            db.rollback()
            profile = current_profile(fresh=True)
            if profile is None:
                return
            key = account_key(profile)
            mailbox = db.get(InboxMailboxRecord, key)
            if mailbox is None or not mailbox.enabled or mailbox.enabled_at is None:
                return
            enabled_at, ai_enabled = mailbox.enabled_at, mailbox.ai_classification_enabled
            queued = db.query(InboxNotificationRecord).filter_by(account_key=key, stage="ai_pending").order_by(
                InboxNotificationRecord.id,
            ).limit(_MAX_AI_PER_POLL).all()
            db.rollback()
            if not queued:
                return
            catalog = _project_catalog(db, profile) if ai_enabled else None
            choices = _ai_candidates(catalog) if catalog else ()
            jobs = []
            for item in queued:
                if item.received_at < enabled_at or not choices or len(choices) > inbox_classifier.MAX_LABELS:
                    _review(db, item, _NO_MATCH)
                    continue
                message_id = item.message_id
                db.rollback()
                metadata = _metadata(profile, message_id)
                if _process(db, profile, catalog, item, metadata):
                    jobs.append(_AIJob(item.id, metadata, choices, enabled_at))
            db.rollback()
        for job in jobs:
            _run_ai_job(db, profile, job)
            db.rollback()
    except Exception as exc:
        logger.warning("Inbox AI drain postponed (%s)", type(exc).__name__)
    finally:
        db.rollback()
        _ai_lock.release()


def _verified_profile() -> GmailInboxProfile:
    profile = current_profile(fresh=True)
    if profile is None:
        raise InboxConnectionError(_NOT_CONNECTED)
    return profile


def _get_notification(db: Session, profile: GmailInboxProfile, notification_id: int) -> InboxNotificationRecord:
    item = db.query(InboxNotificationRecord).filter_by(id=notification_id, account_key=account_key(profile)).first()
    if item is None:
        raise InboxNotFoundError("Không tìm thấy thông báo Inbox.")
    return item


def gmail_link_identity(db: Session, notification_id: int) -> tuple[str | None, str | None]:
    """Return the current mailbox and an optional exact search key for the notice."""
    profile = current_profile()
    if profile is None:
        return None, None
    try:
        message_id = _get_notification(db, profile, notification_id).message_id
    except InboxNotFoundError:
        return None, None
    finally:
        db.rollback()
    try:
        rfc_id = gmail_service.inbox_message_rfc_id(profile, message_id)
    except GmailInboxConnectionChanged:
        return None, None
    except Exception as exc:
        # A failed optional header lookup must not strand the user on an error page.
        logger.info("Gmail link metadata unavailable (%s)", type(exc).__name__)
        rfc_id = None
    current = current_profile()
    if current is None or (current.email, current.generation) != (profile.email, profile.generation):
        return None, None
    return profile.email, rfc_id


def list_user_labels(db: Session) -> list[_Label]:
    profile = _verified_profile()
    try:
        catalog = _project_catalog(db, profile)
        return sorted(catalog.user_labels.values(), key=lambda label: (_fold(label.name), label.id))
    except (HttpError, PermissionError, OSError) as exc:
        raise InboxConnectionError("Không đọc được danh sách nhãn Gmail; hãy thử lại.") from exc


def notification_preview(db: Session, notification_id: int) -> dict:
    profile = _verified_profile()
    message_id = _get_notification(db, profile, notification_id).message_id
    db.rollback()
    try:
        body, truncated, label_ids = gmail_service.inbox_preview(profile, message_id)
        labels = [{"id": label["id"], "name": label["name"]} for label in gmail_service.inbox_labels(profile)
                  if label.get("id") in label_ids and label.get("name")]
    except (HttpError, PermissionError, OSError) as exc:
        if _http_status(exc) == 404:
            raise InboxNotFoundError("Không tìm thấy thư Gmail.") from exc
        raise InboxConnectionError("Không đọc được bản xem trước của thư Gmail; hãy thử lại.") from exc
    # Re-verify the pin before returning content when the OAuth file changes in-flight.
    current = current_profile()
    if current is None or current.generation != profile.generation or current.email != profile.email:
        raise InboxConnectionError(_NOT_CONNECTED)
    return {"body": body, "truncated": truncated, "labels": sorted(labels, key=lambda label: (_fold(label["name"]), label["id"]))}


def route_notification(db: Session, notification_id: int, project_id: str | None = None, *,
                       label_id: str | None = None) -> tuple[InboxNotificationRecord, GmailInboxProfile]:
    with _write_lock:
        profile = _verified_profile()
        item = _get_notification(db, profile, notification_id)
        if item.status in {"routed", "labeled"}:
            if ((project_id is not None and item.project_id == project_id)
                    or (label_id is not None and item.target_label_id == label_id)):
                return item, profile
            raise InboxRouteError("Thông báo không ở trạng thái có thể chuyển thư.")
        if item.status not in {"needs_review", "uncertain", "pending"}:
            raise InboxRouteError("Thông báo không ở trạng thái có thể chuyển thư.")
        try:
            message_id = item.message_id
            catalog = _project_catalog(db, profile)
            if project_id is not None and project_id not in catalog.projects:
                raise InboxNotFoundError("Không tìm thấy dự án.")
            if label_id is not None and label_id not in catalog.user_labels:
                raise InboxNotFoundError("Không tìm thấy nhãn người dùng Gmail.")
            metadata = _metadata(profile, message_id)
            _process(db, profile, catalog, item, metadata, manual_project=project_id, manual_label=label_id)
        except (HttpError, PermissionError, OSError) as exc:
            raise InboxConnectionError("Không đọc được trạng thái hiện tại của thư Gmail; hãy thử lại.") from exc
        return item, profile
