"""Use the same examples as the template picker. Never overwrite an edited or removed book."""
import json
from pathlib import Path
from uuid import NAMESPACE_URL, uuid5

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.core.db import SessionLocal
from app.models import Course
from app.routers.hardware import HardwareData, create_published_hardware

SLUG = "hardware-atlas"
BOOK_ID = str(uuid5(NAMESPACE_URL, "drone-learning/books/" + SLUG))
PRESETS = Path(__file__).resolve().parents[2] / "packages/ui/src/hardware.json"


def seed_hardware(db: Session) -> int:
    if db.scalar(select(Course.id).where(or_(Course.id == BOOK_ID, Course.slug == SLUG))):
        return 0
    boards = json.loads(PRESETS.read_text(encoding="utf-8"))
    db.add(Course(id=BOOK_ID, name="认识硬件", slug=SLUG, template="hardware", sort_order=5,
                  description="从实物布局认识常用开发板，对照部件、引脚和接口，查阅规格与原厂资料。",
                  tags=["常用", "硬件", "嵌入式"]))
    db.flush()
    for order, (kind, data) in enumerate(boards.items(), 1):
        create_published_hardware(db, BOOK_ID, HardwareData(visual=kind, sort_order=order * 10, asset_id=None, **data),
                                  item_id=str(uuid5(NAMESPACE_URL, "drone-learning/hardware/" + kind)))
    db.commit()
    return len(boards)


if __name__ == "__main__":
    with SessionLocal() as session:
        print(f"新增 {seed_hardware(session)} 款硬件")
