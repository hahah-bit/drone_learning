from __future__ import annotations

from datetime import timedelta

from fastapi import APIRouter, Depends, Request, Response
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.db import utcnow
from app.core.errors import ApiError
from app.core.security import (
    compute_csrf_token,
    generate_session_token,
    hash_password,
    hash_session_token,
    verify_password,
)
from app.deps import (
    SESSION_COOKIE_NAME,
    AuthContext,
    get_auth_context,
    get_db,
    get_settings_dep,
    require_csrf,
    validate_origin,
)
from app.models import User, UserSession
from app.schemas import (
    AuthSessionResponse,
    LoginRequest,
    PasswordChangeRequest,
    StatusOkResponse,
    UserOut,
)
from app.services.audit import record_audit

router = APIRouter(prefix="/api/v1/auth", tags=["auth"])

SESSION_TTL_SECONDS = 12 * 3600
MAX_FAILED_LOGINS = 5
LOCKOUT_MINUTES = 15


def _set_session_cookie(response: Response, raw_token: str, settings: Settings) -> None:
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=raw_token,
        httponly=True,
        samesite="lax",
        path="/",
        secure=settings.is_production,
        max_age=SESSION_TTL_SECONDS,
    )


@router.post("/login", response_model=AuthSessionResponse)
def login(
    payload: LoginRequest,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings_dep),
) -> AuthSessionResponse:
    validate_origin(request, settings)

    content_type = request.headers.get("content-type", "").split(";", 1)[0].strip().lower()
    if content_type != "application/json":
        raise ApiError(
            status_code=415,
            code="UNSUPPORTED_MEDIA_TYPE",
            message="Content-Type must be application/json",
        )

    now = utcnow()
    user = db.execute(select(User).where(User.username == payload.username)).scalar_one_or_none()

    if user is not None and user.locked_until is not None:
        if user.locked_until > now:
            raise ApiError(
                status_code=429,
                code="ACCOUNT_LOCKED",
                message="Account is temporarily locked due to repeated failed login attempts",
                details={"locked_until": user.locked_until.isoformat()},
            )
        user.locked_until = None
        user.failed_login_count = 0

    if user is None or not user.is_active or not verify_password(user.password_hash, payload.password):
        if user is not None and user.is_active:
            user.failed_login_count += 1
            if user.failed_login_count >= MAX_FAILED_LOGINS:
                user.locked_until = now + timedelta(minutes=LOCKOUT_MINUTES)
            user.updated_at = now
            db.commit()
        raise ApiError(
            status_code=401,
            code="INVALID_CREDENTIALS",
            message="Invalid username or password",
        )

    user.failed_login_count = 0
    user.locked_until = None
    user.updated_at = now

    raw_token = generate_session_token()
    session_row = UserSession(
        token_hash=hash_session_token(raw_token),
        user_id=user.id,
        expires_at=now + timedelta(seconds=SESSION_TTL_SECONDS),
        created_at=now,
    )
    db.add(session_row)
    record_audit(
        db,
        actor_id=user.id,
        action="auth.login",
        object_type="user",
        object_id=user.id,
    )
    db.commit()

    csrf_token = compute_csrf_token(raw_token, settings.session_secret)
    _set_session_cookie(response, raw_token, settings)
    return AuthSessionResponse(
        user=UserOut(id=user.id, username=user.username),
        csrf_token=csrf_token,
    )


@router.post("/logout", response_model=StatusOkResponse)
def logout(
    response: Response,
    auth: AuthContext = Depends(require_csrf),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings_dep),
) -> StatusOkResponse:
    now = utcnow()
    auth.session.revoked_at = now
    record_audit(
        db,
        actor_id=auth.user.id,
        action="auth.logout",
        object_type="session",
        object_id=auth.session.id,
    )
    db.commit()

    response.delete_cookie(
        key=SESSION_COOKIE_NAME,
        path="/",
        httponly=True,
        samesite="lax",
        secure=settings.is_production,
    )
    return StatusOkResponse(status="ok")


@router.get("/me", response_model=AuthSessionResponse)
def me(auth: AuthContext = Depends(get_auth_context)) -> AuthSessionResponse:
    return AuthSessionResponse(
        user=UserOut(id=auth.user.id, username=auth.user.username),
        csrf_token=auth.csrf_token,
    )


@router.post("/password", response_model=AuthSessionResponse)
def change_password(
    payload: PasswordChangeRequest,
    response: Response,
    auth: AuthContext = Depends(require_csrf),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings_dep),
) -> AuthSessionResponse:
    if not verify_password(auth.user.password_hash, payload.old_password):
        raise ApiError(
            status_code=401,
            code="INVALID_CREDENTIALS",
            message="Current password is incorrect",
        )

    now = utcnow()
    auth.user.password_hash = hash_password(payload.new_password)
    auth.user.updated_at = now

    # Revoke all existing active sessions for this user, then issue a fresh rotated session
    db.execute(
        update(UserSession)
        .where(UserSession.user_id == auth.user.id, UserSession.revoked_at.is_(None))
        .values(revoked_at=now)
    )

    new_raw_token = generate_session_token()
    new_session = UserSession(
        token_hash=hash_session_token(new_raw_token),
        user_id=auth.user.id,
        expires_at=now + timedelta(seconds=SESSION_TTL_SECONDS),
        created_at=now,
    )
    db.add(new_session)
    record_audit(
        db,
        actor_id=auth.user.id,
        action="auth.password_change",
        object_type="user",
        object_id=auth.user.id,
    )
    db.commit()

    new_csrf = compute_csrf_token(new_raw_token, settings.session_secret)
    _set_session_cookie(response, new_raw_token, settings)
    return AuthSessionResponse(
        user=UserOut(id=auth.user.id, username=auth.user.username),
        csrf_token=new_csrf,
    )
