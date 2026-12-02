from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from datetime import datetime, timedelta
import json
from threading import Event
from unittest.mock import MagicMock
from urllib.parse import parse_qs, unquote, urlsplit

from fastapi import FastAPI
from fastapi.testclient import TestClient
from googleapiclient.errors import HttpError
from httplib2 import Response
import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.api.inbox import router
from app.database.database import Base, get_db
from app.database.models import InboxMailboxRecord, InboxNotificationRecord, ProjectMemberRecord, ProjectRecord
from app.integrations import gmail
from app.services import inbox_routing as inbox


def http_error(status):
    return HttpError(Response({"status": str(status)}), b"failure")


def history_page(*ids, cursor="110", next_page=None):
    return {"history": [{"messagesAdded": [{"message": {"id": value}} for value in ids]}],
            "historyId": cursor, "nextPageToken": next_page}


@pytest.fixture
def store(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'inbox.db'}")
    Base.metadata.create_all(engine)
    yield sessionmaker(bind=engine)
    engine.dispose()


@pytest.fixture
def mailbox(monkeypatch):
    mock = MagicMock()
    profile = gmail.GmailInboxProfile("owner@example.com", "100", "token-a")
    mock.get_inbox_profile.return_value = profile
    mock.inbox_history_page.return_value = history_page(cursor="100")
    mock.inbox_messages_page.return_value = {"messages": []}
    messages = {}
    labels = [{"id": "Label_A", "name": "Alpha", "type": "user"},
              {"id": "Label_B", "name": "Beta", "type": "user"}]
    mock.inbox_project_labels.return_value = labels
    mock.inbox_project_label.side_effect = lambda _profile, id: next(label for label in labels if label["id"] == id)
    mock.inbox_message_metadata.side_effect = lambda _, message_id: messages[message_id]

    def modify(_, message_id, label):
        metadata = messages[message_id]
        new_labels = metadata.label_ids - {"INBOX"} | {label}
        messages[message_id] = replace(metadata, label_ids=new_labels)
        return new_labels

    mock.route_inbox_message.side_effect = modify
    monkeypatch.setattr(inbox, "gmail_service", mock)
    return mock, profile, messages, labels, modify


def project(db, name, rules=(), members=()):
    row = ProjectRecord(id=name.lower(), title=name, mail_label_id=f"Label_{name[0]}", mail_label_name=name,
                        inbox_rules_json=json.dumps(rules))
    db.add(row)
    db.flush()
    db.add_all(ProjectMemberRecord(project_id=row.id, email=email, role="member") for email in members)
    db.commit()
    return row.id


def metadata(subject="Report", sender="one@example.com", labels=("INBOX", "UNREAD", "STARRED"), age=timedelta()):
    return gmail.GmailInboxMetadata(sender, subject, datetime.utcnow() - age, frozenset(labels))


def notifications(db):
    return {item.message_id: item for item in db.query(InboxNotificationRecord).all()}


def new_history(mock, profile, *ids, cursor="110"):
    mock.get_inbox_profile.return_value = replace(profile, history_id=cursor)
    mock.inbox_history_page.return_value = history_page(*ids, cursor=cursor)


def test_disabled_unverified_and_first_enable_have_no_mailbox_scan(store, mailbox):
    mock, profile, messages, *_ = mailbox
    with store() as db:
        assert not inbox.inbox_routing_enabled(db)
        assert inbox.poll_inbox(db) is None
        mock.get_inbox_profile.assert_not_called()
        assert inbox.set_inbox_settings(db, True)["enabled"]
        mock.inbox_history_page.assert_not_called()
        mock.inbox_messages_page.assert_not_called()
        assert db.get(InboxMailboxRecord, inbox.account_key(profile)).history_id == "100"
        mock.get_inbox_profile.side_effect = PermissionError()
        assert not inbox.inbox_routing_enabled(db)
        assert inbox.poll_inbox(db) is None
        mock.inbox_history_page.assert_not_called()
        mock.route_inbox_message.assert_not_called()


