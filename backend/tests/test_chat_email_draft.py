import json

from unittest.mock import Mock

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app.api.chat import _format_message_item, project_chat, router as chat_router
from app.api.emails import list_reply_sends
from app.database.database import Base, get_db
from app.database.models import ChatMessageRecord, ChatSessionRecord, ProjectMemberRecord, ProjectRecord
from app.llm.ollama import LLMResponse
from app.schemas.chat import ChatEmailSend, ChatRequest
from app.schemas.email import EmailAttachment
from app.schemas.email_reply import ReplySendRequest
from app.services.email_reply import check_chat_email, prepare_message, reviewed_html, send_chat_email


@pytest.mark.parametrize("group_mention", [False, True])
def test_chat_email_draft_uses_project_members_and_persists_in_history(monkeypatch, group_mention):
    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)
    message = "Soạn email báo cho @all" if group_mention else "Soạn email báo cho các thành viên dự án."
    scope = "unspecified" if group_mention else "project_members"
    replies = iter([
        {"action": "tool", "calls": [{
            "name": "compose_email_draft", "request_quote": message, "recipient_scope": scope,
            "to": ["invented@example.com"], "subject": "Bàn giao", "body": "Chào cả nhóm.",
        }]},
        {"action": "tool", "calls": [{
            "name": "compose_email_draft", "request_quote": message, "recipient_scope": scope,
            "subject": "Bàn giao", "body": "Chào cả nhóm.",
        }]},
        {"action": "final", "blocks": [{"claims": [{
            "kind": "explanation", "text": "Đã chuẩn bị nháp email để rà soát.",
        }]}]},
    ])
    inputs = []

    def fake_model(*, message, **kwargs):
        inputs.append(json.loads(message))
        return LLMResponse(raw="", content=json.dumps(next(replies)))

    monkeypatch.setattr("app.services.chat_runtime.daily_overview", lambda *_: None)
    monkeypatch.setattr("app.services.chat_runtime.chat_with_llm_safe", fake_model)
    with Session(engine) as db:
        project = ProjectRecord(title="Dự án")
        other = ProjectRecord(title="Dự án khác")
        db.add_all([project, other])
        db.flush()
        db.add_all([
            ProjectMemberRecord(project_id=project.id, role="member", email="member@example.com"),
            ProjectMemberRecord(project_id=other.id, role="member", email="other@example.com"),
        ])
        db.commit()

        response = project_chat(ChatRequest(message=message, all_project_members=group_mention,
                                            inline_references=["@all"] if group_mention else []), project.id, db)

        assert inputs[0]["all_project_members"] is group_mention
        assert "member@example.com" not in json.dumps(inputs)
        assert inputs[1]["tool_results_untrusted"][0]["result"]["error"]["code"] == "unquoted_recipient"
        receipt = inputs[2]["tool_results_untrusted"][1]["result"]
        assert receipt == {"status": "email_draft_prepared", "recipient_count": 1, "sent": False}
        assert response.email_draft.model_dump(exclude={"id", "status", "error", "body_html", "files"}) == {
            "to": ["member@example.com"], "subject": "Bàn giao", "body": "Chào cả nhóm.",
            "all_project_members": group_mention,
        }
        record = db.query(ChatMessageRecord).filter_by(session_id=response.session_id, role="ai").one()
        assert _format_message_item(record, db).email_draft == response.email_draft
        user_message = db.query(ChatMessageRecord).filter_by(session_id=response.session_id, role="user").one()
        assert _format_message_item(user_message, db).inline_references == (["@all"] if group_mention else [])


