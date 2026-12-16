from __future__ import annotations

import re
from datetime import date, datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.core.config import AdminAuthMode

DocumentType = Literal["workflow", "process", "issue"]
DocumentStatus = Literal["draft", "published", "offline"]
IssueStatus = Literal["open", "investigating", "resolved"]
BookTemplate = Literal["standard", "hardware"]
TaskStatus = Literal["todo", "pending_approval", "in_progress", "done", "pending_verification"]

TASK_STATUS_ORDER: list[TaskStatus] = [
    "todo",
    "pending_approval",
    "in_progress",
    "done",
    "pending_verification",
]

TASK_STATUS_LABELS: dict[str, str] = {
    "todo": "待执行",
    "pending_approval": "待审批",
    "in_progress": "进行中",
    "done": "已完成",
    "pending_verification": "待验证",
}

MAX_BODY_BYTES = 2 * 1024 * 1024
SLUG_PATTERN = re.compile(r"^[a-z0-9](?:[a-z0-9-]{0,178}[a-z0-9])?$")


def _validate_title(value: str) -> str:
    cleaned = value.strip()
    if not cleaned or len(cleaned) > 150:
        raise ValueError("title must be between 1 and 150 characters")
    return cleaned


def _validate_summary(value: str) -> str:
    if len(value) > 500:
        raise ValueError("summary must be at most 500 characters")
    return value


def _validate_body_md(value: str) -> str:
    if len(value.encode("utf-8")) > MAX_BODY_BYTES:
        raise ValueError("body_md must be at most 2 MiB")
    return value


def _validate_tags(value: list[str]) -> list[str]:
    if len(value) > 10:
        raise ValueError("at most 10 tags are allowed")
    cleaned: list[str] = []
    for tag in value:
        item = tag.strip()
        if not item or len(item) > 30:
            raise ValueError("each tag must be between 1 and 30 characters")
        cleaned.append(item)
    return cleaned


def _validate_slug(value: str) -> str:
    cleaned = value.strip().lower()
    if not SLUG_PATTERN.match(cleaned):
        raise ValueError("slug must contain lowercase letters, digits, and hyphens (1-180 chars)")
    return cleaned


# --- Auth ---


class LoginRequest(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=256)


class UserOut(BaseModel):
    id: str
    username: str


class AuthSessionResponse(BaseModel):
    user: UserOut
    csrf_token: str


class AdminSessionResponse(BaseModel):
    mode: AdminAuthMode
    session: AuthSessionResponse | None


class PasswordChangeRequest(BaseModel):
    old_password: str = Field(min_length=1, max_length=256)
    new_password: str = Field(min_length=8, max_length=128)


class StatusOkResponse(BaseModel):
    status: str = "ok"


# --- Public ---


class PublicNavDocument(BaseModel):
    slug: str
    title: str
    type: DocumentType
    summary: str = ""
    reading_minutes: int = 1
    tags: list[str] = Field(default_factory=list)
    cover_asset_id: str | None = None


class PublicNavChapter(BaseModel):
    id: str
    title: str
    parent_id: str | None
    sort_order: int
    documents: list[PublicNavDocument] = Field(default_factory=list)
    children: list["PublicNavChapter"] = Field(default_factory=list)


class PublicNavCourse(BaseModel):
    id: str
    name: str
    slug: str
    description: str
    tags: list[str]
    sort_order: int
    template: BookTemplate = "standard"
    hardware_count: int = 0
    chapters: list[PublicNavChapter] = Field(default_factory=list)


class PublicNavigationResponse(BaseModel):
    courses: list[PublicNavCourse]


class PublicDocumentListItem(BaseModel):
    slug: str
    type: DocumentType
    title: str
    summary: str
    tags: list[str]
    chapter_id: str | None
    cover_asset_id: str | None = None
    issue_status: str | None = None
    environment: str | None = None
    published_at: datetime | None
    updated_at: datetime


class PublicDocumentListResponse(BaseModel):
    items: list[PublicDocumentListItem]
    page: int
    page_size: int
    total: int


class PublicDocumentBrief(BaseModel):
    slug: str
    type: DocumentType
    title: str


class PublicDocumentDetail(BaseModel):
    slug: str
    type: DocumentType
    title: str
    summary: str
    body_md: str
    tags: list[str]
    chapter_id: str | None
    cover_asset_id: str | None
    related_workflow_id: str | None
    related_workflow: PublicDocumentBrief | None = None
    issue_status: str | None
    environment: str | None
    published_at: datetime | None
    updated_at: datetime
    related: list[PublicDocumentBrief] = Field(default_factory=list)
    prev: PublicDocumentBrief | None = None
    next: PublicDocumentBrief | None = None


