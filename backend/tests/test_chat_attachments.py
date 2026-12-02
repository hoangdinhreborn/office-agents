import json

from fastapi import HTTPException
import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.api.chat import project_chat
from app.database.database import Base
from app.database.models import DocumentRecord, EmailProcessedRecord, ProjectRecord
from app.llm.ollama import LLMResponse
from app.schemas.chat import ChatRequest


def test_chat_uses_inline_recipients_and_requested_tool(monkeypatch):
    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)
    inputs = []
    replies = iter([
        {"action": "tool", "calls": [{
            "name": "compose_email_draft", "request_quote": "Soạn thư",
            "subject": "Lịch bàn giao", "body": "Buổi bàn giao bắt đầu lúc 20 giờ.",
        }]},
        {"action": "final", "blocks": [{"claims": [{
            "kind": "explanation", "text": "Đã soạn nháp.",
        }]}]},
    ])

    def fake_model(*, message, **kwargs):
        inputs.append(json.loads(message))
        return LLMResponse(raw="", content=json.dumps(next(replies)))

    monkeypatch.setattr("app.services.chat_runtime.daily_overview", lambda *_: None)
    monkeypatch.setattr("app.services.chat_runtime.chat_with_llm_safe", fake_model)
    with Session(engine) as db:
        project = ProjectRecord(title="Dự án")
        db.add(project)
        db.flush()
        db.commit()
        request = ChatRequest(
            message="Soạn thư cho alice@example.com và bob@example.com",
            recipient_emails=["alice@example.com", "bob@example.com", "unquoted@example.com"],
            tools=["compose_email_draft"],
        )
        result = project_chat(request, project.id, db)

    assert inputs[0]["requested_tools"] == ["compose_email_draft"]
    assert inputs[0]["recipient_emails"] == ["alice@example.com", "bob@example.com"]
    assert inputs[0]["selected_sources"] == []
    assert result.email_draft.to == ["alice@example.com", "bob@example.com"]


def test_chat_marks_mentioned_mail_and_pdf_without_duplicating_email_attachments(monkeypatch):
    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)
    inputs = []

    def fake_model(*, message, **kwargs):
        inputs.append(json.loads(message))
        return LLMResponse(raw="", content=json.dumps({"action": "final", "blocks": [{"claims": [{
            "kind": "explanation", "text": "Tài nguyên đã được chọn.",
        }]}]}))

    monkeypatch.setattr("app.services.chat_runtime.daily_overview", lambda *_: None)
    monkeypatch.setattr("app.services.chat_runtime.chat_with_llm_safe", fake_model)
    with Session(engine) as db:
        project = ProjectRecord(title="Dự án")
        other = ProjectRecord(title="Dự án khác")
        db.add_all([project, other])
        db.flush()
        metadata = json.dumps([{"filename": "brief.pdf", "pages": [{"page_number": 1, "text": "Nội dung PDF"}]}])
        db.add_all([
            DocumentRecord(id="doc", project_id=project.id, filename="guide.pdf"),
            EmailProcessedRecord(id="mail", project_id=project.id, source="gmail", subject="Bàn giao", pdf_metadata_json=metadata),
            EmailProcessedRecord(id="other", project_id=other.id, source="gmail", subject="Riêng tư", pdf_metadata_json=metadata),
        ])
        db.commit()

        request = ChatRequest(message="Xem @brief.pdf và @guide.pdf", resource_ids=["mail:pdf:0", "doc", "mail"],
                              mentioned_resource_ids=["mail:pdf:0", "doc"])
        project_chat(request, project.id, db)
        assert [(row["name"], row["mentioned"]) for row in inputs[-1]["selected_sources"]] == [
            ("brief.pdf", True), ("guide.pdf", True), ("Bàn giao", False),
        ]
        project_chat(ChatRequest(message="Xem @Bàn giao", resource_ids=["mail"], mentioned_resource_ids=["mail"]), project.id, db)
        assert [row["mentioned"] for row in inputs[-1]["selected_sources"]] == [True, True]
        project_chat(ChatRequest(message="Chỉ xem @brief.pdf", resource_ids=["mail:pdf:0"], mentioned_resource_ids=["mail:pdf:0"]), project.id, db)
        assert [row["name"] for row in inputs[-1]["selected_sources"]] == ["brief.pdf"]

        with pytest.raises(HTTPException) as exc:
            project_chat(ChatRequest(message="Xem @brief.pdf", resource_ids=["other:pdf:0"]), project.id, db)
        assert exc.value.status_code == 404
