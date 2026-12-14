from __future__ import annotations

from typing import Any

from sqlalchemy.orm import Session

from app.core.db import utcnow
from app.models import AuditEvent


def record_audit(
    db: Session,
    *,
    actor_id: str | None,
    action: str,
    object_type: str,
    object_id: str,
    changes: dict[str, Any] | None = None,
) -> AuditEvent:
    event = AuditEvent(
        actor_id=actor_id,
        action=action,
        object_type=object_type,
        object_id=object_id,
        changes=changes or {},
        created_at=utcnow(),
    )
    db.add(event)
    return event