class PublicResourceItem(BaseModel):
    id: str
    type: str
    title: str
    description: str
    canonical_url: str
    authors: list[str] = Field(default_factory=list)
    tags: list[str] = Field(default_factory=list)
    published_year: int | None = None
    venue: str | None = None
    channel: str | None = None
    stars: int | None = None
    score: float | None = None
    language: str | None = None
    first_collected_at: datetime
    last_collected_at: datetime


class PublicResourceListResponse(BaseModel):
    items: list[PublicResourceItem]
    page: int
    page_size: int
    total: int


class PublicSearchResponse(BaseModel):
    documents: list[PublicDocumentListItem]
    resources: list[PublicResourceItem]


# --- Admin Documents ---


class DocumentCreateRequest(BaseModel):
    type: DocumentType
    slug: str | None = None
    title: str
    summary: str = ""
    body_md: str = ""
    chapter_id: str | None = None
    tags: list[str] = Field(default_factory=list)
    cover_asset_id: str | None = None
    related_workflow_id: str | None = None
    issue_status: IssueStatus | None = None
    environment: str | None = None

    @field_validator("title")
    @classmethod
    def check_title(cls, v: str) -> str:
        return _validate_title(v)

    @field_validator("summary")
    @classmethod
    def check_summary(cls, v: str) -> str:
        return _validate_summary(v)

    @field_validator("body_md")
    @classmethod
    def check_body(cls, v: str) -> str:
        return _validate_body_md(v)

    @field_validator("tags")
    @classmethod
    def check_tags(cls, v: list[str]) -> list[str]:
        return _validate_tags(v)

    @field_validator("slug")
    @classmethod
    def check_slug(cls, v: str | None) -> str | None:
        if v is None:
            return None
        return _validate_slug(v)


class DocumentDraftPatchFields(BaseModel):
    slug: str | None = None
    title: str | None = None
    summary: str | None = None
    body_md: str | None = None
    chapter_id: str | None = None
    tags: list[str] | None = None
    cover_asset_id: str | None = None
    related_workflow_id: str | None = None
    issue_status: IssueStatus | None = None
    environment: str | None = None

    @field_validator("title")
    @classmethod
    def check_title(cls, v: str | None) -> str | None:
        if v is None:
            return None
        return _validate_title(v)

    @field_validator("summary")
    @classmethod
    def check_summary(cls, v: str | None) -> str | None:
        if v is None:
            return None
        return _validate_summary(v)

    @field_validator("body_md")
    @classmethod
    def check_body(cls, v: str | None) -> str | None:
        if v is None:
            return None
        return _validate_body_md(v)

    @field_validator("tags")
    @classmethod
    def check_tags(cls, v: list[str] | None) -> list[str] | None:
        if v is None:
            return None
        return _validate_tags(v)

    @field_validator("slug")
    @classmethod
    def check_slug(cls, v: str | None) -> str | None:
        if v is None:
            return None
        return _validate_slug(v)


class DocumentPatchRequest(BaseModel):
    expected_version: int = Field(ge=1)
    draft: DocumentDraftPatchFields


class DocumentDraftOut(BaseModel):
    title: str
    summary: str
    body_md: str
    chapter_id: str | None
    tags: list[str]
    cover_asset_id: str | None
    related_workflow_id: str | None
    issue_status: str | None
    environment: str | None
    content_hash: str
    updated_at: datetime
    updated_by: str | None


class AdminDocumentDetail(BaseModel):
    id: str
    type: DocumentType
    slug: str
    status: DocumentStatus
    version: int
    published_revision_id: str | None
    first_published_at: datetime | None
    published_at: datetime | None
    has_unpublished_changes: bool
    deleted_at: datetime | None
    created_at: datetime
    updated_at: datetime
    updated_by: str | None
    draft: DocumentDraftOut


class AdminDocumentListItem(BaseModel):
    id: str
    type: DocumentType
    slug: str
    title: str
    summary: str
    chapter_id: str | None
    tags: list[str]
    status: DocumentStatus
    version: int
    published_revision_id: str | None
    has_unpublished_changes: bool
    deleted_at: datetime | None
    published_at: datetime | None
    updated_at: datetime
    updated_by: str | None


class AdminDocumentListResponse(BaseModel):
    items: list[AdminDocumentListItem]
    page: int
    page_size: int
    total: int


class DocumentDraftSaveResponse(BaseModel):
    id: str
    version: int
    updated_at: datetime
    updated_by: str | None
    has_unpublished_changes: bool
    content_hash: str


class DocumentCheckpointRequest(BaseModel):
    expected_version: int = Field(ge=1)
    note: str | None = Field(default=None, max_length=255)


class DocumentCheckpointResponse(BaseModel):
    revision_id: str
    revision_no: int
    version: int
    created: bool


class DocumentPublishRequest(BaseModel):
    expected_version: int = Field(ge=1)
    note: str | None = Field(default=None, max_length=255)


