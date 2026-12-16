"""Use the same examples as the template picker. Never overwrite an edited or removed book."""
import json
from pathlib import Path
from uuid import NAMESPACE_URL, uuid5

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.core.db import SessionLocal
from app.models import Course, Hardware
from app.routers.hardware import HardwareData, create_published_hardware

SLUG = "hardware-atlas"
BOOK_ID = str(uuid5(NAMESPACE_URL, "drone-learning/books/" + SLUG))
PRESETS = Path(__file__).resolve().parents[2] / "packages/ui/src/hardware.json"


def _preset_id(kind: str) -> str:
    return str(uuid5(NAMESPACE_URL, "drone-learning/hardware/" + kind))


def seed_hardware(db: Session) -> int:
    book = db.get(Course, BOOK_ID, with_for_update=True)
    if book is None:
        if db.scalar(select(Course.id).where(Course.slug == SLUG)):
            return 0
        db.add(Course(id=BOOK_ID, name="认识硬件", slug=SLUG, template="hardware", sort_order=5,
                      description="认识常用开发板和四旋翼无人机，旋转模型，对照部件、接口与参考资料。",
                      tags=["常用", "硬件", "嵌入式"]))
        db.flush()
    else:
        if book.deleted_at or book.template != "hardware" or book.slug != SLUG:
            return 0
        # The first release contained three boards. Only introduce the new model in those
        # atlases. Include unpublished and soft-deleted rows so re-seeding respects removals.
        existing = select(Hardware.id).where(Hardware.book_id == BOOK_ID, or_(
            Hardware.id == _preset_id("quadcopter"),
            Hardware.draft["visual"].as_string() == "quadcopter",
            Hardware.snapshot["visual"].as_string() == "quadcopter",
        ))
        if db.scalar(existing.limit(1)):
            return 0

    presets = json.loads(PRESETS.read_text(encoding="utf-8"))
    added = 0
    for order, (kind, data) in enumerate(presets.items(), 1):
        if book is not None and kind != "quadcopter":
            continue
        create_published_hardware(db, BOOK_ID, HardwareData(visual=kind, sort_order=order * 10, asset_id=None, **data),
                                  item_id=_preset_id(kind))
        added += 1
    db.commit()
    return added


if __name__ == "__main__":
    with SessionLocal() as session:
        print(f"新增 {seed_hardware(session)} 款硬件")