def test_history_rules_precedence_fallback_and_current_label_protection(store, mailbox):
    mock, profile, messages, *_ = mailbox
    with store() as db:
        alpha = project(db, "Alpha", [{"sender_domain": "example.com", "subject_contains": "BÁO CÁO"},
                                     {"sender_email": "TWO@example.net"}], ["shared@example.org"])
        beta = project(db, "Beta", [{"subject_contains": "collision"}], ["one@example.com", "shared@example.org"])
        inbox.set_inbox_settings(db, True)
        messages.update({
            "explicit": metadata("ＢÁO CÁO Alpha"),
            "fallback": metadata("Other"),
            "other_rule": metadata(sender="two@example.net"),
            "conflict": metadata("Báo cáo collision"),
            "shared": metadata(sender="shared@example.org"),
            "manual": metadata("Báo Cáo", labels=("INBOX", "Label_B", "UNREAD")),
            "sent": metadata("Báo Cáo", labels=("INBOX", "SENT")),
            "self": metadata("Báo Cáo", sender=profile.email),
            "draft": metadata("Báo Cáo", labels=("INBOX", "DRAFT")),
            "spam": metadata("Báo Cáo", labels=("INBOX", "SPAM")),
            "trash": metadata("Báo Cáo", labels=("INBOX", "TRASH")),
            "archived": metadata("Báo Cáo", labels=("UNREAD",)),
            "old": metadata("Báo Cáo", age=timedelta(days=3)),
            "subdomain": metadata("Báo Cáo", sender="a@sub.example.com"),
        })
        mock.get_inbox_profile.return_value = replace(profile, history_id="110")
        page_1 = history_page("explicit", "fallback", "other_rule", "conflict", "shared", next_page="more")
        page_2 = history_page("explicit", "manual", "sent", "self", "draft", "spam", "trash", "archived", "old", "subdomain")
        page_2["history"].append({"labelsAdded": [{"message": {"id": "fallback"}, "labelIds": ["INBOX"]}]})
        mock.inbox_history_page.side_effect = [page_1, page_2, page_2]
        inbox.poll_inbox(db)
        rows = notifications(db)
        assert {k: (v.status, v.project_id) for k, v in rows.items()} == {
            "explicit": ("routed", alpha), "fallback": ("routed", beta), "other_rule": ("routed", alpha),
            "conflict": ("needs_review", None), "shared": ("needs_review", None), "manual": ("labeled", beta),
            "subdomain": ("needs_review", None),
        }
        assert messages["explicit"].label_ids == {"Label_A", "UNREAD", "STARRED"}
        assert messages["manual"].label_ids == {"INBOX", "Label_B", "UNREAD"}
        assert all(db.get(ProjectRecord, id).inbox_sync_requested_at for id in (alpha, beta))
        assert db.get(InboxMailboxRecord, inbox.account_key(profile)).history_id == "110"
        inbox.poll_inbox(db)
        assert mock.route_inbox_message.call_count == 3
        assert len(notifications(db)) == 7


def test_ambiguous_write_reconciles_after_restart_without_replay(store, mailbox):
    mock, profile, messages, _, modify = mailbox
    with store() as db:
        destination = project(db, "Alpha", [{"subject_contains": "report"}])
        inbox.set_inbox_settings(db, True)
    messages["applied"] = metadata()
    new_history(mock, profile, "applied")

    def apply_then_lose_response(profile, message_id, label_id):
        with store() as check:
            item = notifications(check)["applied"]
            assert (item.status, item.stage, item.target_label_id) == ("uncertain", "applying", "Label_A")
            assert check.get(ProjectRecord, destination).inbox_sync_requested_at is None
        modify(profile, message_id, label_id)
        raise TimeoutError()

    mock.route_inbox_message.side_effect = apply_then_lose_response
    with store() as db:
        inbox.poll_inbox(db)
        assert notifications(db)["applied"].status == "uncertain"
    with store() as restarted:
        inbox.poll_inbox(restarted)
        assert notifications(restarted)["applied"].status == "routed"
        assert restarted.get(ProjectRecord, destination).inbox_sync_requested_at is not None
    mock.route_inbox_message.assert_called_once()


