"""Import selected educational guides, developer posts and annotated PDF passages."""

from __future__ import annotations

import hashlib
import re
import unicodedata
from dataclasses import dataclass

import httpx
from bs4 import BeautifulSoup
from sqlalchemy import select

from app.core.db import SessionLocal
from app.core.errors import ApiError
from app.sag_models import SagSource
from app.services.sag2 import CHUNK_SIZE, MAX_FILE_BYTES, add_text_source, file_to_text


@dataclass(frozen=True)
class Reading:
    title: str
    url: str
    introduction: str


@dataclass(frozen=True)
class Passage:
    page: int
    topic: str
    note: str
    start: str
    end: str


@dataclass(frozen=True)
class Book(Reading):
    sha256: str
    credit: str
    passages: tuple[Passage, ...]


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


CC_BY = "原文采用 CC BY 4.0 许可 https://creativecommons.org/licenses/by/4.0/ 。本库节选正文、整理排版并另写中文导读。"

# Pin each edition. Page numbers below count from the first physical PDF page,
# including covers and blank pages, so a reader can navigate directly to the evidence.
BOOKS = (
    Book(
        "从零准备教育四旋翼 · 3D 打印开源无人机入门（Chatzopoulos 等，2025）",
        "https://mdpi-res.com/d_attachment/drones/drones-09-00797/article_deploy/drones-09-00797.pdf",
        "从零开始组装一架教学无人机，先确定要学的是结构、传感器还是编程，再定预算，选有配套教程和仿真工具的方案（第 9 页）。"
        "按同一方案的材料清单准备机架、主控板、四组电机和螺旋桨、电调、电池与电池座、线材和操控装置（第 14 页）。"
        "入门实验先在电脑上仿真，再在带固定底座的教学环境验证传感器读数和控制逻辑（第 19 页）。",
        "67ce1ab9f46e8ee54da8edf38a3c00354ccbc0268c6fd7560ba895987a27e01d",
        "A. Chatzopoulos, A. Kantaros, P. Zacharia, T. Ganetsos, M. Papoutsidakis (2025). "
        "A 3D-Printed, Open-Source, Low-Cost Drone Platform for Mechatronics and STEM Education in an Academic Context. "
        "Drones 9(11), 797. https://doi.org/10.3390/drones9110797\n" + CC_BY,
        (
            Passage(
                9, "设计目标与安全",
                "自制教育无人机的第一步是写明用途和预算。该课程希望学生能自行打印和替换模块，"
                "还要求有配套教案、免费或开源的仿真软件和安全的实验条件。这些要求会影响机型和部件选择。",
                "The proposed educational drone was designed", "to be safe.",
            ),
            Passage(
                14, "表 2 · 组装前的材料清单",
                "表 2 按两种方案分别列出零件、数量、单价和小计。以 Arduino 方案为例，"
                "需要一块主控板、四组无刷电机和桨、四个电子调速器（电调 ESC）、两个双轴摇杆、电池和电池座等。"
                "核算预算时应逐项乘以数量。表中价格与规格只对应文中的样机。",
                "Table 2. Bill of materials", "0.10€ 0.10€",
            ),
            Passage(
                19, "仿真与实物实验的顺序",
                "课程先让学生在 Tinkercad 仿真中验证程序，再做实物实验，学习读取惯性测量单元（IMU）、"
                "观察姿态和管理电池。大部分实验把机体固定在底座上，减少意外移动的风险。",
                "First, they test", "maximize the experiment’s testing time.",
            ),
        ),
    ),
    Book(
        "NASA 学生手册 · 四旋翼背后的科学（2020）",
        "https://www.nasa.gov/wp-content/uploads/2020/05/aam-science-behind-quadcopters-student-guide_1.pdf",
        "四旋翼为什么能飞、悬停又不自转？NASA 的学生手册从牛顿第三定律讲起（第 4 页），"
        "再用升力和重力解释悬停与平移（第 5 页），最后用两对反向旋转的螺旋桨说明扭矩平衡（第 6 页）。",
        "a53a672caa71055f0da9f9efc67772fff63e89d74000142447312a84f5212464",
        "NASA, Advanced Air Mobility: The Science Behind Quadcopters, Student Guide (2020). "
        "美国航天局教育材料，仅摘录教学文字并另写中文笔记。来源及使用说明见 "
        "https://www.nasa.gov/stem-content/the-science-behind-quadcopters/ 和 "
        "https://www.nasa.gov/nasa-brand-center/images-and-media/ 。",
        (
            Passage(
                4, "牛顿第三定律与升力",
                "螺旋桨把空气向下推，空气同时给机体向上的反作用力。这个力大于重力时，静止的四旋翼就会开始上升。",
                "Newton’s third law of motion states", "the quadcopter begins to move up.",
            ),
            Passage(
                5, "悬停与水平移动",
                "静止悬停时，向上的升力与向下的重力大小相等。机身倾斜后，升力出现水平分量，"
                "所以四旋翼可以前后或左右平移。此时只有竖直分量抵消重力。",
                "When the force of lift acts", "forward and backward.",
            ),
            Passage(
                6, "顺时针与逆时针旋转的螺旋桨",
                "每个旋翼都会对机身产生反扭矩。两只桨顺时针、另两只逆时针旋转，在两组扭矩大小相等时相互抵消，"
                "避免机体持续自转。扭矩不再平衡时机头方向会改变，这种转动叫偏航。",
                "Torque also affects", "rotational movement for the quadcopter.",
            ),
        ),
    ),
    Book(
        "开源飞控与仿真入门 · PX4、ArduPilot 和 Gazebo（Aliane，2024）",
        "https://mdpi-res.com/d_attachment/electronics/electronics-13-04785/article_deploy/electronics-13-04785.pdf",
        "挑选飞控时，先分清硬件和固件。Pixhawk 是飞控硬件系列，PX4 和 ArduPilot 是可选的开源飞控软件，"
        "具体要看板型兼容性（第 5 页）。没有实物也可以用 SITL 在电脑上仿真。"
        "HITL 则把真实飞控接入仿真，Gazebo 可以生成虚拟场景和传感器数据（第 9–10 页）。",
        "23a34e33270eb47ea81054c8a75d71531e148b29ba5188eda3442d3d8ac2a826",
        "Nourdine Aliane (2024). A Survey of Open-Source UAV Autopilots. Electronics 13(23), 4785. "
        "https://doi.org/10.3390/electronics13234785\n" + CC_BY,
        (
            Passage(
                5, "表 3 · Pixhawk 硬件与飞控固件",
                "Pixhawk 与 PX4 有什么区别？Pixhawk 是硬件，PX4 是固件。表 3 列出部分 Pixhawk 和 CUAV 板型，"
                "同一硬件系列可以支持 PX4 或 ArduPilot。具体型号及固件版本仍应查阅对应项目的兼容性说明。",
                "Table 3. Hardware compatibility", "High-End UAV, Industrial",
            ),
            Passage(
                9, "SITL 软件在环仿真",
                "SITL 是软件在环仿真。飞控固件和虚拟飞行器都可以运行在同一台电脑上，"
                "也能分开运行。PX4 和 ArduPilot 的仿真环境可以使用 MAVLink 通信。",
                "In the SITL context", "PX4 ecosystems.",
            ),
            Passage(
                10, "HITL 硬件在环仿真",
                "SITL 和 HITL 的主要区别是飞控代码运行在哪里。前者运行在电脑上，后者运行在真实飞控板上，"
                "由测试台或仿真环境提供反馈。这样能在受控环境中验证硬件运行代码时的表现（原文跨第 9–10 页）。",
                "HITL simulations provide", "safe testing environment.",
            ),
            Passage(
                10, "Gazebo 模拟器能做什么",
                "Gazebo 是三维机器人模拟器。可以构建虚拟环境，模拟相机、激光雷达和声呐等传感器，"
                "也能在同一场景中模拟多台设备，并与 ROS 集成。",
                "This simulator was originally designed", "provides cloud connectivity.",
            ),
        ),
    ),
    Book(
        "无人机野外实习 · 飞行日志、设备清点与检查单（Cromwell 等，2021）",
        "https://mdpi-res.com/d_attachment/forests/forests-12-00957/article_deploy/forests-12-00957.pdf",
        "林业测绘团队用三类记录减少遗漏。飞行日志保存每次作业的现场信息，设备清点表帮助发现运输损坏或遗失，"
        "飞行前后检查单让不同人员按相同步骤复核同一机型和传感器（第 16 页，第 5.2 至 5.4 节）。",
        "882a81d22aba974b5b8ecf76ce0b4ef2c0ba6641f2161c0b996e41ced7d8a595",
        "C. Cromwell, J. Giampaolo, J. Hupy, Z. Miller, A. Chandrasekaran (2021). "
        "A Systematic Review of Best Practices for UAS Data Collection in Forestry-Related Applications. "
        "Forests 12(7), 957. https://doi.org/10.3390/f12070957\n" + CC_BY,
        (
            Passage(
                16, "现场飞行日志怎么写",
                "一份可复盘的飞行日志应记录时间地点等基本信息、周边环境和地形、机组成员、设备、天气、"
                "已完成的任务、遇到的问题和操作失误。保留异常发生时的条件，便于下一次对照。",
                "Field notes can include", "mistakes that may have occurred.",
            ),
            Passage(
                16, "五个设备检查时间点",
                "设备清点分五次，分别在出发前、抵达现场后、两次飞行之间、离开现场装箱前和返回后。"
                "检查数量和损伤，能发现运输、装卸或振动造成的异常。",
                "1. Before leaving dispatch", "Upon returning to the dispatch area",
            ),
            Passage(
                16, "飞行前后检查单与版本管理",
                "每种机型和搭载的传感器都应有对应的飞行前后检查单。同一团队使用统一版本，"
                "修改时记录变更原因并同步给所有成员，旧版留档且明确标出当前版本。",
                "One standardized pre- and post-flight checklist", "justify these changes.",
            ),
        ),
    ),
    Book(
        "FAA 小型民用无人机手册 · 飞行前检查和记录（AC 107-2A，2021）",
        "https://www.faa.gov/documentlibrary/media/advisory_circular/ac_107-2a.pdf",
        "首飞前先评估场地、天气、空域限制和人员分工（附录 E，第 101 页），再核对机体、操控链路、"
        "定位和电量（第 43 页）。检查与部件变更留存日志（第 44 页）。这份美国指南仅作检查单范例，"
        "实际飞行须遵守所在地规定及设备厂商要求。",
        "9787897fb128e26a737b2d429cca57b83a81cfe2f0019a852f72111ee0b559d5",
        "Federal Aviation Administration (2021). Advisory Circular 107-2A, Small Unmanned Aircraft System "
        "(Small UAS). 美国联邦航空局公开出版物，仅整理教学用检查项并另写中文释义。"
        "https://www.usa.gov/government-copyright",
        (
            Passage(
                101, "附录 E · 首飞前的场地和人员准备",
                "先确认当地天气、空域要求和飞行限制，再检查周围人员、财物及地面危险。"
                "向参与者说明飞行目的、潜在风险、应急预案和各自职责。美国示例不替代当地法规。",
                "Operating Environment:", "Crewmember Roles and Responsibilities",
            ),
            Passage(
                43, "第 7 章 · 设备检查和定位状态",
                "按厂商检查单确认机架、动力部件和相机固定情况，核实操控链路以及飞机和控制端的电量。"
                "依赖 GPS 定位的设备需满足厂商给出的定位要求，不能给所有型号套用同一个卫星数量。",
                "Check that any equipment", "adequate power supply for the intended operation",
            ),
            Passage(
                44, "第 7 章 · 设备履历与维护日志",
                "维护日志可以用纸质或电子表格。记录部件名称、累计使用时间、定期检查结果和更换、维修或改动内容。"
                "使用时间和历史记录有助于安排后续检查。",
                "Benefits of Recordkeeping.", "documenting the history of the small UAS.",
            ),
        ),
    ),
)

