import re
from typing import Literal
import unicodedata

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

ProjectIcon = Literal[
    "briefcase", "file-text", "scale", "building", "users", "calendar-event", "chart-bar", "folder",
    "mail", "receipt", "clipboard-list", "target", "database", "bulb", "shield-check", "rocket",
    "book", "calculator", "presentation", "world",
]


class ProjectMemberInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    email: str = Field(max_length=255, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
    role: Literal["nội bộ", "khách"] | None = None

    @field_validator("email")
    @classmethod
    def normalize_email(cls, value: str) -> str:
        return value.lower()

    @model_validator(mode="after")
    def default_role(self):
        if self.role is None:
            self.role = "nội bộ" if self.email.endswith("@soviectech.vn") else "khách"
        return self


class InboxRuleInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    sender_email: str | None = Field(None, max_length=255)
    sender_domain: str | None = Field(None, max_length=253)
    subject_contains: str | None = Field(None, max_length=180)

    @field_validator("sender_email", "sender_domain", "subject_contains")
    @classmethod
    def normalize_condition(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return unicodedata.normalize("NFKC", value).strip().casefold() or None

    @staticmethod
    def normalized_domain(value: str) -> str:
        try:
            domain = value.encode("idna").decode("ascii").lower()
        except UnicodeError as exc:
            raise ValueError("Tên miền người gửi không hợp lệ.") from exc
        label = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
        if len(domain) > 253 or not re.fullmatch(rf"{label}(?:\.{label})+", domain):
            raise ValueError("Nhập tên miền chính xác, ví dụ example.com; không dùng @ hoặc ký tự đại diện.")
        return domain

    @model_validator(mode="after")
    def validate_conditions(self):
        if self.sender_email and self.sender_domain:
            raise ValueError("Chỉ chọn địa chỉ hoặc tên miền người gửi trong một quy tắc.")
        if self.sender_email:
            if not re.fullmatch(r'[^@\s<>"*]+@[^@\s<>"*]+', self.sender_email):
                raise ValueError("Nhập địa chỉ người gửi chính xác, không dùng ký tự đại diện.")
            local, domain = self.sender_email.split("@")
            self.sender_email = local + "@" + self.normalized_domain(domain)
            if len(self.sender_email) > 255:
                raise ValueError("Địa chỉ người gửi quá dài.")
        if self.sender_domain:
            self.sender_domain = self.normalized_domain(self.sender_domain)
        if not any((self.sender_email, self.sender_domain, self.subject_contains)):
            raise ValueError("Quy tắc Inbox cần ít nhất một điều kiện.")
        if self.subject_contains and len(self.subject_contains) > 180:
            raise ValueError("Cụm từ tiêu đề quá dài.")
        return self


class ProjectConfigInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    mail_label_id: str | None = Field(None, min_length=1, max_length=255)
    mail_label_name: str | None = Field(None, min_length=1, max_length=255)
    mail_sync_interval_minutes: int = Field(60, ge=30, le=720)
    default_reminder_minutes: Literal[10, 15, 30, 60] = 30
    collect_rl_feedback: bool = True
    secret_box_model_id: str | None = Field(default=None, max_length=128)
    secret_box_auto_scan: bool = True

    @field_validator("secret_box_model_id", mode="before")
    @classmethod
    def normalize_secret_model(cls, value):
        return (value.strip() or None) if isinstance(value, str) else value

    inbox_rules: list[InboxRuleInput] = Field(default_factory=list, max_length=30)

    @model_validator(mode="after")
    def label_pair(self):
        if bool(self.mail_label_id) != bool(self.mail_label_name):
            raise ValueError("Nhãn Gmail cần cả ID và tên nhãn.")
        return self


class ProjectCreate(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    title: str = Field(min_length=2, max_length=80)
    icon: ProjectIcon = "briefcase"
    members: list[ProjectMemberInput] = Field(default_factory=list)
    config: ProjectConfigInput = Field(default_factory=ProjectConfigInput)

    @field_validator("members")
    @classmethod
    def unique_members(cls, members):
        if len({m.email for m in members}) != len(members):
            raise ValueError("Email thành viên bị trùng trong dự án.")
        return members


class ProjectUpdate(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    title: str | None = Field(None, min_length=2, max_length=80)
    icon: ProjectIcon | None = None
    members: list[ProjectMemberInput] | None = None
    config: ProjectConfigInput | None = None

    @model_validator(mode="after")
    def valid_update(self):
        if any(getattr(self, key) is None for key in self.model_fields_set):
            raise ValueError("Không được đặt trường cập nhật thành null.")
        if self.members is not None:
            ProjectCreate.unique_members(self.members)
        return self


SecretCategory = Literal[
    "cccd_passport", "phone", "email_personal", "bank_finance", "tax_insurance",
    "address_location", "health_biometric", "contract_secret", "custom",
]


def _secret_key(value: str) -> str:
    from app.services.secret_box import normalize_secret_key
    return normalize_secret_key(value)


class ProjectSecretCreate(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    key: str = Field(min_length=1, max_length=64)
    value: str = Field(min_length=2, max_length=2000)
    category: SecretCategory = "custom"
    description: str = Field(default="", max_length=255)

    _normalize_key = field_validator("key")(_secret_key)


class ProjectSecretUpdate(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    key: str | None = Field(None, min_length=1, max_length=64)
    value: str | None = Field(None, min_length=2, max_length=2000)
    category: SecretCategory | None = None
    description: str | None = Field(None, max_length=255)

    @field_validator("key")
    @classmethod
    def normalize_key(cls, value: str | None) -> str | None:
        return _secret_key(value) if value is not None else None

    @model_validator(mode="after")
    def validate_patch(self):
        if any(getattr(self, field) is None for field in self.model_fields_set):
            raise ValueError("Không được đặt trường cập nhật thành null.")
        return self
