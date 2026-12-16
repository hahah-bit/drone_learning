from __future__ import annotations

from datetime import date, datetime
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Query, status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, selectinload

from app.core.db import utcnow
from app.core.errors import ApiError
from app.deps import GATEWAY_USER_ID, AuthContext, get_current_user, get_db, require_csrf
from app.models import Board, BoardMember, Task, TaskAcknowledgement, User
from app.schemas import (
    TASK_STATUS_LABELS,
    TASK_STATUS_ORDER,
    AcknowledgeRequest,
    BoardColumnOut,
    BoardCreateRequest,
    BoardDetailResponse,
    BoardInboxResponse,
    BoardListResponse,
    BoardMemberRequest,
    BoardSummary,
    BoardUpdateRequest,
    PriorityColorsRequest,
    StatusOkResponse,
    TaskCreateRequest,
    TaskCreateResponse,
    TaskDeleteResponse,
    TaskMoveRequest,
    TaskMoveResponse,
    TaskNotice,
    TaskOut,
    TaskUpdateRequest,
    UserOut,
)
from app.services.audit import record_audit

router = APIRouter(prefix="/api/v1/admin", tags=["admin-boards"])

SHANGHAI_TZ = ZoneInfo("Asia/Shanghai")


def shanghai_today() -> date:
    return datetime.now(SHANGHAI_TZ).date()


def is_task_overdue(task: Task, today: date | None = None) -> bool:
    if task.due_date is None or task.status == "done":
        return False
    ref_today = today if today is not None else shanghai_today()
    return ref_today > task.due_date


def _task_to_out(task: Task, today: date | None = None) -> TaskOut:
    return TaskOut(
        id=task.id,
        board_id=task.board_id,
        title=task.title,
        body_md=task.body_md,
        assignee_id=task.assignee_id or task.board_member_id,
        priority=task.priority,
        require_ack=task.require_ack,
        acknowledged_by=[ack.member_id for ack in task.acknowledgements],
        start_date=task.start_date,
        due_date=task.due_date,
        status=task.status,  # type: ignore[arg-type]
        sort_order=task.sort_order,
        version=task.version,
        completed_at=task.completed_at,
        overdue=is_task_overdue(task, today=today),
        created_by=task.created_by,
        updated_by=task.updated_by,
        created_at=task.created_at,
        updated_at=task.updated_at,
    )


def _board_summary(board: Board) -> BoardSummary:
    return BoardSummary(
        id=board.id,
        name=board.name,
        priority_colors=board.priority_colors,
        version=board.version,
        created_by=board.created_by,
        created_at=board.created_at,
        updated_at=board.updated_at,
    )


def _reserve_sqlite_write(db: Session) -> None:
    # SQLite ignores FOR UPDATE, so reserve the writer before checking versions.
    if db.get_bind().dialect.name == "sqlite":
        conn = db.connection()
        if not conn.connection.driver_connection.in_transaction:
            conn.exec_driver_sql("BEGIN IMMEDIATE")


def _lock_board_or_404(db: Session, board_id: str) -> Board:
    _reserve_sqlite_write(db)
    board = db.scalar(select(Board).where(Board.id == board_id, Board.deleted_at.is_(None)).with_for_update())
    if board is None:
        raise ApiError(404, "NOT_FOUND", "Board not found")
    return board


def _lock_task(db: Session, task_id: str, expected_version: int | None) -> Task:
    _reserve_sqlite_write(db)
    task = db.scalar(select(Task).where(Task.id == task_id, Task.deleted_at.is_(None)).with_for_update())
    if task is None:
        raise ApiError(404, "NOT_FOUND", "Task not found")
    if expected_version is not None and task.version != expected_version:
        raise ApiError(409, "VERSION_CONFLICT", "Task has changed", {"current_version": task.version})
    return task


def _task_board_id(db: Session, task_id: str) -> str:
    board_id = db.scalar(select(Task.board_id).where(Task.id == task_id, Task.deleted_at.is_(None)))
    if board_id is None:
        raise ApiError(404, "NOT_FOUND", "Task not found")
    return board_id


