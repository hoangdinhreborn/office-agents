import json
from datetime import datetime, timedelta

from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.api.chat import project_chat
from app.database.database import Base
from app.database.models import CalendarDraftRecord, ChatMessageRecord, ChatSessionRecord, ProjectRecord
from app.llm.ollama import LLMResponse
from app.schemas.chat import ChatRequest


def test_time_followup_updates_existing_draft_with_eight_recent_messages(monkeypatch):
    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)
    request = "cỡ 8h đi"
    model_inputs = []

    with Session(engine) as db:
        project = ProjectRecord(title="Dự án")
        db.add(project)
        db.flush()
        session = ChatSessionRecord(project_id=project.id, title="Lịch họp")
        db.add(session)
        db.flush()
        draft = CalendarDraftRecord(
            project_id=project.id, session_id=session.id,
            draft_json=json.dumps({"title": "Bàn giao", "date": "2026-12-06"}),
        )
        db.add(draft)
        for index in range(12):
            db.add(ChatMessageRecord(
                session_id=session.id, role="user" if index % 2 == 0 else "ai",
                content=str(index), created_at=datetime(2026, 12, 2) + timedelta(seconds=index),
            ))
        db.commit()
        replies = iter([
            {"action": "tool", "calls": [{"name": "propose_calendar_drafts", "request_quote": request}]},
            {"action": "tool", "calls": [{"name": "update_calendar_draft_time", "draft_id": draft.id,
                                          "request_quote": request, "start_time": "20:00"}]},
            {"action": "final", "blocks": [{"claims": [{
                "kind": "explanation", "text": "Giờ bắt đầu 20:00. Cần bổ sung giờ kết thúc.",
            }]}]},
        ])

        def fake_model(*, message, **kwargs):
            model_inputs.append(json.loads(message))
            return LLMResponse(raw="", content=json.dumps(next(replies)))

        monkeypatch.setattr("app.services.chat_runtime.daily_overview", lambda *_: None)
        monkeypatch.setattr("app.services.chat_runtime.chat_with_llm_safe", fake_model)
        response = project_chat(ChatRequest(message=request, session_id=session.id), project.id, db)

        assert [entry["content"] for entry in model_inputs[0]["history_untrusted"]] == [str(index) for index in range(4, 12)]
        assert model_inputs[1]["tool_results_untrusted"][0]["result"]["error"]["code"] == "time_followup"
        assert model_inputs[2]["tool_results_untrusted"][-1]["result"]["draft_previews"][0]["start_time"] == "20:00"
        assert db.query(CalendarDraftRecord).count() == 1
        updated = json.loads(draft.draft_json)
        assert (updated["title"], updated["date"], updated["start_time"], updated["end_time"]) == (
            "Bàn giao", "2026-12-06", "20:00", "",
        )
        assert response.calendar_data["drafts"][0]["id"] == draft.id
        assert draft.revision == 2