class DocumentPublishResponse(BaseModel):
    id: str
    status: DocumentStatus
    version: int
    published_revision_id: str
    revision_no: int
    published_at: datetime
    has_unpublished_changes: bool


class DocumentUnpublishRequest(BaseModel):
    expected_version: int = Field(ge=1)


class DocumentStatusChangeResponse(BaseModel):
    id: str
    status: DocumentStatus
    version: int
    updated_at: datetime


class DocumentRevisionOut(BaseModel):
    id: str
    document_id: str
    revision_no: int
    title: str
    summary: str
    chapter_id: str | None
    tags: list[str]
    content_hash: str
    note: str | None
    created_by: str | None
    created_at: datetime
    is_published: bool


class DocumentRevisionListResponse(BaseModel):
    items: list[DocumentRevisionOut]


class DocumentRestoreRequest(BaseModel):
    revision_id: str
    expected_version: int = Field(ge=1)


class DocumentDeleteResponse(BaseModel):
    id: str
    deleted_at: datetime
    version: int


# --- Books and chapters ---


class _BookInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")

    slug: str | None = Field(None, min_length=1, max_length=150)
    tags: list[str] = Field(default_factory=list)

    @field_validator("slug")
    @classmethod
    def check_slug(cls, v: str | None) -> str | None:
        return _validate_slug(v) if v is not None else None

    @field_validator("tags")
    @classmethod
    def check_tags(cls, v: list[str]) -> list[str]:
        return list(dict.fromkeys(_validate_tags(v)))


class BookUpdateRequest(_BookInput):
    expected_version: int = Field(ge=1)
    name: str | None = Field(None, min_length=1, max_length=150)
    description: str | None = Field(None, max_length=500)
    visible: bool | None = None
    sort_order: int | None = Field(None, ge=-2_147_483_648, le=2_147_483_647)


class BookCreateRequest(_BookInput):
    template: BookTemplate = "standard"
    name: str = Field(min_length=1, max_length=150)
    description: str = Field("", max_length=500)
    visible: bool = True
    sort_order: int = Field(0, ge=-2_147_483_648, le=2_147_483_647)


class BookOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    name: str
    description: str
    slug: str
    tags: list[str]
    visible: bool
    sort_order: int
    chapter_count: int = 0
    template: BookTemplate
    hardware_count: int = 0
    version: int
    created_at: datetime
    updated_at: datetime


class BookListResponse(BaseModel):
    items: list[BookOut]


class ChapterCreateRequest(BaseModel):
    course_id: str | None = None
    title: str
    parent_id: str | None = None
    sort_order: int = 0
    visible: bool = True

    @field_validator("title")
    @classmethod
    def check_title(cls, v: str) -> str:
        return _validate_title(v)


class ChapterUpdateRequest(BaseModel):
    course_id: str | None = None
    title: str | None = None
    sort_order: int | None = None
    visible: bool | None = None
    parent_id: str | None = None

    @field_validator("title")
    @classmethod
    def check_title(cls, v: str | None) -> str | None:
        if v is None:
            return None
        return _validate_title(v)


class ChapterOut(BaseModel):
    id: str
    course_id: str
    parent_id: str | None
    title: str
    sort_order: int
    visible: bool
    version: int
    created_at: datetime
    updated_at: datetime


class ChapterListResponse(BaseModel):
    items: list[ChapterOut]


class ChapterDeleteResponse(BaseModel):
    id: str
    deleted_at: datetime


# --- Boards & Tasks ---


class BoardCreateRequest(BaseModel):
    name: str

    @field_validator("name")
    @classmethod
    def check_name(cls, v: str) -> str:
        return _validate_title(v)


class BoardUpdateRequest(BaseModel):
    name: str

    @field_validator("name")
    @classmethod
    def check_name(cls, v: str) -> str:
        return _validate_title(v)


TaskPriority = Literal["urgent", "high", "normal", "low"]


class PriorityColors(BaseModel):
    model_config = ConfigDict(extra="forbid")

    urgent: str = "#e5484d"
    high: str = "#e58b22"
    normal: str = "#3976d4"
    low: str = "#679473"

    @field_validator("*")
    @classmethod
    def hex_color(cls, value: str) -> str:
        if not re.fullmatch(r"#[0-9a-fA-F]{6}", value):
            raise ValueError("Color must be #rrggbb")
        return value.lower()

    @model_validator(mode="after")
    def distinct_colors(self) -> "PriorityColors":
        if len(set(self.model_dump().values())) != 4:
            raise ValueError("Each priority must have its own color")
        return self


class PriorityColorsRequest(BaseModel):
    expected_board_version: int = Field(ge=1)
    colors: PriorityColors


class BoardMemberRequest(BaseModel):
    username: str = Field(min_length=1, max_length=64)

    @field_validator("username")
    @classmethod
    def member_name(cls, name: str) -> str:
        return _validate_title(name)


