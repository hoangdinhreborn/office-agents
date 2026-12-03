"""Bounded daily project memory with automatic agent-powered updates on workflow actions."""
from datetime import datetime, time, timedelta, timezone
import json
import logging
import os
from pathlib import Path
import re
from tempfile import NamedTemporaryFile
import threading
from zoneinfo import ZoneInfo

from sqlalchemy.orm import Session

from app.config import resolve_path
from app.database.database import SessionLocal
from app.database.models import (
    CalendarDraftRecord,
    CalendarRecord,
    DocumentRecord,
    EmailProcessedRecord,
    ProjectRecord,
    SentMailRecord,
    SolutionRecord,
)
from app.llm.ollama import chat_with_llm
from app.services.calendar_workflow import calendar_operation
from app.services.llm_settings import resolve_model
from app.services.projects import owned_query, require_project
from app.services.report_citations import strip_report_citations
from app.services.secret_box import ProjectRedactor, clip_tokenized, with_secret_guidance

logger = logging.getLogger(__name__)

VN_TZ = ZoneInfo("Asia/Ho_Chi_Minh")
MEMORY_RESOURCE_ID = "__mail-overview-report__"
MAX_REPORT_WORDS = 600
MAX_HIGHLIGHTS = 10

_update_lock = threading.Lock()
_active_updates: set[str] = set()
_pending_triggers: dict[str, str] = {}


def is_daily_overview_updating(project_id: str) -> bool:
    with _update_lock:
        return project_id in _active_updates


def plain(text: str | None, words: int) -> str:
    value = strip_report_citations(text or "")
    value = re.sub(r"^#{1,6}[^\n]*", "", value, flags=re.MULTILINE)
    value = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", value)
    value = re.sub(r"[*`<>]", "", value)
    tokens = value.split()
    value = " ".join(tokens[:words])
    char_limit = words * 16 + 16
    return clip_tokenized(value, char_limit) + ("…" if len(tokens) > words or len(value) > char_limit else "")


def _today_bounds():
    today = datetime.now(VN_TZ).date()
    start = datetime.combine(today, time.min, VN_TZ).astimezone(timezone.utc).replace(tzinfo=None)
    return today, start, start + timedelta(days=1)


def _report_folder(project_id: str) -> Path:
    root = resolve_path("data/reports").resolve()
    folder = (root / project_id).resolve()
    if folder.parent != root or folder.name != project_id:
        raise ValueError("Mã dự án không hợp lệ để lưu báo cáo.")
    return folder