def _board_members(db: Session, actor: User) -> list[UserOut]:
    user_rows = db.execute(
        select(User.id, User.username).where(User.id != GATEWAY_USER_ID, User.is_active.is_(True))
    ).all()
    if actor.id == GATEWAY_USER_ID:
        user_rows.extend(db.execute(select(BoardMember.id, BoardMember.username)))
    return sorted([UserOut(id=row.id, username=row.username) for row in user_rows], key=lambda m: m.username)


def _assign(db: Session, task: Task, assignee_id: str | None, actor: User) -> None:
    if assignee_id is None:
        task.assignee_id = task.board_member_id = None
    elif db.scalar(select(User.id).where(User.id == assignee_id, User.is_active.is_(True))):
        task.assignee_id, task.board_member_id = assignee_id, None
    elif actor.id == GATEWAY_USER_ID and db.get(BoardMember, assignee_id) is not None:
        task.assignee_id, task.board_member_id = None, assignee_id
    else:
        raise ApiError(422, "INVALID_ASSIGNEE", "Assignee user does not exist or is inactive")


@router.post("/board-members", response_model=UserOut, status_code=201)
def add_member(
    payload: BoardMemberRequest,
    auth: AuthContext = Depends(require_csrf),
    db: Session = Depends(get_db),
) -> UserOut:
    if auth.user.id != GATEWAY_USER_ID:
        raise ApiError(403, "FORBIDDEN", "仅在网关模式可登记看板成员")
    if db.scalar(select(User.id).where(User.username == payload.username)):
        raise ApiError(409, "NAME_TAKEN", "此名称已存在，请直接选择该成员")
    member = BoardMember(username=payload.username)
    db.add(member)
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise ApiError(409, "NAME_TAKEN", "此名称已存在，请直接选择该成员") from exc
    return UserOut(id=member.id, username=member.username)