def test_unapplied_and_rejected_routes_remain_inbox_for_explicit_retry(store, mailbox):
    mock, profile, messages, _, modify = mailbox
    with store() as db:
        alpha = project(db, "Alpha", [{"subject_contains": "report"}])
        project(db, "Beta")
        inbox.set_inbox_settings(db, True)
        for message_id in ("unknown", "rejected"):
            messages[message_id] = metadata()
        new_history(mock, profile, "unknown", "rejected")
        mock.route_inbox_message.side_effect = [TimeoutError(), http_error(403)]
        inbox.poll_inbox(db)
        inbox.poll_inbox(db)
        inbox.poll_inbox(db)
        rows = notifications(db)
        assert rows["unknown"].status == "uncertain" and rows["unknown"].stage == "review"
        assert rows["rejected"].status == "needs_review"
        assert mock.route_inbox_message.call_count == 2
        assert all("INBOX" in messages[id].label_ids for id in rows)
        # User labeled one message since the uncertainty; the proposed route must not undo it.
        messages["unknown"] = replace(messages["unknown"], label_ids=frozenset({"Label_B", "INBOX"}))
        assert inbox.route_notification(db, rows["unknown"].id, alpha)[0].project_id == "beta"
        assert mock.route_inbox_message.call_count == 2
        mock.route_inbox_message.side_effect = modify
        assert inbox.route_notification(db, rows["rejected"].id, alpha)[0].status == "routed"
        assert mock.route_inbox_message.call_count == 3


def test_expired_history_recovers_newer_inbox_with_overlap_and_dedupe(store, mailbox):
    mock, profile, messages, *_ = mailbox
    with store() as db:
        inbox.set_inbox_settings(db, True)
        mailbox_row = db.get(InboxMailboxRecord, inbox.account_key(profile))
        mailbox_row.enabled_at = datetime.utcnow() - timedelta(days=30)
        mailbox_row.checkpoint_at = datetime.utcnow() - timedelta(days=5)
        db.commit()
        messages.update({"too_old": metadata(age=timedelta(days=8)), "overlap": metadata(age=timedelta(days=6)),
                         "new": metadata()})
        mock.get_inbox_profile.return_value = replace(profile, history_id="200")
        mock.inbox_history_page.side_effect = http_error(404)
        mock.inbox_messages_page.side_effect = [
            {"messages": [{"id": "too_old"}, {"id": "overlap"}], "nextPageToken": "more"},
            {"messages": [{"id": "new"}, {"id": "overlap"}]},
        ]
        inbox.poll_inbox(db)
        assert set(notifications(db)) == {"new", "overlap"}
        assert mailbox_row.history_id == "200"
        assert "48 giờ" in inbox.get_inbox_settings(db)["warning"]
        mock.inbox_history_page.side_effect = None
        new_history(mock, profile, "new", "overlap", cursor="201")
        inbox.poll_inbox(db)
        assert len(notifications(db)) == 2


def test_catalog_failure_leaves_pending_and_changed_label_or_message_never_modified(store, mailbox):
    mock, profile, messages, labels, *_ = mailbox
    with store() as db:
        project(db, "Alpha", [{"subject_contains": "report"}])
        project(db, "Beta")
        inbox.set_inbox_settings(db, True)
        messages["pending"] = metadata()
        new_history(mock, profile, "pending")
        mock.inbox_project_labels.side_effect = http_error(503)
        inbox.poll_inbox(db)
        assert notifications(db)["pending"].status == "pending"
        assert db.get(InboxMailboxRecord, inbox.account_key(profile)).history_id == "110"
        mock.inbox_project_labels.side_effect = None
        mock.inbox_project_label.return_value = {**labels[0], "name": "Renamed"}
        mock.inbox_project_label.side_effect = None
        inbox.poll_inbox(db)
        assert notifications(db)["pending"].status == "needs_review"
        mock.route_inbox_message.assert_not_called()
        mock.inbox_project_label.return_value = labels[0]
        messages["changed"] = metadata()
        new_history(mock, profile, "changed", cursor="120")
        mock.inbox_message_metadata.side_effect = [messages["changed"], replace(messages["changed"], label_ids=frozenset({"INBOX", "Label_B"}))]
        inbox.poll_inbox(db)
        assert notifications(db)["changed"].status == "labeled"
        assert notifications(db)["changed"].project_id == "beta"
        mock.route_inbox_message.assert_not_called()


def test_repeated_history_token_does_not_advance_checkpoint(store, mailbox):
    mock, profile, *_ = mailbox
    with store() as db:
        inbox.set_inbox_settings(db, True)
        mock.get_inbox_profile.return_value = replace(profile, history_id="110")
        mock.inbox_history_page.return_value = history_page(next_page="same")
        inbox.poll_inbox(db)
        assert mock.inbox_history_page.call_count == 2
        assert db.get(InboxMailboxRecord, inbox.account_key(profile)).history_id == "100"


