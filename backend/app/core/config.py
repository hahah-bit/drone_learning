from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal, cast

AdminAuthMode = Literal["gateway", "password"]
DEFAULT_OPENAI_MODEL = "gpt-5.4-mini"


def _repo_root() -> Path:
    # backend/app/core/config.py -> repo root is 3 levels up
    return Path(__file__).resolve().parents[3]


def _parse_dotenv(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not path.is_file():
        return values
    try:
        content = path.read_text(encoding="utf-8")
    except OSError:
        return values
    for raw_line in content.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, val = line.split("=", 1)
        key = key.strip()
        val = val.strip()
        if len(val) >= 2 and ((val[0] == '"' and val[-1] == '"') or (val[0] == "'" and val[-1] == "'")):
            val = val[1:-1]
        if key:
            values[key] = val
    return values


def _env_get(key: str, default: str, dotenv_values: dict[str, str]) -> str:
    if key in os.environ:
        return os.environ[key]
    if key in dotenv_values:
        return dotenv_values[key]
    return default


def _env_int(key: str, default: int, dotenv_values: dict[str, str]) -> int:
    raw = _env_get(key, str(default), dotenv_values).strip()
    if not raw:
        return default
    return int(raw)


def _env_bool(key: str, default: bool, dotenv_values: dict[str, str]) -> bool:
    raw = _env_get(key, "true" if default else "false", dotenv_values).strip().lower()
    if raw in {"1", "true", "yes", "on"}:
        return True
    if raw in {"0", "false", "no", "off"}:
        return False
    return default


@dataclass(frozen=True)
class Settings:
    app_env: str
    public_base_url: str
    internal_api_url: str
    database_url: str
    session_secret: str
    bootstrap_admin_1_username: str
    bootstrap_admin_1_password: str
    bootstrap_admin_2_username: str
    bootstrap_admin_2_password: str
    media_root: str
    max_image_bytes: int
    max_video_bytes: int
    max_attachment_bytes: int
    collector_enabled: bool
    collector_timezone: str
    github_token: str
    log_level: str
    admin_auth_mode: AdminAuthMode = "gateway"
    deepseek_api_key: str = field(default="", repr=False)
    deepseek_model: str = "deepseek-flash"
    openai_api_key: str = field(default="", repr=False)
    openai_model: str = DEFAULT_OPENAI_MODEL
    sag_web_hosts: str = ""

    @property
    def is_production(self) -> bool:
        return self.app_env.lower() == "production"

    @property
    def allowed_origins(self) -> set[str]:
        origins: set[str] = set()
        if self.public_base_url:
            origins.add(self.public_base_url.rstrip("/"))
        if not self.is_production:
            origins.update(
                {
                    "http://localhost:3000",
                    "http://localhost:5173",
                    "http://127.0.0.1:3000",
                    "http://127.0.0.1:5173",
                }
            )
        return origins

    @classmethod
    def from_env(cls, env_file: Path | None = None, load_dotenv: bool | None = None) -> "Settings":
        app_env_env = os.environ.get("APP_ENV", "").strip().lower()
        if load_dotenv is None:
            load_dotenv = app_env_env != "test"
        dotenv_values: dict[str, str] = {}
        if load_dotenv:
            target = env_file if env_file is not None else (_repo_root() / ".env")
            dotenv_values = _parse_dotenv(target)

        admin_auth_mode = _env_get("ADMIN_AUTH_MODE", "gateway", dotenv_values).strip().lower()
        if admin_auth_mode not in {"gateway", "password"}:
            raise ValueError("ADMIN_AUTH_MODE must be gateway or password")

        return cls(
            app_env=_env_get("APP_ENV", "development", dotenv_values),
            public_base_url=_env_get("PUBLIC_BASE_URL", "http://localhost:3000", dotenv_values),
            internal_api_url=_env_get("INTERNAL_API_URL", "http://localhost:8000", dotenv_values),
            database_url=_env_get("DATABASE_URL", "sqlite:///./drone_learning.db", dotenv_values),
            session_secret=_env_get("SESSION_SECRET", "dev-insecure-session-secret-change-me", dotenv_values),
            bootstrap_admin_1_username=_env_get("BOOTSTRAP_ADMIN_1_USERNAME", "fanbailiangdamowang", dotenv_values),
            bootstrap_admin_1_password=_env_get("BOOTSTRAP_ADMIN_1_PASSWORD", "", dotenv_values),
            bootstrap_admin_2_username=_env_get("BOOTSTRAP_ADMIN_2_USERNAME", "wangboxiaodidi", dotenv_values),
            bootstrap_admin_2_password=_env_get("BOOTSTRAP_ADMIN_2_PASSWORD", "", dotenv_values),
            media_root=_env_get("MEDIA_ROOT", "./media", dotenv_values),
            max_image_bytes=_env_int("MAX_IMAGE_BYTES", 10_485_760, dotenv_values),
            max_video_bytes=_env_int("MAX_VIDEO_BYTES", 104_857_600, dotenv_values),
            max_attachment_bytes=_env_int("MAX_ATTACHMENT_BYTES", 20_971_520, dotenv_values),
            collector_enabled=_env_bool("COLLECTOR_ENABLED", True, dotenv_values),
            collector_timezone=_env_get("COLLECTOR_TIMEZONE", "Asia/Shanghai", dotenv_values),
            github_token=_env_get("GITHUB_TOKEN", "", dotenv_values),
            log_level=_env_get("LOG_LEVEL", "INFO", dotenv_values),
            admin_auth_mode=cast(AdminAuthMode, admin_auth_mode),
            deepseek_api_key=_env_get("DEEPSEEK_API_KEY", "", dotenv_values).strip(),
            deepseek_model=_env_get("DEEPSEEK_MODEL", "", dotenv_values).strip() or "deepseek-flash",
            openai_api_key=_env_get("OPENAI_API_KEY", "", dotenv_values).strip(),
            openai_model=_env_get("OPENAI_MODEL", "", dotenv_values).strip() or DEFAULT_OPENAI_MODEL,
            sag_web_hosts=_env_get("SAG_WEB_HOSTS", "", dotenv_values),
        )


def get_settings() -> Settings:
    return Settings.from_env()
