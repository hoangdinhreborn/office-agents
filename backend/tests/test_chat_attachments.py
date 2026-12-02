import json

from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.api.chat import project_chat
from app.database.database import Base
from app.database.models import ProjectRecord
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