def test_api_paginates_and_scopes_read_and_route_to_rotated_gmail(store, mailbox):
    mock, profile, messages, *_ = mailbox
    app = FastAPI()
    app.include_router(router)

    def get_test_db():
        with store() as db:
            yield db

    app.dependency_overrides[get_db] = get_test_db
    base = "/api/emails/inbox"
    with store() as db, TestClient(app) as client:
        alpha = project(db, "Alpha")
        assert client.get(f"{base}/settings").json() == {
            "enabled": False, "ai_classification_enabled": False, "connected": True, "warning": None,
        }
        settings = client.put(f"{base}/settings", json={"enabled": True}).json()
        assert settings["enabled"] and settings["warning"]
        for message_id in ("first", "second", "third"):
            messages[message_id] = metadata()
        new_history(mock, profile, "first", "second", "third")
        inbox.poll_inbox(db)
        endpoint = f"{base}/notifications"
        latest = client.get(endpoint, params={"limit": 2}).json()
        assert [n["message_id"] for n in latest["items"]] == ["third", "second"]
        assert latest["unseen_count"] == 3 and latest["account_key"] != profile.email
        assert "owner%40example.com" in latest["items"][0]["gmail_url"]
        older = client.get(endpoint, params={"before_id": latest["next_before_id"]}).json()["items"]
        first_id = older[0]["id"]
        assert older[0]["message_id"] == "first"
        assert client.get(endpoint, params={"after_id": first_id, "limit": 1}).json()["items"][0]["message_id"] == "second"
        assert client.post(f"{endpoint}/read", json={"ids": [first_id]}).json() == {"unseen_count": 2}
        assert client.post(f"{endpoint}/read", json={"all": True, "ids": [first_id]}).status_code == 422
        mock.get_inbox_profile.return_value = gmail.GmailInboxProfile("other@example.com", "400", "token-b")
        assert not inbox.inbox_routing_enabled(db)
        other = client.get(endpoint).json()
        assert other["account_key"] != latest["account_key"] and other["items"] == []
        assert client.post(f"{endpoint}/read", json={"all": True}).json() == {"unseen_count": 0}
        assert client.post(f"{endpoint}/{first_id}/route", json={"project_id": alpha}).status_code == 404
        mock.route_inbox_message.assert_not_called()
        mock.get_inbox_profile.return_value = profile
        assert client.get(endpoint).json()["unseen_count"] == 2
        routed = client.post(f"{endpoint}/{first_id}/route", json={"project_id": alpha})
        assert routed.status_code == 200 and routed.json()["status"] == "routed"
        assert client.put(f"{base}/settings", json={"enabled": False}).json()["enabled"] is False
        assert client.get(endpoint).json()["latest_id"] == latest["latest_id"]


def test_gmail_link_preserves_mailbox_uses_exact_search_and_has_safe_fallbacks(store, mailbox):
    mock, profile, messages, *_ = mailbox
    profile = replace(profile, email="owner+office@example.com")
    mock.get_inbox_profile.return_value = profile
    app = FastAPI()
    app.include_router(router)

    def get_test_db():
        with store() as db:
            yield db

    app.dependency_overrides[get_db] = get_test_db
    with store() as db, TestClient(app) as client:
        inbox.set_inbox_settings(db, True)
        messages["provider-id"] = metadata()
        new_history(mock, profile, "provider-id")
        inbox.poll_inbox(db)
        messages["provider-id"] = replace(messages["provider-id"], label_ids=frozenset({"Label_A", "UNREAD"}))
        notice_id = notifications(db)["provider-id"].id
        endpoint = f"/api/emails/inbox/notifications/{notice_id}/gmail-link"
        mock.inbox_message_rfc_id.return_value = "notice+1@sender.example"
        response = client.get(endpoint, follow_redirects=False)
        assert response.status_code == 303 and response.headers["cache-control"] == "no-store"
        url = urlsplit(response.headers["location"])
        assert (url.scheme, url.netloc, url.path) == ("https", "mail.google.com", "/mail/")
        assert parse_qs(url.query) == {"authuser": [profile.email]}
        assert unquote(url.fragment) == "search/in:anywhere rfc822msgid:notice+1@sender.example"
        assert "provider-id" not in response.headers["location"]
        mock.inbox_message_rfc_id.assert_called_once_with(replace(profile, history_id="110"), "provider-id")

        for failure in (None, http_error(404)):
            mock.inbox_message_rfc_id.side_effect = lambda *_: None
            if failure is not None:
                mock.inbox_message_rfc_id.side_effect = failure
            fallback = client.get(endpoint, follow_redirects=False).headers["location"]
            assert fallback == "https://mail.google.com/mail/?authuser=owner%2Boffice%40example.com"

        changed = gmail.GmailInboxProfile("other@example.com", "400", "token-b")
        mock.get_inbox_profile.return_value = changed
        mock.inbox_message_rfc_id.reset_mock()
        assert client.get(endpoint, follow_redirects=False).headers["location"] == "https://mail.google.com/mail/"
        mock.inbox_message_rfc_id.assert_not_called()
        mock.get_inbox_profile.return_value = profile

        def rotate_after_lookup(*_):
            mock.get_inbox_profile.return_value = changed
            return "notice+1@sender.example"

        mock.inbox_message_rfc_id.side_effect = rotate_after_lookup
        assert client.get(endpoint, follow_redirects=False).headers["location"] == "https://mail.google.com/mail/"
        mock.route_inbox_message.assert_not_called()
        assert notifications(db)["provider-id"].seen_at is None