@router.get("/board-inbox", response_model=BoardInboxResponse)
def board_inbox(
    member_id: str | None = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> BoardInboxResponse:
    members = _board_members(db, user)
    if user.id != GATEWAY_USER_ID:
        member_id = user.id
    elif not any(member.id == member_id for member in members):
        member_id = None

    pending = select(
        Board.id.label("board_id"), Board.name.label("board_name"), Task.id.label("task_id"), Task.title
    ).join(Task, Task.board_id == Board.id).where(
        Board.deleted_at.is_(None), Task.deleted_at.is_(None), Task.require_ack.is_(True),
    ).order_by(Task.updated_at.desc(), Task.id)
    if member_id:
        pending = pending.where(~Task.acknowledgements.any(TaskAcknowledgement.member_id == member_id))
    notices = [TaskNotice(**row) for row in db.execute(pending).mappings()]
    return BoardInboxResponse(members=members, member_id=member_id, pending=notices)


@router.post("/tasks/{task_id}/acknowledge", response_model=StatusOkResponse)
def acknowledge_task(
    task_id: str,
    payload: AcknowledgeRequest,
    auth: AuthContext = Depends(require_csrf),
    db: Session = Depends(get_db),
) -> StatusOkResponse:
    if auth.user.id != GATEWAY_USER_ID and payload.member_id != auth.user.id:
        raise ApiError(403, "FORBIDDEN", "只能确认本人已知情")
    if not any(m.id == payload.member_id for m in _board_members(db, auth.user)):
        raise ApiError(422, "INVALID_MEMBER", "请先选择看板成员")
    task = _lock_task(db, task_id, payload.expected_version)
    if not task.require_ack:
        raise ApiError(409, "ACK_NOT_REQUESTED", "该任务已取消知情要求")
    if not db.get(TaskAcknowledgement, (task_id, payload.member_id)):
        db.add(TaskAcknowledgement(task_id=task_id, member_id=payload.member_id))
        record_audit(
            db, actor_id=auth.user.id, action="task.acknowledge", object_type="task", object_id=task_id,
            changes={"member_id": payload.member_id, "version": task.version},
        )
    db.commit()
    return StatusOkResponse()


@router.get("/boards", response_model=BoardListResponse)
def list_boards(
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> BoardListResponse:
    boards = db.execute(
        select(Board).where(Board.deleted_at.is_(None)).order_by(Board.created_at.asc(), Board.id.asc())
    ).scalars().all()
    return BoardListResponse(items=[_board_summary(b) for b in boards])


@router.post("/boards", response_model=BoardSummary, status_code=status.HTTP_201_CREATED)
def create_board(
    payload: BoardCreateRequest,
    auth: AuthContext = Depends(require_csrf),
    db: Session = Depends(get_db),
) -> BoardSummary:
    now = utcnow()
    board = Board(
        name=payload.name,
        version=1,
        created_by=auth.user.id,
        created_at=now,
        updated_at=now,
    )
    db.add(board)
    db.flush()
    record_audit(
        db,
        actor_id=auth.user.id,
        action="board.create",
        object_type="board",
        object_id=board.id,
        changes={"name": board.name},
    )
    db.commit()
    return _board_summary(board)


@router.get("/boards/{board_id}", response_model=BoardDetailResponse)
def get_board_detail(
    board_id: str,
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> BoardDetailResponse:
    board = db.execute(
        select(Board).where(Board.id == board_id, Board.deleted_at.is_(None))
    ).scalar_one_or_none()
    if board is None:
        raise ApiError(404, "NOT_FOUND", "Board not found")

    tasks = db.execute(
        select(Task)
        .options(selectinload(Task.acknowledgements))
        .where(Task.board_id == board.id, Task.deleted_at.is_(None))
        .order_by(Task.sort_order.asc(), Task.id.asc())
    ).scalars().all()

    today = shanghai_today()
    grouped: dict[str, list[TaskOut]] = {st: [] for st in TASK_STATUS_ORDER}
    for t in tasks:
        grouped.setdefault(t.status, []).append(_task_to_out(t, today=today))

    columns = [
        BoardColumnOut(status=st, label=TASK_STATUS_LABELS[st], tasks=grouped[st])
        for st in TASK_STATUS_ORDER
    ]
    return BoardDetailResponse(
        **_board_summary(board).model_dump(),
        columns=columns,
        tasks_by_status=grouped,
    )


@router.patch("/boards/{board_id}", response_model=BoardSummary)
def rename_board(
    board_id: str,
    payload: BoardUpdateRequest,
    auth: AuthContext = Depends(require_csrf),
    db: Session = Depends(get_db),
) -> BoardSummary:
    board = _lock_board_or_404(db, board_id)
    board.name = payload.name
    board.version += 1
    board.updated_at = utcnow()
    record_audit(
        db,
        actor_id=auth.user.id,
        action="board.rename",
        object_type="board",
        object_id=board.id,
        changes={"name": board.name},
    )
    db.commit()
    return _board_summary(board)


@router.put("/boards/{board_id}/priority-colors", response_model=BoardSummary)
def set_priority_colors(
    board_id: str,
    payload: PriorityColorsRequest,
    auth: AuthContext = Depends(require_csrf),
    db: Session = Depends(get_db),
) -> BoardSummary:
    board = _lock_board_or_404(db, board_id)
    if board.version != payload.expected_board_version:
        raise ApiError(409, "VERSION_CONFLICT", "Board has changed")
    board.priority_colors = payload.colors.model_dump()
    board.version += 1
    board.updated_at = utcnow()
    record_audit(
        db, actor_id=auth.user.id, action="board.priority_colors", object_type="board",
        object_id=board.id, changes=board.priority_colors,
    )
    db.commit()
    return _board_summary(board)


@router.post("/boards/{board_id}/tasks", response_model=TaskCreateResponse, status_code=status.HTTP_201_CREATED)
def create_task(
    board_id: str,
    payload: TaskCreateRequest,
    auth: AuthContext = Depends(require_csrf),
    db: Session = Depends(get_db),
) -> TaskCreateResponse:
    board = _lock_board_or_404(db, board_id)
    if payload.expected_board_version is not None and board.version != payload.expected_board_version:
        raise ApiError(
            status_code=409,
            code="VERSION_CONFLICT",
            message="Board has been modified by another administrator",
            details={"current_board_version": board.version},
        )

    existing_col = db.execute(
        select(Task)
        .where(Task.board_id == board.id, Task.status == payload.status, Task.deleted_at.is_(None))
        .order_by(Task.sort_order.desc())
        .limit(1)
    ).scalar_one_or_none()
    next_order = (existing_col.sort_order + 100) if existing_col is not None else 100

    now = utcnow()
    task = Task(
        board_id=board.id,
        title=payload.title,
        body_md=payload.body_md,
        priority=payload.priority,
        require_ack=payload.require_ack,
        start_date=payload.start_date,
        due_date=payload.due_date,
        status=payload.status,
        sort_order=next_order,
        version=1,
        completed_at=now if payload.status == "done" else None,
        created_by=auth.user.id,
        updated_by=auth.user.id,
        created_at=now,
        updated_at=now,
    )
    _assign(db, task, payload.assignee_id, auth.user)
    db.add(task)
    db.flush()

    board.version += 1
    board.updated_at = now
    record_audit(
        db,
        actor_id=auth.user.id,
        action="task.create",
        object_type="task",
        object_id=task.id,
        changes={"board_id": board.id, "status": task.status, "title": task.title},
    )
    db.commit()

    out = _task_to_out(task)
    return TaskCreateResponse(**out.model_dump(), board_version=board.version)


@router.patch("/tasks/{task_id}", response_model=TaskOut)
def update_task(
    task_id: str,
    payload: TaskUpdateRequest,
    auth: AuthContext = Depends(require_csrf),
    db: Session = Depends(get_db),
) -> TaskOut:
    task = _lock_task(db, task_id, payload.expected_version)
    previous_goal = (task.title, task.body_md, task.require_ack)

    provided = payload.model_fields_set
    new_start = payload.start_date if "start_date" in provided else task.start_date
    new_due = payload.due_date if "due_date" in provided else task.due_date
    if new_start is not None and new_due is not None and new_due < new_start:
        raise ApiError(422, "INVALID_DATE_RANGE", "due_date cannot be earlier than start_date")

    if "assignee_id" in provided and payload.assignee_id != (task.assignee_id or task.board_member_id):
        _assign(db, task, payload.assignee_id, auth.user)
    if payload.priority is not None:
        task.priority = payload.priority
    if payload.require_ack is not None:
        task.require_ack = payload.require_ack
    if "title" in provided:
        if payload.title is None:
            raise ApiError(422, "VALIDATION_ERROR", "title cannot be null")
        task.title = payload.title
    if "body_md" in provided:
        task.body_md = payload.body_md if payload.body_md is not None else ""
    if "start_date" in provided:
        task.start_date = payload.start_date
    if "due_date" in provided:
        task.due_date = payload.due_date
    if previous_goal != (task.title, task.body_md, task.require_ack):
        task.acknowledgements.clear()

    now = utcnow()
    task.version += 1
    task.updated_by = auth.user.id
    task.updated_at = now

    record_audit(
        db,
        actor_id=auth.user.id,
        action="task.update",
        object_type="task",
        object_id=task.id,
        changes={"version": task.version},
    )
    db.commit()
    return _task_to_out(task)


@router.delete("/tasks/{task_id}", response_model=TaskDeleteResponse)
def delete_task(
    task_id: str,
    expected_board_version: int | None = Query(default=None, ge=1),
    expected_version: int | None = Query(default=None, ge=1),
    auth: AuthContext = Depends(require_csrf),
    db: Session = Depends(get_db),
) -> TaskDeleteResponse:
    board = _lock_board_or_404(db, _task_board_id(db, task_id))
    if expected_board_version is not None and board.version != expected_board_version:
        raise ApiError(
            status_code=409,
            code="VERSION_CONFLICT",
            message="Board has been modified by another administrator",
            details={"current_board_version": board.version},
        )

    task = _lock_task(db, task_id, expected_version)
    if task.board_id != board.id:
        raise ApiError(409, "VERSION_CONFLICT", "Task has moved")

    now = utcnow()
    task.deleted_at = now
    task.version += 1
    task.updated_by = auth.user.id
    task.updated_at = now

    board.version += 1
    board.updated_at = now

    record_audit(
        db,
        actor_id=auth.user.id,
        action="task.delete",
        object_type="task",
        object_id=task.id,
        changes={"board_id": board.id},
    )
    db.commit()
    return TaskDeleteResponse(id=task.id, deleted_at=now, board_version=board.version)


@router.post("/tasks/{task_id}/move", response_model=TaskMoveResponse)
def move_task(
    task_id: str,
    payload: TaskMoveRequest,
    auth: AuthContext = Depends(require_csrf),
    db: Session = Depends(get_db),
) -> TaskMoveResponse:
    source_id = _task_board_id(db, task_id)
    target_id = payload.target_board_id or source_id
    if target_id != source_id and payload.expected_target_board_version is None:
        raise ApiError(422, "MISSING_VERSION", "跨看板移动时需提供目标看板版本")
    # Lock in a stable order even when two administrators move in opposite directions.
    boards = {key: _lock_board_or_404(db, key) for key in sorted({source_id, target_id})}
    board = boards[source_id]
    target = boards[target_id]
    task = _lock_task(db, task_id, payload.expected_version)
    if (
        task.board_id != source_id
        or board.version != payload.expected_board_version
        or (target_id != source_id and target.version != payload.expected_target_board_version)
    ):
        raise ApiError(
            status_code=409,
            code="VERSION_CONFLICT",
            message="Task or board has been modified by another administrator",
            details={
                "current_version": task.version,
                "current_board_version": board.version,
                "current_target_board_version": target.version,
            },
        )

    anchor_id = payload.before_task_id or payload.after_task_id
    if anchor_id is not None:
        if anchor_id == task.id:
            raise ApiError(422, "INVALID_ANCHOR", "Anchor task cannot be the task itself")
        anchor = db.execute(
            select(Task).where(
                Task.id == anchor_id,
                Task.board_id == target.id,
                Task.status == payload.target_status,
                Task.deleted_at.is_(None),
            )
        ).scalar_one_or_none()
        if anchor is None:
            raise ApiError(
                422,
                "INVALID_ANCHOR",
                "Anchor task must exist in the target board and column",
            )

    # Fetch all other active tasks in target column
    col_tasks = list(
        db.execute(
            select(Task)
            .where(
                Task.board_id == target.id,
                Task.status == payload.target_status,
                Task.deleted_at.is_(None),
                Task.id != task.id,
            )
            .order_by(Task.sort_order.asc(), Task.id.asc())
        ).scalars().all()
    )

    if payload.before_task_id is not None:
        idx = next(i for i, t in enumerate(col_tasks) if t.id == payload.before_task_id)
        col_tasks.insert(idx, task)
    elif payload.after_task_id is not None:
        idx = next(i for i, t in enumerate(col_tasks) if t.id == payload.after_task_id)
        col_tasks.insert(idx + 1, task)
    else:
        col_tasks.append(task)

    now = utcnow()
    old_status = task.status
    task.board_id = target.id
    task.status = payload.target_status
    if old_status != "done" and payload.target_status == "done":
        task.completed_at = now
    elif old_status == "done" and payload.target_status != "done":
        task.completed_at = None

    for pos, item in enumerate(col_tasks, start=1):
        item.sort_order = pos * 100

    task.version += 1
    task.updated_by = auth.user.id
    task.updated_at = now

    for affected in boards.values():
        affected.version += 1
        affected.updated_at = now

    record_audit(
        db,
        actor_id=auth.user.id,
        action="task.move",
        object_type="task",
        object_id=task.id,
        changes={
            "from_status": old_status,
            "to_status": payload.target_status,
            "from_board_id": source_id,
            "to_board_id": target.id,
            "sort_order": task.sort_order,
            "board_version": board.version,
        },
    )
    db.commit()

    return TaskMoveResponse(task=_task_to_out(task), board_version=board.version, target_board_version=target.version)