def _download_book(client: httpx.Client, book: Book) -> str:
    with client.stream("GET", book.url) as response:
        response.raise_for_status()
        data = bytearray()
        for block in response.iter_bytes(chunk_size=64 * 1024):
            if len(data) + len(block) > MAX_FILE_BYTES:
                raise ValueError("PDF 超过导入大小上限")
            data.extend(block)
    if hashlib.sha256(data).hexdigest() != book.sha256:
        raise ValueError("PDF 版本已变化，请重新核对授权、导读和页码")

    # Reuse the same extractor and page numbering as administrator uploads.
    text = file_to_text("reading.pdf", bytes(data))
    sections = re.split(r"(?m)^# 第 (\d+) 页\n", text)
    pages = dict(zip(sections[1::2], sections[2::2]))
    parts = ["# 中文导读", book.introduction]
    for passage in book.passages:
        raw = unicodedata.normalize("NFKC", pages.get(str(passage.page), ""))
        raw = re.sub(r"(?<=[a-z])-\s*\n\s*(?=[a-z])", "", raw)
        page = " ".join(raw.split())
        try:
            start = page.index(passage.start)
            end = page.index(passage.end, start) + len(passage.end)
        except ValueError as exc:
            raise ValueError(f"第 {passage.page} 页原文与导读不符") from exc
        body = f"{passage.note}\n\n原文节选：{page[start:end]}"
        if len(body) > CHUNK_SIZE:
            raise ValueError(f"第 {passage.page} 页节选过长")
        parts.extend((f"# 第 {passage.page} 页 · {passage.topic}", body))
    return "\n\n".join([*parts, "# 出处与授权", book.credit])


def download(client: httpx.Client, reading: Reading) -> str:
    if isinstance(reading, Book):
        return _download_book(client, reading)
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
        for reading in (*READINGS, *BOOKS):
            if db.scalar(select(SagSource.id).where(SagSource.url == reading.url)):
                print(f"已存在  {reading.title}")
                continue
            try:
                content = download(client, reading)
                source = add_text_source(
                    db, title=reading.title, url=reading.url, content=content,
                    kind="file" if isinstance(reading, Book) else "text",
                )
                db.commit()
                print(f"已导入  {source.chunk_count} 个片段  {source.title}")
            except (ValueError, httpx.HTTPError, ApiError) as exc:
                db.rollback()
                print(f"导入失败  {reading.title}  {exc}")
                failed += 1
    return int(failed > 0)


if __name__ == "__main__":
    raise SystemExit(main())