@pytest.mark.parametrize("header_values,expected", [
    ([" <notice+1@sender.example> "], "notice+1@sender.example"),
    ([], None),
    (["<notice@sender.example> in:anywhere"], None),
    (["<first@sender.example>", "<second@sender.example>"], None),
])
def test_gmail_link_reads_only_valid_message_id_metadata(monkeypatch, header_values, expected):
    service = object.__new__(gmail.GmailService)
    api = MagicMock()
    profile = gmail.GmailInboxProfile("owner@example.com", "100", "token-a")
    service_request = api.users.return_value.messages.return_value.get
    service_request.return_value = {"payload": {"headers": [{"name": "Message-ID", "value": value} for value in header_values]}}
    monkeypatch.setattr(service, "_execute_inbox", lambda profile, request: request(api))
    assert service.inbox_message_rfc_id(profile, "msg123") == expected
    service_request.assert_called_once_with(userId="me", id="msg123", format="metadata", metadataHeaders=["Message-ID"], fields="payload(headers(name,value))")


def test_gmail_helpers_cache_verified_profile_pin_token_and_use_atomic_metadata_calls(monkeypatch, tmp_path):
    service = gmail.GmailService()
    service.token_path = tmp_path / "token.json"
    api_a, api_b = MagicMock(), MagicMock()
    build = MagicMock(side_effect=[api_a, api_b])
    monkeypatch.setattr(gmail, "build", build)
    service.token_path.write_text(json.dumps({"refresh_token": "example-a", "client_id": "id", "client_secret": "secret",
                                              "scopes": gmail.SCOPES_GMAIL}))
    users = api_a.users.return_value
    users.getProfile.return_value.execute.return_value = {"emailAddress": "owner@example.com", "historyId": "1"}
    profile = service.get_inbox_profile()
    assert service.get_inbox_profile() == profile
    users.getProfile.assert_called_once()
    msg = users.messages.return_value
    msg.get.return_value.execute.return_value = {
        "internalDate": "1000", "labelIds": ["INBOX", "UNREAD"],
        "payload": {"headers": [{"name": "From", "value": "Sender <ONE@Example.com>"},
                                {"name": "Subject", "value": "Report"}]},
    }
    assert service.inbox_message_metadata(profile, "aa").sender_email == "one@example.com"
    assert msg.get.call_args.kwargs["format"] == "metadata"
    assert msg.get.call_args.kwargs["metadataHeaders"] == ["From", "Subject"]
    msg.modify.return_value.execute.return_value = {"labelIds": ["Label_A", "UNREAD"]}
    assert service.route_inbox_message(profile, "aa", "Label_A") == {"Label_A", "UNREAD"}
    assert msg.modify.call_args.kwargs["body"] == {"addLabelIds": ["Label_A"], "removeLabelIds": ["INBOX"]}
    msg.modify.return_value.execute.assert_called_once_with(num_retries=0)
    service.token_path.write_text(json.dumps({"refresh_token": "example-b", "client_id": "id", "client_secret": "secret",
                                              "scopes": gmail.SCOPES_GMAIL}))
    with pytest.raises(gmail.GmailInboxConnectionChanged):
        service.route_inbox_message(profile, "aa", "Label_A")
    msg.modify.assert_called_once()
    api_b.users.return_value.getProfile.return_value.execute.return_value = {"emailAddress": "other@example.com", "historyId": "2"}
    assert service.get_inbox_profile().email == "other@example.com"
    assert build.call_count == 2


