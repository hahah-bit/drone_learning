from __future__ import annotations

from collections.abc import Generator
from dataclasses import dataclass

from fastapi import Depends, Request
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, joinedload

from app.core.config import Settings, get_settings
from app.core.db import SessionLocal, utcnow
from app.core.errors import ApiError
from app.core.security import compute_csrf_token, hash_session_token, verify_csrf_token
from app.models import User, UserSession

SESSION_COOKIE_NAME = "session"
GATEWAY_USER_ID = "826bc872-e285-47ee-97d4-a23cf42a2f3d"
GATEWAY_USERNAME = "gateway-admin"


@dataclass
class AuthContext:
    user: User
    session: UserSession
    raw_token: str
    csrf_token: str


def get_settings_dep(request: Request) -> Settings:
    settings = getattr(request.app.state, "settings", None)
    if settings is not None:
        return settings
    return get_settings()


def get_db(request: Request) -> Generator[Session, None, None]:
    session_factory = getattr(request.app.state, "session_factory", None) or SessionLocal
    db = session_factory()
    try:
        yield db
    finally:
        db.close()


def validate_origin(request: Request, settings: Settings) -> None:
    origin = request.headers.get("origin")
    if not origin:
        return
    normalized = origin.strip().rstrip("/")
    if normalized not in settings.allowed_origins:
        raise ApiError(
            status_code=403,
            code="INVALID_ORIGIN",
            message="Origin is not in the allowed list",
        )


def find_auth_context(request: Request, db: Session, settings: Settings) -> AuthContext | None:
    raw_token = request.cookies.get(SESSION_COOKIE_NAME)
    if not raw_token:
        return None

    token_hash = hash_session_token(raw_token)
    now = utcnow()
    stmt = (
        select(UserSession)
        .options(joinedload(UserSession.user))
        .where(UserSession.token_hash == token_hash)
    )
    user_session = db.execute(stmt).scalar_one_or_none()
    if (
        user_session is None
        or user_session.revoked_at is not None
        or user_session.expires_at <= now
        or user_session.user is None
        or not user_session.user.is_active
        or (user_session.user_id == GATEWAY_USER_ID) != (settings.admin_auth_mode == "gateway")
    ):
        return None

    csrf_token = compute_csrf_token(raw_token, settings.session_secret)
    return AuthContext(
        user=user_session.user,
        session=user_session,
        raw_token=raw_token,
        csrf_token=csrf_token,
    )


def get_auth_context(
    request: Request,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings_dep),
) -> AuthContext:
    auth = find_auth_context(request, db, settings)
    if auth is None:
        raise ApiError(401, "UNAUTHORIZED", "Session is missing, invalid or expired")
    return auth


def get_or_create_gateway_user(db: Session) -> User:
    existing = db.get(User, GATEWAY_USER_ID)
    if existing is not None:
        return existing

    try:
        with db.begin_nested():
            user = User(
                id=GATEWAY_USER_ID,
                username=GATEWAY_USERNAME,
                password_hash="!",
                is_active=True,
            )
            db.add(user)
            db.flush()
    except IntegrityError:
        existing = db.get(User, GATEWAY_USER_ID)
        if existing is None:
            raise
        return existing
    return user


def get_current_user(auth: AuthContext = Depends(get_auth_context)) -> User:
    return auth.user


def require_csrf(
    request: Request,
    auth: AuthContext = Depends(get_auth_context),
    settings: Settings = Depends(get_settings_dep),
) -> AuthContext:
    validate_origin(request, settings)
    provided = request.headers.get("x-csrf-token", "")
    if not verify_csrf_token(provided, auth.raw_token, settings.session_secret):
        raise ApiError(
            status_code=403,
            code="INVALID_CSRF_TOKEN",
            message="Missing or invalid X-CSRF-Token",
        )
    return auth
