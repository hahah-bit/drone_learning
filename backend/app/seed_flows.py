"""Install the editable example once, without overwriting any subsequent edits or removals."""
from uuid import NAMESPACE_URL, uuid5

from sqlalchemy.orm import Session

from app.core.db import SessionLocal
from app.models import Flow
from app.routers.flows import FlowContent, create_published_flow

CHECK_CODE = """from math import pi, hypot, log10

R, C = 1_000, 100e-9  # Ω, F
fc = 1 / (2 * pi * R * C)
for f in (100, fc, 10_000):
    gain_db = -20 * log10(hypot(1, f / fc))
    print(f"{f:8.2f} Hz  {gain_db:6.2f} dB")"""

PCB = {
    "title": "飞控 PCB 设计",
    "summary": "从一块板上的元器件出发，记录一个模拟采集通道的设计与验证。最终交付的是可交互的板卡示意和一组可复算的滤波结果。",
    "cover": "pcb",
    "sections": [
        {
            "title": "把问题放回板上",
            "body": "想保留 **100 Hz** 的变化，同时让 **10 kHz** 的干扰变小，最简单的一阶滤波电路够用吗？先把问题缩小到一个输入通道。",
            "model": "pcb",
        },
        {
            "title": "对照实物读懂布局", "depth": 2,
            "body": "在这张实物照片里，先找有引脚的大芯片和板边的连接器，再对照上方模型，观察芯片、接口和安装孔之间的位置关系。外观可以帮助理解空间布局，电气连接还要回到原理图确认。\n\n本次练习只验证下面独立的 RC 电路。照片用于观察外形，模型中的器件位置和走线为教学示意。",
            "image": "pcb-photo",
            "caption": "实物参考 · MATEKSys F405-WSE，由 SokilFPV 拍摄。点击放大查看板面。",
        },
        {
            "title": "先定下验收条件", "depth": 3,
            "body": "用两个频点检查结果。低频幅度损失控制在 0.1 dB 以内，高频衰减至少达到 15 dB。两项都满足，就保留这一组参数。这是本练习设定的目标。",
            "parameters": [{"name": "100 Hz 处增益", "value": "≥ −0.10", "unit": "dB"},
                           {"name": "10 kHz 处增益", "value": "≤ −15.00", "unit": "dB"}],
        },
        {
            "title": "画出一阶低通电路",
            "body": "输入先经过电阻 R，在输出节点用电容 C 接地。频率越高，电容的阻抗越小，输出幅度就越低。图中假设信号源内阻为零，输出端没有额外负载。",
            "image": "schematic",
            "caption": "图 01　单通道 RC 低通原理图，输出取电容两端的电压。",
            "parameters": [{"name": "电阻 R", "value": "1", "unit": "kΩ"},
                           {"name": "电容 C", "value": "100", "unit": "nF"},
                           {"name": "时间常数 RC", "value": "100", "unit": "µs"}],
        },
        {
            "title": "改变元件值，观察拐点", "depth": 2,
            "body": "代入图中的数值，截止频率约为 **1.59 kHz**。把电容调到 50 nF，拐点右移，10 kHz 处的衰减随之减小。试着拖动滑块，看看哪一项先不满足条件。",
            "formula": r"f_c=\frac{1}{2\pi R C}\qquad |H(f)|=\frac{1}{\sqrt{1+(f/f_c)^2}}",
            "image": "rc-plot", "caption": "图 02　理想 RC 网络的幅频响应，横轴按对数刻度显示。滑块只改变本图。",
        },
        {
            "title": "用 Python 复算三个频点", "depth": 2,
            "body": "将电阻换成欧姆、电容换成法拉。下面的脚本只使用 Python 标准库。中间一行是截止频率，可以用约 −3 dB 的结果核对单位和公式。",
            "language": "Python", "code": CHECK_CODE,
        },
        {
            "title": "复核结果与边界",
            "body": "默认值下，两项指标都通过。**一阶 RC 网络满足这次练习的目标。** 下表是运行脚本得到的计算值。实际器件公差、采样负载和布板寄生参数仍可能改变结果，暂未进行制板、实测或飞行验证。",
            "parameters": [{"name": "100 Hz", "value": "−0.02", "unit": "dB"},
                           {"name": "1 591.55 Hz", "value": "−3.01", "unit": "dB"},
                           {"name": "10 000 Hz", "value": "−16.07", "unit": "dB"}],
            "checklist": ["原理图的 R、C 与脚本的默认值一致", "低频损失小于 0.1 dB，高频衰减大于 15 dB",
                          "已区分公开照片、教学模型和计算结果"],
        },
    ],
    "references": [
        {"title": "站内教程 · 认识无人机", "url": "/tutorials/drone-basics-overview"},
        {"title": "站内记录 · 首次组装实践", "url": "/process/build-log-first-assembly"},
        {"title": "KiCad 入门 · 原理图与 PCB 编辑器", "url": "https://docs.kicad.org/9.0/zh/getting_started_in_kicad/getting_started_in_kicad.html"},
        {"title": "Analog Devices · Basic Linear Design 第 8 章，图 8.66", "url": "https://www.analog.com/media/en/training-seminars/design-handbooks/basic-linear-design/chapter8.pdf#page=92"},
    ],
}

STAGES = [
    {"title": "无人机框架设计", "cover": "frame", "summary": "计划记录框架草图、结构取舍和装配空间。"},
    PCB,
    {"title": "组装过程", "cover": "assembly", "summary": "计划用分步照片记录装配过程、遇到的问题与复查结果。"},
    {"title": "视觉模块设计", "cover": "vision", "summary": "计划对照镜头视角、采集效果与室内标定图，记录视觉模块的迭代。"},
]


def seed_flows(db: Session) -> int:
    added = 0
    for index, stage in enumerate(STAGES, 1):
        flow_id = str(uuid5(NAMESPACE_URL, "drone-learning/flows/" + stage["cover"]))
        if db.get(Flow, flow_id) is None:
            create_published_flow(db, FlowContent(sort_order=index * 10, **stage), flow_id=flow_id)
            added += 1
    db.commit()
    return added


if __name__ == "__main__":
    with SessionLocal() as session:
        print(f"已添加 {seed_flows(session)} 个流程步骤")
