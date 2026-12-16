"""Add fictional, editable assembly examples to the default hardware book as private drafts."""

from uuid import NAMESPACE_URL, uuid5

from sqlalchemy.orm import Session

from app.core.db import SessionLocal
from app.models import Course, Hardware
from app.routers.hardware import HardwareComponent, HardwareData, HardwareDesign, _new_item
from app.seed_hardware import BOOK_ID, SLUG


def _board(revised: bool) -> HardwareDesign:
    components = [
        # Reference, function, package, centre (percent), dimensions (mm), angle, label.
        ("U1", "主控", "chip", 50, 50, 8, 8, 1.1, 45, "MCU-B" if revised else "MCU-A"),
        ("U2", "惯性传感器", "sensor", 28, 42, 3, 3, 1, 0, "IMU"),
        ("U3", "存储器", "chip", 74, 56, 4, 5, 1.1, 90, "FLASH"),
        ("J1", "数据接口", "connector", 50, 10, 8, 5, 2.5, 0, "USB"),
        ("J2", "扩展接口", "connector", 10, 58, 10, 4, 2, 90, "UART"),
        ("J3", "扩展接口", "connector", 90, 42, 10, 4, 2, 270, "I²C"),
        ("D1", "状态灯", "led", 70, 23, 2.5, 1.5, 1, 0, "绿"),
        ("R1", "贴片电阻", "passive", 70, 30, 2, 1, 0.6, 0, "R"),
        ("C1", "电容", "capacitor", 30, 72, 3.5, 3.5, 3, 0, "C"),
        ("C2", "电容", "capacitor", 42, 77, 3.5, 3.5, 3, 0, "C"),
        ("J4", "扩展接口", "connector", 60, 91, 9, 4, 2, 180, "UART"),
    ]
    return HardwareDesign(
        kind="board", role="飞控板", voltage_min=4.5, voltage_max=5.5, current_a=0.6,
        weight_g=11 if revised else 12, width_mm=36, length_mm=36, height_mm=1.6,
        mount_mm=30, interfaces=["USB", "UART", "I²C"],
        components=[
            HardwareComponent(ref=ref, name=name, shape=shape, x=x, y=y, width_mm=w, length_mm=l,
                              height_mm=h, rotation=angle, value=value)
            for ref, name, shape, x, y, w, l, h, angle, value in components
        ],
    )


def _examples() -> list[tuple[str, HardwareDesign]]:
    return [
        ("飞控板 A1", _board(False)),
        ("电机 M1", HardwareDesign(
            kind="motor", role="电机", voltage_min=10, voltage_max=16, current_a=12,
            weight_g=30, width_mm=28, length_mm=28, height_mm=20, mount_mm=16, interfaces=["三相"],
        )),
        ("摄像头 C1", HardwareDesign(
            kind="camera", role="摄像头", voltage_min=4.5, voltage_max=5.5, current_a=0.3,
            weight_g=10, width_mm=19, length_mm=21, height_mm=19, mount_mm=16, interfaces=["USB"],
        )),
        ("飞控板 A2", _board(True)),
        ("电机 M2", HardwareDesign(
            kind="motor", role="电机", voltage_min=18, voltage_max=24, current_a=16,
            weight_g=42, width_mm=32, length_mm=32, height_mm=24, mount_mm=19, interfaces=["三相"],
        )),
    ]


def seed_assembly(db: Session) -> int:
    book = db.get(Course, BOOK_ID, with_for_update=True)
    if not book or book.deleted_at or book.template != "hardware" or book.slug != SLUG:
        return 0
    added = 0
    for order, (name, design) in enumerate(_examples(), 1):
        item_id = str(uuid5(NAMESPACE_URL, "drone-learning/assembly/" + name))
        # Include soft-deleted entries so user edits and deletions always survive another run.
        if db.get(Hardware, item_id):
            continue
        data = HardwareData(name=name, design=design, visual="image", sort_order=40 + order * 10,
                            subtitle="组装示例 · 虚拟参数",
                            description="仅供演示清单、模型和换件比对。型号与参数均为虚构，不能作为真实选型依据。")
        _new_item(db, BOOK_ID, data, item_id)
        added += 1
    db.commit()
    return added


if __name__ == "__main__":
    with SessionLocal() as session:
        print(f"新增 {seed_assembly(session)} 款组装示例草稿")
