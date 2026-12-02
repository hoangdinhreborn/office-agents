from datetime import datetime, timedelta
from unittest.mock import Mock
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.database import database
from app.database.database import SessionLocal
from app.database.models import InboxMailboxRecord, InboxNotificationRecord, ProjectRecord
from app.main import app
from app.schemas.project import InboxRuleInput
from app.services import email_ingest, email_poller, email_sync_jobs, inbox_routing


def project_config():
    suffix = uuid4().hex
    return {"mail_label_id": f"Label_{suffix}", "mail_label_name": f"Dự án {suffix}"}


def test_rule_settings_survive_old_client_edit_and_can_clear():
    config = project_config()
    with TestClient(app) as client:
        response = client.post("/api/projects", json={"title": "Inbox rules", "config": {
            **config, "inbox_rules": [{"sender_domain": " CÔNG-TY.VN ", "subject_contains": " BÁO CÁO "}],
        }})
        assert response.status_code == 201, response.text
        project = response.json()
        rules = project["config"]["inbox_rules"]
        assert rules == [{"sender_email": None, "sender_domain": "công-ty.vn".encode("idna").decode(), "subject_contains": "báo cáo"}]
        url = f"/api/projects/{project['id']}"
        legacy_edit = client.patch(url, json={"config": {**config, "default_reminder_minutes": 15}})
        assert legacy_edit.status_code == 200 and legacy_edit.json()["config"]["inbox_rules"] == rules
        clear = client.patch(url, json={"config": {**config, "inbox_rules": []}})
        assert clear.status_code == 200 and clear.json()["config"]["inbox_rules"] == []


@pytest.mark.parametrize("condition", [
    {}, {"subject_contains": "   "}, {"sender_domain": "*.example.net"},
    {"sender_email": "user@example.net", "sender_domain": "example.net"},
])
def test_invalid_inbox_rules_rejected(condition):
    with pytest.raises(ValueError):
        InboxRuleInput.model_validate(condition)


def create_project(db, requested=None):
    config = project_config()
    row = ProjectRecord(title="Inbox integration", **config, inbox_sync_requested_at=requested)
    db.add(row)
    db.commit()
    return row


def test_inbox_migration_preserves_existing_rows_and_can_repeat(monkeypatch):
    engine = create_engine("sqlite://")
    factory = sessionmaker(bind=engine)
    monkeypatch.setattr(database, "engine", engine)
    monkeypatch.setattr(database, "SessionLocal", factory)
    database.Base.metadata.create_all(engine)
    with factory() as db:
        row = create_project(db)
        project_id, label_id = row.id, row.mail_label_id
        db.add(InboxMailboxRecord(account_key="mailbox", enabled=True, history_id="42"))
        db.add(InboxNotificationRecord(account_key="mailbox", message_id="mail", received_at=datetime.utcnow()))
        db.commit()
    with engine.begin() as conn:
        conn.exec_driver_sql("ALTER TABLE projects DROP COLUMN inbox_rules_json")
        conn.exec_driver_sql("ALTER TABLE projects DROP COLUMN inbox_sync_requested_at")
        conn.exec_driver_sql("ALTER TABLE inbox_mailboxes DROP COLUMN ai_classification_enabled")
        conn.exec_driver_sql("ALTER TABLE inbox_notifications DROP COLUMN target_label_name")
    database.init_db()
    database.init_db()
    with factory() as db:
        row = db.get(ProjectRecord, project_id)
        assert row.mail_label_id == label_id
        assert (row.inbox_rules_json, row.inbox_sync_requested_at) == ("[]", None)
        mailbox = db.get(InboxMailboxRecord, "mailbox")
        assert (mailbox.enabled, mailbox.history_id, mailbox.ai_classification_enabled) == (True, "42", False)
        assert db.query(InboxNotificationRecord).filter_by(message_id="mail").one().target_label_name is None


def test_legacy_inbox_scan_is_disabled_but_label_import_continues(monkeypatch):
    gmail = Mock()
    gmail.is_authenticated.return_value = True
    gmail.fetch_email_page.return_value = ([], None)
    monkeypatch.setattr(email_ingest, "gmail_service", gmail)
    monkeypatch.setattr(inbox_routing, "inbox_routing_enabled", lambda db: True)
    with SessionLocal() as db:
        row = create_project(db)
        label_id = row.mail_label_id
        gmail.list_user_labels.return_value = [{"id": label_id, "name": row.mail_label_name}]
        email_ingest.sync_project_emails(db, row.id)
        assert [call.kwargs["label_id"] for call in gmail.fetch_email_page.call_args_list] == [label_id]
        gmail.add_label_to_message.assert_not_called()


def test_inbox_wakeup_reaches_sync_before_normal_interval(monkeypatch):
    monkeypatch.setattr(email_poller, "start_job", Mock(return_value={"status": "queued"}))
    poller = email_poller.EmailPoller()
    now = datetime.utcnow()
    with SessionLocal() as db:
        project_id = create_project(db, now).id
    poller._last_attempt[project_id] = now
    result = poller.poll_once()
    assert any(job["project_id"] == project_id for job in result["projects"])
    email_poller.start_job.assert_any_call(project_id)


def test_wakeup_during_sync_is_not_cleared_by_older_attempt(monkeypatch):
    started = datetime.utcnow()
    changed = started + timedelta(seconds=1)
    with SessionLocal() as db:
        project_id = create_project(db, started).id

        def sync_with_concurrent_arrival(*args, **kwargs):
            with SessionLocal() as other:
                other.get(ProjectRecord, project_id).inbox_sync_requested_at = changed
                other.commit()
            return {"errors": []}

        monkeypatch.setattr(email_sync_jobs, "sync_project_emails", sync_with_concurrent_arrival)
        email_sync_jobs._sync_project_job(db, project_id)
        assert db.get(ProjectRecord, project_id).inbox_sync_requested_at == changed
        monkeypatch.setattr(email_sync_jobs, "sync_project_emails", lambda *args, **kwargs: {"errors": [{"step": "save"}]})
        email_sync_jobs._sync_project_job(db, project_id)
        assert db.get(ProjectRecord, project_id).inbox_sync_requested_at == changed
        monkeypatch.setattr(email_sync_jobs, "sync_project_emails", lambda *args, **kwargs: {"errors": [{"step": "analysis"}]})
        email_sync_jobs._sync_project_job(db, project_id)
        assert db.get(ProjectRecord, project_id).inbox_sync_requested_at is None