def test_label_catalog_manual_route_preview_and_partial_settings_contract(store, mailbox):
    mock, profile, messages, labels, _ = mailbox
    labels.append({"id": "Label_Leisure", "name": "Ăn chơi giải trí", "type": "user"})
    mock.inbox_labels.return_value = [*labels, {"id": "INBOX", "name": "INBOX", "type": "system"}]
    app = FastAPI()
    app.include_router(router)

    def get_test_db():
        with store() as db:
            yield db

    app.dependency_overrides[get_db] = get_test_db
    base = "/api/emails/inbox"
    with store() as db, TestClient(app) as client:
        alpha = project(db, "Alpha", [{"subject_contains": "report"}])
        assert client.put(f"{base}/settings", json={"ai_classification_enabled": True}).json() == {
            "enabled": False, "ai_classification_enabled": True, "connected": True, "warning": None,
        }
        assert client.put(f"{base}/settings", json={"enabled": True}).json()["ai_classification_enabled"] is True
        toggled = client.put(f"{base}/settings", json={"ai_classification_enabled": False}).json()
        assert toggled["enabled"] is True and toggled["ai_classification_enabled"] is False
        assert client.put(f"{base}/settings", json={}).status_code == 422
        assert client.put(f"{base}/settings", json={"enabled": None}).status_code == 422
        catalog = {row["id"]: row for row in client.get(f"{base}/labels").json()["items"]}
        assert catalog["Label_A"] == {"id": "Label_A", "name": "Alpha", "project_id": alpha, "project_title": "Alpha"}
        assert catalog["Label_Leisure"] == {"id": "Label_Leisure", "name": "Ăn chơi giải trí",
                                           "project_id": None, "project_title": None}
        assert "INBOX" not in catalog
        messages["protected"] = metadata(labels=("INBOX", "Label_Leisure", "UNREAD"))
        messages["multiple"] = metadata(labels=("INBOX", "Label_A", "Label_B", "STARRED"))
        new_history(mock, profile, "protected", "multiple")
        inbox.poll_inbox(db)
        mock.route_inbox_message.assert_not_called()
        mock.inbox_preview.assert_not_called()
        mock.inbox_message_snippet.assert_not_called()
        rows = notifications(db)
        assert rows["protected"].status == "labeled" and rows["protected"].target_label_id == "Label_Leisure"
        assert rows["multiple"].status == "needs_review"
        assert db.get(ProjectRecord, alpha).inbox_sync_requested_at is None
        notification = f"{base}/notifications/{rows['multiple'].id}"
        mock.inbox_preview.return_value = ("Plain preview", True, messages["multiple"].label_ids)
        preview = client.get(f"{notification}/preview")
        assert preview.headers["Cache-Control"] == "no-store"
        assert preview.json() == {"body": "Plain preview", "truncated": True, "labels": [
            {"id": "Label_A", "name": "Alpha"}, {"id": "Label_B", "name": "Beta"}, {"id": "INBOX", "name": "INBOX"},
        ]}
        assert client.post(f"{notification}/route", json={"label_id": "Label_Leisure", "project_id": alpha}).status_code == 422
        assert client.post(f"{notification}/route", json={"label_id": "INBOX"}).status_code == 404
        result = client.post(f"{notification}/route", json={"label_id": "Label_Leisure"}).json()
        assert (result["status"], result["label_id"], result["label_name"], result["project_id"]) == (
            "routed", "Label_Leisure", "Ăn chơi giải trí", None,
        )
        assert messages["multiple"].label_ids == {"Label_A", "Label_B", "Label_Leisure", "STARRED"}
        assert client.post(f"{notification}/route", json={"label_id": "Label_Leisure"}).status_code == 200
        mock.route_inbox_message.assert_called_once()
        mock.inbox_preview.side_effect = http_error(404)
        missing = client.get(f"{notification}/preview")
        assert missing.status_code == 404 and missing.headers["Cache-Control"] == "no-store"
        mock.inbox_preview.reset_mock()
        mock.get_inbox_profile.return_value = gmail.GmailInboxProfile("other@example.com", "400", "token-b")
        assert client.get(f"{notification}/preview").status_code == 404
        mock.inbox_preview.assert_not_called()
        assert client.get(f"{base}/settings").json()["ai_classification_enabled"] is False