class TaskNotice(BaseModel):
    board_id: str
    board_name: str
    task_id: str
    title: str


class BoardInboxResponse(BaseModel):
    members: list[UserOut]
    member_id: str | None
    pending: list[TaskNotice]


class AcknowledgeRequest(BaseModel):
    expected_version: int = Field(ge=1)
    member_id: str


class BoardSummary(BaseModel):
    id: str
    name: str
    version: int
    created_by: str | None
    created_at: datetime
    updated_at: datetime
    priority_colors: PriorityColors


class BoardListResponse(BaseModel):
    items: list[BoardSummary]


class TaskCreateRequest(BaseModel):
    title: str
    priority: TaskPriority = "normal"
    require_ack: bool = True
    body_md: str = ""
    assignee_id: str | None = None
    start_date: date | None = None
    due_date: date | None = None
    status: TaskStatus = "todo"
    expected_board_version: int | None = Field(default=None, ge=1)

    @field_validator("title")
    @classmethod
    def check_title(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned or len(cleaned) > 200:
            raise ValueError("title must be between 1 and 200 characters")
        return cleaned

    @model_validator(mode="after")
    def check_dates(self) -> "TaskCreateRequest":
        if self.start_date is not None and self.due_date is not None and self.due_date < self.start_date:
            raise ValueError("due_date cannot be earlier than start_date")
        return self


class TaskUpdateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    expected_version: int = Field(ge=1)
    priority: TaskPriority | None = None
    require_ack: bool | None = None
    title: str | None = None
    body_md: str | None = None
    assignee_id: str | None = None
    start_date: date | None = None
    due_date: date | None = None

    @field_validator("title")
    @classmethod
    def check_title(cls, v: str | None) -> str | None:
        if v is None:
            return None
        cleaned = v.strip()
        if not cleaned or len(cleaned) > 200:
            raise ValueError("title must be between 1 and 200 characters")
        return cleaned


class TaskMoveRequest(BaseModel):
    expected_version: int = Field(ge=1)
    expected_board_version: int = Field(ge=1)
    target_status: TaskStatus
    target_board_id: str | None = Field(default=None, min_length=1)
    expected_target_board_version: int | None = Field(default=None, ge=1)
    before_task_id: str | None = None
    after_task_id: str | None = None

    @model_validator(mode="after")
    def check_anchors(self) -> "TaskMoveRequest":
        if self.before_task_id is not None and self.after_task_id is not None:
            raise ValueError("specify at most one of before_task_id or after_task_id")
        return self


class TaskOut(BaseModel):
    id: str
    board_id: str
    title: str
    body_md: str
    assignee_id: str | None
    priority: TaskPriority
    require_ack: bool
    acknowledged_by: list[str]
    start_date: date | None
    due_date: date | None
    status: TaskStatus
    sort_order: int
    version: int
    completed_at: datetime | None
    overdue: bool
    created_by: str | None
    updated_by: str | None
    created_at: datetime
    updated_at: datetime


class TaskCreateResponse(TaskOut):
    board_version: int


class TaskMoveResponse(BaseModel):
    task: TaskOut
    board_version: int
    target_board_version: int


class TaskDeleteResponse(BaseModel):
    id: str
    deleted_at: datetime
    board_version: int


class BoardColumnOut(BaseModel):
    status: TaskStatus
    label: str
    tasks: list[TaskOut] = Field(default_factory=list)


class BoardDetailResponse(BoardSummary):
    columns: list[BoardColumnOut]
    tasks_by_status: dict[str, list[TaskOut]]


# --- Settings & Overview ---


class SiteSettingsOut(BaseModel):
    site_name: str
    site_description: str
    display_settings: dict[str, Any] = Field(default_factory=dict)
    updated_at: datetime | None = None


class SiteSettingsPatchRequest(BaseModel):
    site_name: str | None = None
    site_description: str | None = None
    display_settings: dict[str, Any] | None = None

    @field_validator("site_name")
    @classmethod
    def check_site_name(cls, v: str | None) -> str | None:
        if v is None:
            return None
        return _validate_title(v)


class CollectorHealthSummary(BaseModel):
    id: str
    adapter: str
    enabled: bool
    health: str
    last_success_at: datetime | None
    last_error_code: str | None
    last_error_message: str | None


class OverviewTaskCounts(BaseModel):
    todo: int = 0
    pending_approval: int = 0
    in_progress: int = 0
    done: int = 0
    pending_verification: int = 0
    overdue: int = 0


class OverviewResponse(BaseModel):
    activity_start: date
    daily_revisions: list[int]
    document_totals: dict[str, int]
    task_counts: OverviewTaskCounts
    recent_documents: list[AdminDocumentListItem]
    collectors: list[CollectorHealthSummary]
