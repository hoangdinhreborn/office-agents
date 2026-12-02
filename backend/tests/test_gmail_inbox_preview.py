import base64
from unittest.mock import Mock

from app.integrations.gmail import GmailInboxProfile, GmailService


def gmail_mock(monkeypatch):
    service = GmailService()
    api = Mock()
    monkeypatch.setattr(service, "_execute_inbox", lambda profile, operation: operation(api).execute())
    return service, api.users.return_value.messages.return_value, GmailInboxProfile("owner@example.com", "100", "test")


def test_inline_plain_preview_is_bounded_without_attachments(monkeypatch):
    service, messages, profile = gmail_mock(monkeypatch)
    raw = ("X" * 13_000 + "\x00").encode()
    descriptor = {"labelIds": ["INBOX"], "snippet": "Acceptable fallback", "historyId": "10", "payload": {
        "mimeType": "multipart/alternative", "parts": [
            {"mimeType": "text/html", "body": {"size": 32}},
            {"mimeType": "text/plain", "body": {"size": len(raw)}},
        ],
    }}
    content = {"historyId": "10", "labelIds": ["INBOX"], "payload": {"parts": [
        {"body": {"data": "not parsed"}}, {"body": {"data": base64.urlsafe_b64encode(raw).decode()}},
    ]}}
    messages.get.return_value.execute.side_effect = [descriptor, content]
    body, truncated, labels = service.inbox_preview(profile, "msg")
    assert body == "X" * 12_000 and truncated and labels == {"INBOX"}
    fields = [call.kwargs["fields"] for call in messages.get.call_args_list]
    assert "body(data)" not in fields[0] and "body(size,attachmentId)" in fields[0]
    assert "body(data)" in fields[1]
    messages.attachments.assert_not_called()


def test_attachments_or_oversized_parts_fall_back_to_safe_plain_snippet(monkeypatch):
    service, messages, profile = gmail_mock(monkeypatch)
    for unsafe_part in [
        {"mimeType": "image/png", "filename": "track.png", "body": {"attachmentId": "do-not-read"}},
        {"mimeType": "text/plain", "body": {"size": 50_000}},
        {"mimeType": "text/plain", "headers": [{"name": "Content-Disposition", "value": "attachment"}]},
        {"mimeType": "text/plain", "body": {"size": 32, "attachmentId": "also-do-not-read"}},
    ]:
        messages.get.reset_mock()
        messages.get.return_value.execute.return_value = {
            "labelIds": ["Label_A"], "snippet": 'Plain &amp; simple<img src="https://not-requested.invalid"><script>x</script>',
            "payload": {"mimeType": "multipart/mixed", "parts": [{"mimeType": "text/plain"}, unsafe_part]},
        }
        assert service.inbox_preview(profile, "msg") == ("Plain & simple", True, frozenset({"Label_A"}))
        messages.get.assert_called_once()
        assert "body(data)" not in messages.get.call_args.kwargs["fields"]
        messages.attachments.assert_not_called()


def test_snippet_fetch_used_for_ai_has_no_body_or_attachment_fields(monkeypatch):
    service, messages, profile = gmail_mock(monkeypatch)
    messages.get.return_value.execute.return_value = {"labelIds": ["INBOX"], "snippet": "Note", "historyId": "15"}
    assert service.inbox_message_snippet(profile, "msg") == ("Note", frozenset({"INBOX"}), "15")
    assert messages.get.call_args.kwargs["fields"] == "snippet,labelIds,historyId"
    messages.attachments.assert_not_called()
