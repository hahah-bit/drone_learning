"""Import the selected educational kit guides and developer posts into the local library."""

from __future__ import annotations

from dataclasses import dataclass

import httpx
from bs4 import BeautifulSoup
from sqlalchemy import select

from app.core.db import SessionLocal
from app.sag_models import SagSource
from app.services.sag2 import add_text_source


@dataclass(frozen=True)
class Reading:
    title: str
    url: str
    introduction: str


READINGS = (
    Reading(
        "乐鑫 ESP-Drone 教育四旋翼入门",
        "https://docs.espressif.com/projects/espressif-esp-drone/zh-cn/latest/gettingstarted.html",
        "ESP-Drone 采用主控板和扩展板的模块化设计。主控板承载基础传感器，扩展板可以增加气压或光流等传感器。文中还介绍了 ESP-IDF、Crazyflie 和手机端工具。",
    ),
    Reading(
        "乐鑫 ESP-Drone 硬件参考",
        "https://docs.espressif.com/projects/espressif-esp-drone/zh-cn/latest/hardware.html",
        "按开发板型号查找 ESP-Drone 的主控板、传感器、扩展接口和模块说明。先核对实物版本，再阅读对应的硬件资料。",
    ),
    Reading(
        "Bitcraze 教程 · Crazyflie 2.x 微型四旋翼组装",
        "https://www.bitcraze.io/documentation/tutorials/getting-started-with-crazyflie-2-x/",
        "这份手搓无人机教程介绍 Crazyflie 2.x 套件开箱、部件识别、自检与组装，涉及电机固定座、线材和螺旋桨。英文小节可以与原站插图对照阅读。",
    ),
    Reading(
        "Bitcraze 教程 · Crazyflie 2.1 无刷版装配",
        "https://www.bitcraze.io/documentation/tutorials/getting-started-with-crazyflie-brushless/",
        "无刷版组装教程分别介绍电机、螺旋桨、保护罩或起落脚、泡棉垫和扩展针脚。部件与有刷版存在差别，按套件型号查阅对应图例。",
    ),
    Reading(
        "Bitcraze 开发博客 · 为什么设计可拆卸的桨叶保护罩",
        "https://www.bitcraze.io/2024/05/the-crazyflie-2-1-brushless-is-getting-optional-propeller-guards/",
        "作者讨论了微型无人机桨叶保护罩的设计取舍。保护罩增加重量，也会干扰气流。新增质量离中心较远，会增大转动惯量。团队用卡扣让保护罩与起落脚可以替换。",
    ),
    Reading(
        "Bitcraze 开发博客 · Crazyflie 2.1+ 的设计变化",
        "https://www.bitcraze.io/2024/08/introducing-the-new-crazyflie-2-1/",
        "这篇开发博客记录 Crazyflie 2.1+ 的版本变化与设计考虑，适合比较微型四旋翼的硬件代际，了解不同套件的演进。",
    ),
)


def download(client: httpx.Client, reading: Reading) -> str:
    response = client.get(reading.url)
    response.raise_for_status()
    article = BeautifulSoup(response.content, "html.parser").select_one(
        ".rst-content .document, .tutorial-content, article .entry-content"
    )
    if not article:
        raise ValueError("找不到原文")
    for tag in article.select("script, style, nav, .headerlink, .toctree-wrapper"):
        tag.decompose()
    parts = []
    for tag in article.select("h2, h3, h4, p, li, tr"):
        if tag.find(["p", "li", "tr"]):
            continue
        text = " ".join(tag.stripped_strings)
        if not text or "PASSWORD" in text.upper():
            continue
        if tag.name.startswith("h"):
            text = "#" * int(tag.name[1]) + " " + text
        parts.append(text)
    body = "\n\n".join(parts)
    if len(body) < 350:
        raise ValueError("原文缺失，跳过入库")
    return f"# 中文导读\n\n{reading.introduction}\n\n# 原文\n\n{body}"


def main() -> int:
    failed = 0
    with httpx.Client(timeout=20, follow_redirects=True) as client, SessionLocal() as db:
        for reading in READINGS:
            if db.scalar(select(SagSource.id).where(SagSource.url == reading.url)):
                print(f"已存在  {reading.title}")
                continue
            try:
                content = download(client, reading)
                source = add_text_source(db, title=reading.title, url=reading.url, content=content)
                db.commit()
                print(f"已导入  {source.chunk_count} 个片段  {source.title}")
            except (ValueError, httpx.HTTPError) as exc:
                db.rollback()
                print(f"导入失败  {reading.title}  {exc}")
                failed += 1
    return int(failed > 0)


if __name__ == "__main__":
    raise SystemExit(main())