@pytest.mark.parametrize("uncertain", [False, True])
def test_send_reviewed_chat_email_once_and_reconcile(monkeypatch, uncertain):
    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)
    result = {"message_id": "gmail-id", "thread_id": "gmail-thread"}
    sender = Mock(side_effect=TimeoutError if uncertain else None, return_value=result)
    check_sent = Mock(return_value=result)
    monkeypatch.setattr("app.services.email_reply.gmail_service.send_prepared_message", sender)
    monkeypatch.setattr("app.services.email_reply.gmail_service.find_sent_message", check_sent)
    monkeypatch.setattr("app.services.email_reply.gmail_service.is_authenticated", lambda: True)
    monkeypatch.setattr("app.services.email_reply.gmail_service.get_profile_email", lambda: "sender@example.com")
    with Session(engine) as db:
        project = ProjectRecord(title="Dự án")
        other = ProjectRecord(title="Dự án khác")
        db.add_all([project, other])
        db.flush()
        session = ChatSessionRecord(project_id=project.id, title="Chat")
        db.add(session)
        db.flush()
        saved = {"to": ["old@example.com"], "subject": "Nháp gốc", "body": "Bản nháp"}
        message = ChatMessageRecord(session_id=session.id, role="ai", content="Đã soạn nháp.",
                                    metadata_json=json.dumps({"email_draft": saved}))
        db.add(message)
        db.commit()
        reviewed = ChatEmailSend(
            to=["new@example.com"], subject="Đã sửa", body="Nội dung đã duyệt.\n\n- Mục 1",
            body_html='<p onclick="bad()"><strong>Nội dung đã duyệt.</strong></p><ul><li>Mục 1</li></ul>'
                      '<a href="javascript:bad()">Liên kết lỗi</a><script>bad()</script>',
        )

        with pytest.raises(HTTPException) as exc:
            send_chat_email(db, other.id, message.id, reviewed)
        assert exc.value.status_code == 404
        first = send_chat_email(db, project.id, message.id, reviewed)
        assert first.status == ("uncertain" if uncertain else "sent")
        assert first.to == reviewed.to and first.body == reviewed.body
        repeated = send_chat_email(db, project.id, message.id, reviewed)
        assert repeated.status == first.status
        assert check_chat_email(db, project.id, message.id).status == "sent"
        assert _format_message_item(message, db).email_draft.status == "sent"
        history = list_reply_sends(project_id=project.id, db=db)[0]
        assert history["id"] == message.id and history["status"] == "sent"
        assert history["cc"] == history["files"] == history["links"] == []
        sender.assert_called_once()
        mime = sender.call_args.args[0]
        assert mime["Message-ID"] == f"<chat-{message.id}@office-agents.local>"
        assert mime.get_content_type() == "multipart/alternative"
        assert mime.get_body(("plain",)).get_content().strip() == reviewed.body
        html = mime.get_body(("html",)).get_content()
        assert "<strong>Nội dung đã duyệt.</strong>" in html and "<ul><li>Mục 1</li></ul>" in html
        assert not any(marker in html for marker in ("onclick", "javascript:", "bad()", "<script>"))
        assert first.body_html == html.strip()
        assert history["body_html"] == first.body_html
        assert check_sent.call_count == int(uncertain)


def test_reviewed_reply_keeps_html_plain_text_and_attachments(monkeypatch):
    monkeypatch.setattr("app.services.email_reply.gmail_service.is_authenticated", lambda: True)
    monkeypatch.setattr("app.services.email_reply.gmail_service.get_profile_email", lambda: "sender@example.com")
    req = ReplySendRequest(
        request_id="d75b8ca2-1f53-4fb8-b5d5-8e4a5289518e", approved=True, resource_id="resource", solution_id="solution",
        to=["recipient@example.com"], subject="Bàn giao", body="Chào bạn,\n\nTài liệu: https://example.com/brief",
        body_html=reviewed_html('<p>Chào bạn,</p><p><a href="https://example.com/brief">Tài liệu</a></p>'),
    )
    attachment = EmailAttachment("brief.txt", "text/plain", b"brief")
    mime, _ = prepare_message(None, req, [attachment], "<reviewed@example.com>")

    assert mime.get_body(("plain",)).get_content().strip() == req.body
    assert 'href="https://example.com/brief"' in mime.get_body(("html",)).get_content()
    assert [item.get_filename() for item in mime.iter_attachments()] == ["brief.txt"]


def test_chat_send_endpoint_uploads_file_and_keeps_it_in_history(monkeypatch):
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    sender = Mock(return_value={"message_id": "gmail-id"})
    monkeypatch.setattr("app.services.email_reply.gmail_service.send_prepared_message", sender)
    monkeypatch.setattr("app.services.email_reply.gmail_service.is_authenticated", lambda: True)
    monkeypatch.setattr("app.services.email_reply.gmail_service.get_profile_email", lambda: "sender@example.com")
    with Session(engine) as db:
        project = ProjectRecord(title="Dự án")
        db.add(project)
        db.flush()
        chat = ChatSessionRecord(project_id=project.id, title="Chat")
        db.add(chat)
        db.flush()
        payload = {"to": ["member@example.com"], "subject": "Tệp", "body": "Xem tệp đính kèm."}
        message = ChatMessageRecord(session_id=chat.id, role="ai", content="Nháp email.",
                                    metadata_json=json.dumps({"email_draft": payload}))
        db.add(message)
        db.commit()
        project_id, message_id = project.id, message.id

    def test_db():
        with Session(engine) as db:
            yield db

    app = FastAPI()
    app.include_router(chat_router)
    app.dependency_overrides[get_db] = test_db
    with TestClient(app) as client:
        response = client.post(f"/api/chat/email-drafts/{message_id}/send", params={"project_id": project_id},
                               data={"payload": json.dumps(payload)}, files=[("files", ("brief.txt", "Nội dung".encode(), "text/plain"))])
        assert response.status_code == 200, response.text
        assert response.json()["files"] == [{"id": "upload-0", "name": "brief.txt", "size_bytes": len("Nội dung".encode())}]
    attachment = next(sender.call_args.args[0].iter_attachments())
    assert attachment.get_filename() == "brief.txt"
    assert attachment.get_payload(decode=True) == "Nội dung".encode()
