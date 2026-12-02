from typing import Any, Dict, List, Literal, Optional
from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.schemas.project import ProjectMemberInput

ChatToolName = Literal[
    "search_sources", "read_source", "propose_calendar_drafts", "update_calendar_draft_time", "compose_email_draft",
]


class ChatEmailDraft(BaseModel):
    to: List[str] = Field(default_factory=list)
    subject: str
    body: str
    all_project_members: bool = False


class ChatEmailAttachment(BaseModel):
    id: str
    name: str
    size_bytes: int


class ChatEmailDraftView(ChatEmailDraft):
    id: str
    body_html: str | None = None
    status: Literal["draft", "sending", "sent", "failed", "uncertain"] = "draft"
    error: str | None = None
    files: list[ChatEmailAttachment] = Field(default_factory=list)


class ChatEmailSend(ChatEmailDraft):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    to: list[str] = Field(min_length=1, max_length=500)
    subject: str = Field(min_length=1, max_length=500, pattern=r"^[^\r\n]+$")
    body: str = Field(min_length=1, max_length=50000)
    body_html: str | None = Field(default=None, max_length=200000)

    @field_validator("to")
    @classmethod
    def addresses(cls, values):
        return list(dict.fromkeys(ProjectMemberInput(email=value).email for value in values))


class ChatRequest(BaseModel):
    message: str = Field(..., min_length=1, max_length=16000, description="Yêu cầu từ người dùng")
    resource_ids: List[str] = Field(default_factory=list, max_length=30)
    mentioned_resource_ids: list[str] = Field(default_factory=list, max_length=30)
    recipient_emails: list[str] = Field(default_factory=list, max_length=30)
    all_project_members: bool = False
    inline_references: list[str] = Field(default_factory=list, max_length=36)
    tools: list[ChatToolName] = Field(default_factory=list, max_length=5)
    model_id: Optional[str] = Field(None, min_length=1, max_length=128)
    session_id: Optional[str] = Field(None, description="Định danh phiên hội thoại (UUID)")
    folder_name: Optional[str] = Field(None, description="Nhãn Gmail chỉ định (vd: INBOX)")
    allowed_senders: Optional[List[str]] = Field(None, description="Danh sách email người gửi cho phép")
    history: Optional[List[Dict[str, str]]] = Field(None, description="Lịch sử đối thoại trước đó")


class ChatResponse(BaseModel):
    response: str
    referenced_source_names: List[str] = Field(default_factory=list)
    intent: str
    agents_invoked: List[str]
    thinking_process: str = ""
    session_id: Optional[str] = None
    provider_id: Optional[str] = None
    model_id: Optional[str] = None
    fallback_used: bool = False
    processing_steps: List[str] = Field(default_factory=list)
    duration_seconds: Optional[float] = None
    summary_data: Optional[Dict[str, Any]] = None
    solution_data: Optional[Dict[str, Any]] = None
    email_data: Optional[List[Dict[str, Any]]] = None
    calendar_data: Optional[Dict[str, Any]] = None
    email_draft: ChatEmailDraftView | None = None


class ChatSessionSummary(BaseModel):
    id: str
    project_id: Optional[str] = None
    title: str
    created_at: str
    updated_at: str
    message_count: int = 0


class ChatMessageItem(BaseModel):
    id: str
    session_id: str
    role: str
    content: str
    thinking_process: str = ""
    provider_id: Optional[str] = None
    model_id: Optional[str] = None
    fallback_used: bool = False
    processing_steps: List[str] = Field(default_factory=list)
    duration_seconds: Optional[float] = None
    calendar_drafts: List[Dict[str, Any]] = Field(default_factory=list)
    email_draft: ChatEmailDraftView | None = None
    inline_references: list[str] = Field(default_factory=list)
    referenced_source_names: List[str] = Field(default_factory=list)
    agents_invoked: List[str] = []
    created_at: str


class ChatSessionDetail(BaseModel):
    session: ChatSessionSummary
    messages: List[ChatMessageItem]


class SessionCreateRequest(BaseModel):
    title: Optional[str] = Field("Cuộc trò chuyện mới", description="Tiêu đề phiên hội thoại")


class SessionUpdateRequest(BaseModel):
    title: str = Field(..., min_length=1, description="Tiêu đề mới cho phiên hội thoại")


class SystemStatusResponse(BaseModel):
    app_name: str
    ollama_status: Dict[str, Any]
    email_provider: str = "gmail"
    calendar_provider: str = "google"
    allowed_senders: List[str] = []
    calendar_default_reminder_minutes: int = 30