def _atomic_write(path: Path, content: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary: Path | None = None
    try:
        with NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as handle:
            temporary = Path(handle.name)
            handle.write(content)
        os.replace(temporary, path)
    finally:
        if temporary and temporary.exists():
            temporary.unlink()


def _cap_words(markdown: str) -> str:
    words = markdown.split()
    if len(words) > MAX_REPORT_WORDS:
        return " ".join(words[: MAX_REPORT_WORDS - 8]) + "\n\n(Báo cáo đã đạt giới hạn độ dài.)"
    return markdown


def _collect_today_snapshot(db: Session, project_id: str):
    project = require_project(db, project_id)
    today, start, end = _today_bounds()
    redact = ProjectRedactor(db, project_id)

    processed_emails_q = owned_query(db, EmailProcessedRecord, project_id).filter_by(status="processed")
    has_any_email = processed_emails_q.first() is not None
    today_emails = processed_emails_q.filter(
        EmailProcessedRecord.processed_at >= start,
        EmailProcessedRecord.processed_at < end,
    ).all()
    rank = {"Khẩn cấp": 0, "Cao": 1, "Trung bình": 2, "Thấp": 3}
    today_emails.sort(key=lambda row: (rank.get(row.urgency, 2), not row.has_issue_to_solve, row.processed_at, row.id))
    highlights = today_emails[:MAX_HIGHLIGHTS]

    today_docs = owned_query(db, DocumentRecord, project_id).filter(
        DocumentRecord.created_at >= start,
        DocumentRecord.created_at < end,
    ).order_by(DocumentRecord.created_at.desc()).all()

    today_sent = owned_query(db, SentMailRecord, project_id).filter(
        SentMailRecord.created_at >= start,
        SentMailRecord.created_at < end,
    ).order_by(SentMailRecord.created_at.desc()).all()

    today_solutions = owned_query(db, SolutionRecord, project_id).filter(
        SolutionRecord.created_at >= start,
        SolutionRecord.created_at < end,
    ).order_by(SolutionRecord.created_at.desc()).all()

    today_calendar = owned_query(db, CalendarRecord, project_id).filter(
        CalendarRecord.status != "deleted",
        CalendarRecord.created_at >= start,
        CalendarRecord.created_at < end,
    ).order_by(CalendarRecord.start_time.asc()).all()

    today_drafts = owned_query(db, CalendarDraftRecord, project_id).filter(
        CalendarDraftRecord.approved_event_id.is_(None),
        CalendarDraftRecord.created_at >= start,
        CalendarDraftRecord.created_at < end,
    ).all()

    resources_with_solutions = [
        item
        for item in [*today_emails, *today_docs]
        if item.solution_options_json and item.solution_options_json != "[]"
    ]

    return {
        "project": project,
        "today": today,
        "redact": redact,
        "has_any_email": has_any_email,
        "emails": today_emails,
        "highlights": highlights,
        "docs": today_docs,
        "sent_mails": today_sent,
        "solutions": today_solutions,
        "resources_with_solutions": resources_with_solutions,
        "calendar_events": today_calendar,
        "calendar_drafts": today_drafts,
    }


def _build_deterministic_markdown(snap: dict) -> str:
    today = snap["today"]
    redact = snap["redact"]
    project = snap["project"]
    rows = snap["emails"]
    highlights = snap["highlights"]
    docs = snap["docs"]
    sent_mails = snap["sent_mails"]
    resources_with_solutions = snap["resources_with_solutions"]
    calendar_events = snap["calendar_events"]

    urgent = sum(row.urgency in ("Khẩn cấp", "Cao") for row in rows)
    issues = sum(bool(row.has_issue_to_solve) for row in rows)
    calendar_hints = sum(bool(row.has_calendar_event) for row in rows)

    lines = [
        f"# Báo cáo tổng quan trong ngày — {today:%d/%m/%Y}",
        f"Dự án: {plain(redact(project.title), 12)}. Cập nhật hoạt động trong ngày theo giờ Việt Nam.",
        (
            f"Tổng {len(rows)} email ({urgent} ưu tiên cao/khẩn cấp, {issues} có vấn đề cần xử lý, "
            f"{calendar_hints} có mốc lịch); {len(docs)} tài liệu PDF; "
            f"{len(resources_with_solutions)} nguồn đã đề xuất giải pháp; "
            f"{len(sent_mails)} email đã soạn/gửi; {len(calendar_events)} lịch đã duyệt."
        ),
    ]
    if highlights:
        lines.append("## Trọng tâm email cần xem")
        for row in highlights:
            fact = plain(redact(row.issue_description or row.summary or row.full_analysis or ""), 25)
            hint = plain(redact(row.calendar_hint or ""), 8)
            lines.append(
                f"- **{plain(redact(row.subject or ''), 8)}** ({plain(row.urgency, 2)}): {fact}"
                + (f" Mốc trích xuất: {hint}" if hint else "")
            )
        if len(rows) > len(highlights):
            lines.append(f"Còn {len(rows) - len(highlights)} email ngoài phần trọng tâm; mở tài nguyên để đọc chi tiết.")
    elif not docs and not sent_mails and not resources_with_solutions:
        lines.append("Chưa có email phân tích thành công trong ngày.")

    if docs:
        lines.append("## Tài liệu PDF đã tải lên trong ngày")
        for doc in docs[:5]:
            summary = plain(redact(doc.executive_summary or ""), 22)
            lines.append(f"- **{plain(redact(doc.filename or ''), 10)}**: {summary}")

    if resources_with_solutions or sent_mails:
        lines.append("## Hoạt động giải pháp & phản hồi email")
        for item in resources_with_solutions[:5]:
            title = getattr(item, "subject", None) or getattr(item, "filename", None) or "Tài nguyên"
            status_note = "đã gửi phản hồi" if item.replied_at else "đã sinh phương án đề xuất"
            lines.append(f"- **{plain(redact(title), 10)}**: {status_note}.")
        for sent in sent_mails[:5]:
            try:
                payload = json.loads(sent.payload_json or "{}")
            except json.JSONDecodeError:
                payload = {}
            subj = plain(redact(str(payload.get("subject") or "Email")), 10)
            status_vi = "đã gửi" if sent.status == "sent" else "đang chờ/lỗi"
            lines.append(f"- Email **{subj}**: {status_vi}.")

    return _cap_words("\n\n".join(lines))


@calendar_operation
def daily_overview(db: Session, project_id: str) -> dict | None:
    snap = _collect_today_snapshot(db, project_id)
    has_activity = (
        snap["has_any_email"]
        or bool(snap["docs"])
        or bool(snap["sent_mails"])
        or bool(snap["solutions"])
        or bool(snap["resources_with_solutions"])
    )
    if not has_activity:
        return None

    today = snap["today"]
    redact = snap["redact"]
    folder = _report_folder(project_id)
    md_path = folder / f"{today.isoformat()}.md"
    meta_path = folder / f"{today.isoformat()}.meta.json"

    # Prefer fresh agent-generated report for today if available.
    if md_path.exists() and meta_path.exists():
        try:
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
            if meta.get("date") == today.isoformat() and meta.get("agent_generated"):
                cached_md = redact(md_path.read_text(encoding="utf-8").strip())
                if cached_md:
                    return {
                        "date": today.isoformat(),
                        "markdown": cached_md,
                        "email_count": len(snap["emails"]),
                        "highlight_ids": [row.id for row in snap["highlights"]],
                        "max_words": MAX_REPORT_WORDS,
                        "is_updating": is_daily_overview_updating(project_id),
                    }
        except (OSError, json.JSONDecodeError):
            pass

    markdown = _build_deterministic_markdown(snap)
    if not md_path.exists() or md_path.read_text(encoding="utf-8") != markdown:
        _atomic_write(md_path, markdown)
    return {
        "date": today.isoformat(),
        "markdown": markdown,
        "email_count": len(snap["emails"]),
        "highlight_ids": [row.id for row in snap["highlights"]],
        "max_words": MAX_REPORT_WORDS,
        "is_updating": is_daily_overview_updating(project_id),
    }


def refresh_daily_overview_with_agent(project_id: str, trigger_event: str) -> dict | None:
    """Invoke the configured LLM agent to synthesize and persist today's daily report."""
    db = SessionLocal()
    try:
        project = db.get(ProjectRecord, project_id)
        if project is None or project.deleted_at is not None:
            return None
        snap = _collect_today_snapshot(db, project_id)
        today = snap["today"]
        redact = snap["redact"]
        baseline_md = _build_deterministic_markdown(snap)

        folder = _report_folder(project_id)
        md_path = folder / f"{today.isoformat()}.md"
        meta_path = folder / f"{today.isoformat()}.meta.json"
        previous_md = redact(md_path.read_text(encoding="utf-8")) if md_path.exists() else ""

        facts = {
            "date": today.strftime("%d/%m/%Y"),
            "project_title": plain(redact(project.title), 16),
            "trigger_event": redact(trigger_event),
            "emails_today": [
                {
                    "subject": plain(redact(r.subject or ""), 14),
                    "urgency": r.urgency,
                    "has_issue": bool(r.has_issue_to_solve),
                    "has_calendar": bool(r.has_calendar_event),
                    "summary": plain(redact(r.issue_description or r.summary or ""), 30),
                    "calendar_hint": plain(redact(r.calendar_hint or ""), 12),
                    "replied": bool(r.replied_at),
                }
                for r in snap["highlights"]
            ],
            "pdfs_today": [
                {
                    "filename": plain(redact(d.filename or ""), 14),
                    "summary": plain(redact(d.executive_summary or ""), 30),
                }
                for d in snap["docs"][:6]
            ],
            "solutions_today": [
                {
                    "source": plain(redact(getattr(item, "subject", None) or getattr(item, "filename", None) or ""), 14),
                    "replied": bool(item.replied_at),
                    "count": len(json.loads(item.solution_options_json or "[]")),
                }
                for item in snap["resources_with_solutions"][:6]
            ],
            "standalone_solutions": [
                {"problem": plain(redact(s.problem), 24)}
                for s in snap["solutions"][:4]
            ],
            "sent_mails_today": [
                {
                    "subject": plain(redact(str(json.loads(s.payload_json or "{}").get("subject") or "")), 14),
                    "status": s.status,
                }
                for s in snap["sent_mails"][:6]
            ],
            "calendar_events_today": [
                {"title": plain(redact(ev.title), 14), "status": ev.status}
                for ev in snap["calendar_events"][:6]
            ],
            "pending_calendar_drafts_count": len(snap["calendar_drafts"]),
        }

        system_prompt = with_secret_guidance(
            "Bạn là trợ lý tổng hợp báo cáo điều hành hằng ngày cho dự án. "
            "Viết lại báo cáo tổng quan trong ngày bằng tiếng Việt dưới dạng Markdown súc tích, rõ ràng, tối đa 450 từ.\n"
            "Quy tắc bắt buộc:\n"
            "- Bắt đầu bằng `# Báo cáo tổng quan trong ngày — <DD/MM/YYYY>`.\n"
            "- Chia mục ngắn gọn: Tổng quan nhanh, Trọng tâm & vấn đề cần xử lý, Giải pháp & phản hồi email, Lịch & mốc thời gian.\n"
            "- Chỉ sử dụng đúng sự kiện có trong dữ liệu JSON; tuyệt đối không bịa đặt đã gửi email hoặc đã duyệt lịch nếu trạng thái chưa xác nhận.\n"
            "- Giữ nguyên các token `[[SEC:...]]` nếu có, không đoán giá trị thật.\n"
            "- Trả về trực tiếp nội dung Markdown, không bọc trong khối ```markdown."
        )
        user_message = (
            f"Sự kiện vừa kích hoạt cập nhật: {redact(trigger_event)}\n\n"
            f"Dữ liệu thực tế trong ngày (JSON):\n{json.dumps(facts, ensure_ascii=False)}\n\n"
            + (f"Báo cáo trước đó trong ngày (tham khảo để cập nhật liền mạch):\n{previous_md[:2500]}\n" if previous_md else "")
        )

        markdown = baseline_md
        agent_generated = False
        try:
            model_id = resolve_model(db, None)
            result = chat_with_llm(
                message=user_message,
                system_prompt=system_prompt,
                model=model_id,
                temperature=0.2,
                timeout_secs=45,
            )
            candidate = redact((result.content or "").strip())
            if candidate.startswith("```"):
                candidate = re.sub(r"^```[a-zA-Z]*\n?", "", candidate).rstrip("`").strip()
            if len(candidate) >= 40:
                markdown = _cap_words(candidate)
                agent_generated = True
        except Exception as exc:
            logger.warning("Daily overview agent update failed for project %s: %s", project_id, exc)

        # Re-check project wasn't deleted while LLM ran.
        db.expire_all()
        project_after = db.get(ProjectRecord, project_id)
        if project_after is None or project_after.deleted_at is not None:
            return None

        _atomic_write(md_path, markdown)
        _atomic_write(
            meta_path,
            json.dumps(
                {
                    "date": today.isoformat(),
                    "agent_generated": agent_generated,
                    "trigger_event": redact(trigger_event),
                    "updated_at": datetime.now(timezone.utc).isoformat(),
                },
                ensure_ascii=False,
            ),
        )
        return {
            "date": today.isoformat(),
            "markdown": markdown,
            "email_count": len(snap["emails"]),
            "highlight_ids": [row.id for row in snap["highlights"]],
            "max_words": MAX_REPORT_WORDS,
        }
    except Exception as exc:
        logger.warning("Daily overview refresh error for project %s: %s", project_id, exc)
        return None
    finally:
        db.close()


def trigger_daily_overview_update(project_id: str | None, trigger_event: str) -> None:
    """Schedule a deduplicated background agent refresh of today's daily report."""
    if not project_id or project_id == "legacy" or os.environ.get("PYTEST_CURRENT_TEST"):
        return

    with _update_lock:
        if project_id in _active_updates:
            _pending_triggers[project_id] = trigger_event
            return
        _active_updates.add(project_id)

    def _worker(initial_trigger: str) -> None:
        current_trigger = initial_trigger
        try:
            while True:
                refresh_daily_overview_with_agent(project_id, current_trigger)
                with _update_lock:
                    next_trigger = _pending_triggers.pop(project_id, None)
                    if not next_trigger:
                        _active_updates.discard(project_id)
                        return
                    current_trigger = next_trigger
        except Exception:
            with _update_lock:
                _pending_triggers.pop(project_id, None)
                _active_updates.discard(project_id)

    threading.Thread(
        target=_worker,
        args=(trigger_event,),
        name=f"daily-overview-{project_id[:8]}",
        daemon=True,
    ).start()
