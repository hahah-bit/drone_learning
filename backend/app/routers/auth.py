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
    GATEWAY_USER_ID,
    SESSION_COOKIE_NAME,
    AuthContext,
    find_auth_context,
    get_auth_context,
    get_db,
    get_or_create_gateway_user,
    get_settings_dep,
    require_csrf,
    validate_origin,
)
from app.models import User, UserSession
from app.schemas import (
    AdminSessionResponse,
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


def _session_payload(user: User, csrf_token: str) -> AuthSessionResponse:
    return AuthSessionResponse(
        user=UserOut(id=user.id, username=user.username),
        csrf_token=csrf_token,
    )


def _issue_session(db: Session, response: Response, settings: Settings, user: User) -> AuthSessionResponse:
    now = utcnow()
    raw_token = generate_session_token()
    db.add(UserSession(
        token_hash=hash_session_token(raw_token),
        user_id=user.id,
        expires_at=now + timedelta(seconds=SESSION_TTL_SECONDS),
        created_at=now,
    ))
    db.commit()
    _set_session_cookie(response, raw_token, settings)
    return _session_payload(user, compute_csrf_token(raw_token, settings.session_secret))


@router.post("/session", response_model=AdminSessionResponse)
def start_admin_session(
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings_dep),
) -> AdminSessionResponse:
    validate_origin(request, settings)
    auth = find_auth_context(request, db, settings)
    if auth is not None:
        session = _session_payload(auth.user, auth.csrf_token)
    elif settings.admin_auth_mode == "gateway":
        user = get_or_create_gateway_user(db)
        session = _issue_session(db, response, settings, user)
    else:
        session = None
    return AdminSessionResponse(mode=settings.admin_auth_mode, session=session)


def _require_password_mode(settings: Settings) -> None:
    if settings.admin_auth_mode != "password":
        raise ApiError(403, "PASSWORD_AUTH_DISABLED", "Password authentication is disabled")


@router.post("/login", response_model=AuthSessionResponse)
def login(
    payload: LoginRequest,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings_dep),
) -> AuthSessionResponse:
    _require_password_mode(settings)
    validate_origin(request, settings)

    content_type = request.headers.get("content-type", "").split(";", 1)[0].strip().lower()
    if content_type != "application/json":
        raise ApiError(
            status_code=415,
            code="UNSUPPORTED_MEDIA_TYPE",
            message="Content-Type must be application/json",
        )

    now = utcnow()
    user = db.scalar(select(User).where(User.username == payload.username, User.id != GATEWAY_USER_ID))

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

    record_audit(
        db,
        actor_id=user.id,
        action="auth.login",
        object_type="user",
        object_id=user.id,
    )
    return _issue_session(db, response, settings, user)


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
    return _session_payload(auth.user, auth.csrf_token)


@router.post("/password", response_model=AuthSessionResponse)
def change_password(
    payload: PasswordChangeRequest,
    response: Response,
    auth: AuthContext = Depends(require_csrf),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings_dep),
) -> AuthSessionResponse:
    _require_password_mode(settings)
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

    record_audit(
        db,
        actor_id=auth.user.id,
        action="auth.password_change",
        object_type="user",
        object_id=auth.user.id,
    )
    return _issue_session(db, response, settings, auth.user)