def test_queued_ai_does_not_block_discovery_or_manual_override(store, mailbox, monkeypatch):
    mock, profile, messages, labels, _ = mailbox
    labels.append({"id": "Label_Leisure", "name": "Ăn chơi giải trí", "type": "user"})
    selection = object()
    monkeypatch.setattr(inbox.inbox_classifier, "selected_local_model", lambda db: selection)
    entered, release = Event(), Event()
    lock_checks = []

    def classify(*args, **kwargs):
        lock_checks.append(not drain_session.in_transaction())
        entered.set()
        if not release.wait(5):
            return None
        return "Label_Leisure"

    monkeypatch.setattr(inbox.inbox_classifier, "classify", classify)
    mock.inbox_message_snippet.side_effect = lambda _, id: ("Tối nay đi uống bia nhé", messages[id].label_ids, "")
    with store() as db, store() as drain_session, ThreadPoolExecutor(max_workers=1) as executor:
        inbox.set_inbox_settings(db, True, ai_classification_enabled=True)
        messages["old"] = metadata()
        new_history(mock, profile, "old")
        inbox.poll_inbox(db)
        row = notifications(db)["old"]
        assert (row.status, row.stage) == ("pending", "ai_pending")
        row_id = row.id
        db.rollback()
        mock.inbox_message_snippet.assert_not_called()
        future = executor.submit(inbox.poll_ai, drain_session)
        try:
            assert entered.wait(3)
            messages["new"] = metadata()
            new_history(mock, profile, "new", cursor="120")
            inbox.poll_inbox(db)
            assert notifications(db)["new"].status == "pending"
            item, _ = inbox.route_notification(db, row_id, label_id="Label_B")
            assert item.target_label_id == "Label_B"
            mock.route_inbox_message.assert_called_once()
        finally:
            release.set()
            future.result(timeout=5)
        assert lock_checks == [True]
        assert notifications(db)["old"].target_label_id == "Label_B"
        mock.route_inbox_message.assert_called_once()
        inbox.poll_ai(db)
        assert notifications(db)["new"].target_label_id == "Label_Leisure"
        inbox.poll_inbox(db)
        inbox.poll_ai(db)
        assert mock.route_inbox_message.call_count == 2


@pytest.mark.parametrize("change", ["label", "history", "disabled", "deterministic", "account"])
def test_inference_rechecks_mailbox_gmail_labels_and_deterministic_state(store, mailbox, monkeypatch, change):
    mock, profile, messages, labels, _ = mailbox
    with store() as db:
        alpha = project(db, "Alpha")
        inbox.set_inbox_settings(db, True, ai_classification_enabled=True)
        messages["changed"] = metadata()
        new_history(mock, profile, "changed")
        inbox.poll_inbox(db)
        assert notifications(db)["changed"].stage == "ai_pending"
        db.rollback()
        selection = object()
        monkeypatch.setattr(inbox.inbox_classifier, "selected_local_model", lambda db: selection)
        mock.inbox_message_snippet.return_value = ("plain metadata", messages["changed"].label_ids, "")

        def change_state(*args, **kwargs):
            if change == "label":
                messages["changed"] = replace(messages["changed"], label_ids=frozenset({"INBOX", "Label_B"}))
            elif change == "history":
                messages["changed"] = replace(messages["changed"], history_id="changed-after-ai")
            elif change == "disabled":
                with store() as other:
                    inbox.set_inbox_settings(other, ai_classification_enabled=False)
            elif change == "deterministic":
                with store() as other:
                    other.get(ProjectRecord, alpha).inbox_rules_json = '[{"subject_contains":"report"}]'
                    other.commit()
            else:
                mock.get_inbox_profile.return_value = gmail.GmailInboxProfile("other@example.com", "400", "token-b")
            return "Label_A"

        monkeypatch.setattr(inbox.inbox_classifier, "classify", change_state)
        inbox.poll_ai(db)
        mock.inbox_message_snippet.assert_called_once()
        mock.route_inbox_message.assert_not_called()
        expected = {"label": "labeled", "history": "needs_review", "disabled": "needs_review",
                    "deterministic": "needs_review", "account": "pending"}
        assert notifications(db)["changed"].status == expected[change]
