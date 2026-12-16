"""Reuse courses as tagged books, preserving all document and chapter identities."""
from datetime import datetime, timezone
from uuid import uuid4

import sqlalchemy as sa
from alembic import op

revision = "0004_books"
down_revision = "0003_sag2"
branch_labels = None
depends_on = None

# Keep the migration independent of future changes to the demo catalog.
OLD_NAME = "无人机从 0 到 1"
OLD_DESCRIPTION = "从零开始认识无人机、完成硬件组装、配置飞控与固件、仿真调试到安全飞行测试的完整教程。"
BOOKS = (
    ("drone-from-zero", "认识无人机", "结构、原理与选型",
     "从四旋翼的结构与飞行原理入手，了解不同部件如何协同工作。", ["入门基础", "硬件"]),
    ("drone-hardware", "硬件组装", "机架、动力与电源",
     "认识机架与动力系统，结合整机组装笔记理解各部件之间的关系。", ["硬件", "实践"]),
    ("drone-firmware", "飞控与固件", "PX4 与地面站",
     "了解 PX4 固件与地面站的关系，查阅配置说明和问题记录。", ["PX4", "硬件"]),
    ("drone-simulation", "仿真与调试", "Gazebo 仿真环境",
     "在虚拟环境中学习 PX4 仿真、调试与日志分析。", ["PX4", "仿真"]),
    ("drone-flight", "飞行测试", "检查单与测试记录",
     "查阅测试前的检查单与飞行记录，了解常见问题和复盘方法。", ["实践", "安全"]),
)


def _split_default_course(bind: sa.Connection, metadata: sa.MetaData) -> None:
    courses = sa.Table("courses", metadata, autoload_with=bind)
    legacy = bind.execute(sa.select(courses).where(
        courses.c.slug == BOOKS[0][0], courses.c.name == OLD_NAME, courses.c.description == OLD_DESCRIPTION,
    )).one_or_none()
    if legacy is None or bind.scalar(sa.select(courses.c.id).where(
        courses.c.slug.in_([slug for slug, *_ in BOOKS[1:]])
    )):
        return

    chapters = sa.Table("chapters", metadata, autoload_with=bind)
    rows = bind.execute(sa.select(chapters).where(chapters.c.course_id == legacy.id)).all()
    roots = [row for row in rows if row.parent_id is None and row.deleted_at is None]
    by_title = {row.title: row for row in roots}
    # An edited top-level structure is an intentional choice, not a migration template.
    if len(roots) != len(BOOKS) or set(by_title) != {book[1] for book in BOOKS}:
        return
    children: dict[str, list[str]] = {}
    for row in rows:
        if row.parent_id:
            children.setdefault(row.parent_id, []).append(row.id)

    now = datetime.now(timezone.utc)
    for slug, title, chapter_name, description, tags in BOOKS:
        root = by_title[title]
        values = dict(name=title, description=description, visible=legacy.visible, sort_order=root.sort_order,
                      tags=["从 0 到 1 无人机", *tags], updated_at=now)
        if slug == legacy.slug:
            book_id = legacy.id
            bind.execute(courses.update().where(courses.c.id == book_id).values(version=legacy.version + 1, **values))
        else:
            book_id = str(uuid4())
            bind.execute(courses.insert().values(id=book_id, slug=slug, version=1, created_at=now, **values))
        # Reassign the entire branch. Its visibility still depends on the unchanged flags of all ancestors.
        moving = [root.id]
        for cid in moving:
            moving.extend(children.get(cid, []))
        bind.execute(chapters.update().where(chapters.c.id.in_(moving)).values(
            course_id=book_id, version=chapters.c.version + 1, updated_at=now,
        ))
        bind.execute(chapters.update().where(chapters.c.id == root.id).values(title=chapter_name))


def upgrade() -> None:
    bind = op.get_bind()
    # 0001 creates the current metadata on new installations.
    existing = {column["name"] for column in sa.inspect(bind).get_columns("courses")}
    if "tags" not in existing:
        op.add_column("courses", sa.Column("tags", sa.JSON(), nullable=False, server_default=sa.text("'[]'")))
    if "sort_order" not in existing:
        op.add_column("courses", sa.Column("sort_order", sa.Integer(), nullable=False, server_default=sa.text("0")))
    if "deleted_at" not in existing:
        op.add_column("courses", sa.Column("deleted_at", sa.DateTime(timezone=True)))
    metadata = sa.MetaData()
    _split_default_course(bind, metadata)
    settings = sa.Table("site_settings", metadata, autoload_with=bind)
    default = settings.c.id == "default"
    bind.execute(settings.update().where(default, settings.c.site_name == OLD_NAME).values(site_name="学习书架"))
    bind.execute(settings.update().where(
        default, settings.c.site_description.in_([OLD_DESCRIPTION, "无人机从 0 到 1 教程与资源知识库"]),
    ).values(site_description="按主题浏览书籍、教程与实践记录。"))


def downgrade() -> None:
    # Earlier releases can read multiple courses. Merging them could lose edits or expose hidden chapters.
    op.drop_column("courses", "deleted_at")
    op.drop_column("courses", "sort_order")
    op.drop_column("courses", "tags")
