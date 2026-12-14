from __future__ import annotations

from datetime import date, datetime
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Query, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.db import utcnow
from app.core.errors import ApiError
from app.deps import AuthContext, get_current_user, get_db, require_csrf
from app.models import Board, Task, User
from app.schemas import (
    TASK_STATUS_LABELS,
    TASK_STATUS_ORDER,
    BoardColumnOut,
    BoardCreateRequest,
    BoardDetailResponse,
    BoardListResponse,
    BoardSummary,
    BoardUpdateRequest,
    TaskCreateRequest,
    TaskCreateResponse,
    TaskDeleteResponse,
    TaskMoveRequest,
    TaskMoveResponse,
    TaskOut,
    TaskUpdateRequest,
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
        assignee_id=task.assignee_id,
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
        version=board.version,
        created_by=board.created_by,
        created_at=board.created_at,
        updated_at=board.updated_at,
    )


def _lock_board_or_404(db: Session, board_id: str) -> Board:
    stmt = select(Board).where(Board.id == board_id, Board.deleted_at.is_(None))
    bind = db.get_bind()
    if bind is not None and bind.dialect.name != "sqlite":
        stmt = stmt.with_for_update()
    board = db.execute(stmt).scalar_one_or_none()
    if board is None:
        raise ApiError(404, "NOT_FOUND", "Board not found")
    return board


def _verify_assignee(db: Session, assignee_id: str | None) -> None:
    if assignee_id is None:
        return
    user = db.execute(select(User.id).where(User.id == assignee_id, User.is_active.is_(True))).scalar_one_or_none()
    if user is None:
        raise ApiError(422, "INVALID_ASSIGNEE", "Assignee user does not exist or is inactive")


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
        id=board.id,
        name=board.name,
        version=board.version,
        created_by=board.created_by,
        created_at=board.created_at,
        updated_at=board.updated_at,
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

    _verify_assignee(db, payload.assignee_id)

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
        assignee_id=payload.assignee_id,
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
    task = db.execute(select(Task).where(Task.id == task_id, Task.deleted_at.is_(None))).scalar_one_or_none()
    if task is None:
        raise ApiError(404, "NOT_FOUND", "Task not found")

    if task.version != payload.expected_version:
        raise ApiError(
            status_code=409,
            code="VERSION_CONFLICT",
            message="Task has been modified by another administrator",
            details={"current_version": task.version},
        )

    provided = payload.model_fields_set
    new_start = payload.start_date if "start_date" in provided else task.start_date
    new_due = payload.due_date if "due_date" in provided else task.due_date
    if new_start is not None and new_due is not None and new_due < new_start:
        raise ApiError(422, "INVALID_DATE_RANGE", "due_date cannot be earlier than start_date")

    if "assignee_id" in provided:
        _verify_assignee(db, payload.assignee_id)
        task.assignee_id = payload.assignee_id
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
    auth: AuthContext = Depends(require_csrf),
    db: Session = Depends(get_db),
) -> TaskDeleteResponse:
    task_lookup = db.execute(select(Task).where(Task.id == task_id, Task.deleted_at.is_(None))).scalar_one_or_none()
    if task_lookup is None:
        raise ApiError(404, "NOT_FOUND", "Task not found")

    # Always lock board first to keep consistent lock ordering
    board = _lock_board_or_404(db, task_lookup.board_id)
    if expected_board_version is not None and board.version != expected_board_version:
        raise ApiError(
            status_code=409,
            code="VERSION_CONFLICT",
            message="Board has been modified by another administrator",
            details={"current_board_version": board.version},
        )

    task = db.execute(select(Task).where(Task.id == task_id, Task.deleted_at.is_(None))).scalar_one_or_none()
    if task is None:
        raise ApiError(404, "NOT_FOUND", "Task not found")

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
    task_lookup = db.execute(select(Task).where(Task.id == task_id, Task.deleted_at.is_(None))).scalar_one_or_none()
    if task_lookup is None:
        raise ApiError(404, "NOT_FOUND", "Task not found")

    # Lock board first per SPEC 8.3
    board = _lock_board_or_404(db, task_lookup.board_id)

    task = db.execute(select(Task).where(Task.id == task_id, Task.deleted_at.is_(None))).scalar_one_or_none()
    if task is None:
        raise ApiError(404, "NOT_FOUND", "Task not found")

    if board.version != payload.expected_board_version or task.version != payload.expected_version:
        raise ApiError(
            status_code=409,
            code="VERSION_CONFLICT",
            message="Task or board has been modified by another administrator",
            details={
                "current_version": task.version,
                "current_board_version": board.version,
            },
        )

    anchor_id = payload.before_task_id or payload.after_task_id
    if anchor_id is not None:
        if anchor_id == task.id:
            raise ApiError(422, "INVALID_ANCHOR", "Anchor task cannot be the task itself")
        anchor = db.execute(
            select(Task).where(
                Task.id == anchor_id,
                Task.board_id == board.id,
                Task.status == payload.target_status,
                Task.deleted_at.is_(None),
            )
        ).scalar_one_or_none()
        if anchor is None:
            raise ApiError(
                422,
                "INVALID_ANCHOR",
                "Anchor task must exist, belong to the same board, and be in the target status column",
            )

    # Fetch all other active tasks in target column
    col_tasks = list(
        db.execute(
            select(Task)
            .where(
                Task.board_id == board.id,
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

    board.version += 1
    board.updated_at = now

    record_audit(
        db,
        actor_id=auth.user.id,
        action="task.move",
        object_type="task",
        object_id=task.id,
        changes={
            "from_status": old_status,
            "to_status": payload.target_status,
            "sort_order": task.sort_order,
            "board_version": board.version,
        },
    )
    db.commit()

    return TaskMoveResponse(task=_task_to_out(task), board_version=board.version)
