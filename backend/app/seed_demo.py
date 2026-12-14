from __future__ import annotations

import sys
from dataclasses import dataclass
from datetime import timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.db import make_session_factory, utcnow
from app.models import Chapter, Course, Document, DocumentDraft, User
from app.seed import (
    DEFAULT_CHAPTERS,
    DEFAULT_COURSE_DESC,
    DEFAULT_COURSE_NAME,
    DEFAULT_COURSE_SLUG,
    SeedError,
)
from app.services.content import (
    compute_content_hash,
    create_revision_from_draft,
    normalize_metadata,
    validate_and_sync_draft_assets,
    validate_assets_ready_for_publish,
)


class DemoSeedError(SeedError):
    """演示内容种子初始化失败异常。"""


@dataclass(frozen=True)
class DemoDocumentSpec:
    slug: str
    doc_type: str  # "workflow" | "process" | "issue"
    chapter_title: str
    title: str
    summary: str
    tags: tuple[str, ...]
    body_md: str
    related_workflow_slug: str | None = None
    issue_status: str | None = None
    environment: str | None = None


WORKFLOW_DRONE_BASICS_MD = """\
多旋翼无人机是一个典型的机电一体化欠驱动系统，入门阶段最容易踩的坑往往不是“焊错线”，而是在选型阶段忽略了推重比、电池倍率与机架尺寸之间的匹配关系。本流程带你建立四旋翼空气动力学与电气系统的基本认知，并完成一套可稳定悬停、便于二次开发的 450 级教学无人机选型方案。

## 前置条件

- 具备基础电路常识（理解电压、电流、功率、串联与并联关系，会使用数字万用表）。
- 明确本次搭建目标：教学与二次开发优先选择 450~500mm 轴距的 X 型四旋翼，而非竞速穿越机。
- 准备一份 BOM 选型记录表或电子表格，用于核算整机起飞全重（AUW）与预算。
- 已阅读锂聚合物电池（LiPo）存储与防爆安全规范，工作台配备防火防爆袋与干粉/二氧化碳灭火器。

## 核心架构与选型参考

标准 X 型四旋翼通过两对转向相反的螺旋桨抵消反扭矩：对角电机同向旋转（PX4 坐标系下 M1 右前逆时针、M2 左后逆时针、M3 左前顺时针、M4 右后顺时针）。四通道控制本质上是对四个电机转速的差动混控：

- **油门（Throttle）**：四台电机同步增减转速，改变总升力。
- **横滚（Roll）**：左右两侧电机差速，产生绕机身 X 轴的力矩。
- **俯仰（Pitch）**：前后两侧电机差速，产生绕机身 Y 轴的力矩。
- **偏航（Yaw）**：顺时针与逆时针电机组差速，利用反扭矩差产生绕 Z 轴的旋转。

下表给出教学与科研场景中常见的四旋翼动力匹配基线（以 4S 14.8V 锂电为例）：

| 机架轴距 | 推荐电机规格 | 电机 KV 值 | 螺旋桨尺寸 | 单电调持续电流 | 推荐电池规格 | 目标起飞全重 | 典型悬停续航 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 250~300 mm | 2205 / 2207 | 2300~2600 KV | 5045 三叶桨 | 30~35 A | 4S 1500mAh 75C | 650~850 g | 6~10 min |
| 450 mm (F450) | 2212 / 2216 | 920~980 KV | 9450 / 1045 两叶桨 | 30~40 A | 4S 4000~5200mAh 30C | 1350~1650 g | 15~22 min |
| 500 mm (S500) | 2312 / 2814 | 800~920 KV | 1045 / 1147 两叶桨 | 40 A | 4S 5200~6000mAh 30C | 1600~2000 g | 18~25 min |
| 550~650 mm | 3508 / 4006 | 580~700 KV | 1245 / 1355 碳纤桨 | 40~50 A | 6S 6000~10000mAh 25C | 2400~3200 g | 22~32 min |

## 步骤

1. **确定任务载荷与整机预算**：先列出必须搭载的模块（飞控、GPS/磁力计、数传、接收机、机载计算机或相机），汇总机架与航电重量，预留至少 15% 的线材、减震件与螺丝裕量。
2. **核算推重比（Thrust-to-Weight Ratio）**：查询目标电机在 4S 电压下配指定桨叶的拉力测试表，计算四台电机总最大静拉力与整机全重之比。教学机应保证推重比在 **2.0~2.8** 之间，使悬停油门落在 35%~50% 区间，保留充足姿态修正与抗风裕量。
3. **校验电调与电池放电能力**：单颗电调的持续电流额定值应至少为电机满油门电流的 1.3~1.5 倍。电池最大持续放电电流等于 `容量(Ah) × 放电倍率(C)`，需高于整机满油门总电流并留出 20% 以上余量，避免满载压降触发欠压保护。
4. **运行快速参数核算脚本**：在采购下单前，使用以下脚本验证推重比、悬停电流与理论续航是否合理，避免“飞不起来”或“过载发热”。

```python
# 四旋翼动力与续航快速估算（以 F450 + 2212 920KV + 1045桨 + 4S 5200mAh 为例）
auw_grams = 1520.0                 # 整机起飞全重 (g)
max_thrust_per_motor_g = 920.0     # 单电机满油门静拉力 (g, 4S 实测)
hover_current_per_motor_a = 4.2    # 单电机悬停电流 (A)
avionics_current_a = 0.8           # 飞控/GPS/数传静态电流 (A)
battery_mah = 5200.0               # 电池标称容量 (mAh)
usable_ratio = 0.80                # 安全可用电量比例（保留 20% 防止过放）
battery_c_rating = 30.0            # 电池持续放电倍率

total_max_thrust = max_thrust_per_motor_g * 4
twr = total_max_thrust / auw_grams
total_hover_current_a = hover_current_per_motor_a * 4 + avionics_current_a
max_discharge_a = (battery_mah / 1000.0) * battery_c_rating
est_hover_min = ((battery_mah / 1000.0) * usable_ratio / total_hover_current_a) * 60.0

print(f"推重比 TWR       : {twr:.2f} (推荐 >= 2.0)")
print(f"估算悬停总电流   : {total_hover_current_a:.1f} A")
print(f"电池最大持续放电 : {max_discharge_a:.1f} A")
print(f"估算安全悬停时间 : {est_hover_min:.1f} min")
```

5. **选定飞控与外设接口体系**：推荐采用支持 PX4 与 ArduPilot 双生态的主流飞控（如 Pixhawk 6C / 6X），确认配套电源模块支持电压电流检测（ADC 或 I2C SMBus），GPS 模块自带外置磁力计（如 M9N + IST8310）且配备折叠支架。
6. **制定 LiPo 电池安全管理规则**：单片电芯标称电压 3.7V、满电 4.20V、长期保存电压 3.80~3.85V、负载告警阈值 3.55V、严禁低于 3.30V 过放。充电必须在有人值守环境下开启平衡充模式，充电倍率默认 1C。
7. **确认当地空域与法规要求**：核对实名登记要求及禁飞区/限高区地图，确保后续试飞场地合法合规。

## 验收

- [ ] 已产出完整 BOM 清单，所有器件的电压范围（4S 14.8V~16.8V）与接口类型逐项核对无冲突。
- [ ] 整机推重比计算结果 >= 2.0，且单电调持续电流 >= 电机峰值电流的 1.3 倍。
- [ ] 电池持续放电能力高于整机峰值电流，并已备齐平衡充电器、测电器（BB 响）与防爆充电袋。
- [ ] 能够准确画出 PX4 X 型四旋翼 1~4 号电机位置与 CW/CCW 旋转方向示意图。
- [ ] 已明确后续组装过程中“台架通电严禁装桨”的红线制度。
"""

WORKFLOW_FRAME_ASSEMBLY_MD = """\
硬件组装决定了整机的结构刚度、振动底噪与供电可靠性。绝大多数空中停机、电调烧毁和罗盘漂移，都源于虚焊、螺丝过长顶伤线圈或大电流走线紧贴磁力计等低级失误。本流程覆盖 F450/S500 级碳纤四旋翼从机架紧固、分电板焊接到首次限流通电的完整操作规范。

## 前置条件

- 已按 BOM 清单清点全部散件，**所有螺旋桨单独收纳并远离装机工作台**。
- 工具齐全：控温电烙铁（>= 65W，配马蹄头/刀头）、含松香 63/37 锡丝、助焊膏、热风枪、剥线钳、内六角螺丝刀套装、中强度螺纹胶（如乐泰 243）、数字万用表。
- 安全设备：防烧烟限流器（Smoke Stopper，推荐 1A~2A 档）或可调限流稳压电源（设定 15V / 1.5A）。
- 防静电垫已铺设，飞控与 GPS 处于防静电袋内待机。

## 电气连接与焊接规范

在动烙铁前，先统一线径、焊盘温度与飞控端口映射，避免返工破坏覆铜层：

| 连接部位 | 推荐线规 / 接口 | 烙铁参考温度 | 关键工艺要求 |
| :--- | :--- | :--- | :--- |
| 电池主输入（XT60 到 PDB/电源模块） | 12 AWG 硅胶线 + XT60H | 380~410 °C | 焊点饱满圆润无冷焊；正负极热缩管完全包裹无裸铜 |
| 主电源滤波电解电容 | 470~1000 uF / 35V 低 ESR | 360~380 °C | 紧贴主电源输入焊盘，引脚剪短至 5mm 内，严格区分正负极 |
| 电调电源线到 PDB | 14~16 AWG 硅胶线 | 370~390 °C | 预上锡后快速贴焊，防止长时间加热导致焊盘翘起 |
| 电机三相线到电调 | 16~18 AWG / 3.5mm 香蕉头 | 350~370 °C | 任意两相对调即可反转，确认转向后再套绝缘热缩管 |
| 飞控供电与信号线 | JST-GH 6Pin / 3Pin 杜邦线 | 压接件免焊 | 确认卡扣锁紧，检查 5V/GND/Signal 线序与丝印一一对应 |

PX4 X 型四旋翼机头朝前（+X 方向）时的电机编号、转向与飞控 `MAIN OUT` 对应关系如下：

```text
           机头 (+X / 前方)
                 ^
     M3 (CW)           M1 (CCW)
    (MAIN 3)          (MAIN 1)
         \\               /
          \\    [FC]     /
           +-----------+
          /    (PDB)    \\
         /               \\
     M2 (CCW)          M4 (CW)
    (MAIN 2)          (MAIN 4)

供电主干：LiPo (4S XT60) -> Power Module (PM02/PM07) -> PDB (+470uF 35V) -> 4x ESC
飞控供电：Power Module POWER1 (5.3V/3A) -> Pixhawk POWER1 (禁止同时由 ESC BEC 并联倒灌)
```

## 步骤

1. **下中心板与 PDB 预处理**：使用无水酒精擦拭分电板焊盘，先在正负极主焊盘预上锡。将 XT60 电源模块与低 ESR 滤波电容焊接至主输入端，用热缩管做好绝缘保护。
2. **焊接四路电调电源线**：按四个机臂走向裁剪电调正负极电源线（留出适当弧度，切忌绷紧），完成 PDB 焊接后用洗板水清理残留助焊剂。
3. **万用表短路排查（关键门禁）**：将万用表拨至通断/电阻档，测量 XT60 正负极间电阻。正常现象为表笔刚接触时因电容充电短暂蜂鸣，随后阻值迅速上升至数千欧以上并保持开路状态；**若持续蜂鸣或阻值 < 100 欧，严禁通电，必须逐焊盘排查桥接短路**。
4. **安装机臂与无刷电机**：将四根机臂固定到下中心板，确认前两臂与后两臂配色区分（如前红后黑便于目视辨向）。安装电机时**逐颗核对 M3 螺丝伸入电机底座的长度**，从侧面观察确保螺丝末端距离定子漆包线留有明显间隙，所有金属螺纹均点涂少量乐泰 243 螺纹胶。
5. **固定电调与走线束紧**：用扎带将电调固定在机臂下方以便桨叶下洗气流散热；将电机三相线与电调正负极线适度双绞，降低大电流回路产生的交变磁场。
6. **安装飞控与减震台**：将上中心板合拢紧固后，使用 3M 双面泡棉或硅胶减震球将飞控居中安装，确保飞控外壳上的前向箭头与机头 `+X` 方向严格平行（误差 < 1°）。
7. **部署 GPS/磁力计支架、接收机与数传**：将 GPS 支架安装在远离主电源线与电调的位置（建议高出上板 12~15 cm），GPS 箭头与机头严格同向。接收机双天线呈 90° 夹角布置并远离碳板遮挡，数传模块固定在侧后方。
8. **接通限流电源完成首次上电**：串接 Smoke Stopper（或 15V/1.5A 限流稳压源）后接入电池。观察防烧烟器指示灯是否正常点亮、飞控主状态灯与蜂鸣器是否完成自检，同时测量 `POWER1` 与舵机供电轨电压是否稳定在 5.0~5.3V。

## 验收

- [ ] 万用表实测 XT60 正负极无持续短路，主电源焊点光滑无虚焊与毛刺。
- [ ] 四台电机底座螺丝未触碰线圈，手动拨动转子顺滑无异响，机架受力扭转无松动。
- [ ] 飞控与外置 GPS/磁力计前向箭头均与机头方向一致，GPS 支架高度 >= 12 cm。
- [ ] 通过限流防烧烟器完成首次上电，无过流保护、无异常发热，飞控呼吸灯与提示音正常。
- [ ] 螺旋桨仍处于未安装状态，整机重心（装电池后）位于机架几何中心附近 1 cm 范围内。
"""

WORKFLOW_PX4_QGC_MD = """\
硬件通电正常只是起点，只有将飞控固件、机架混控、传感器校准、遥控器通道与失控保护全部配置闭环，无人机才具备安全解锁的条件。本流程以 Pixhawk 6C 搭载 PX4 v1.15 固件与 QGroundControl（QGC）地面站为例，给出标准化的软件配置与台架验证步骤。

## 前置条件

- 已完成整机硬件组装与限流通电检查，**螺旋桨全部拆卸**。
- 电脑已安装 QGroundControl（推荐 v4.4 及以上版本），备好支持数据传输的 USB-C 线缆（非仅充电线）。
- 遥控器与接收机已完成对频，遥控器开启 6~8 通道输出（含至少 1 个三段飞行模式开关与 1 个急停 Kill 开关）。
- 电池电量处于 3.85~4.0V/片（便于校准电压检测且降低台架测试风险）。

## 关键 PX4 参数参考

以下核心参数建议在配置完成后通过 QGC 参数页或 MAVLink 控制台逐项核对并导出备份：

| 参数名称 | 推荐示例值 | 含义说明 | 安全注意事项 |
| :--- | :--- | :--- | :--- |
| `SYS_AUTOSTART` | `4001` | 机架类型（Generic Quadcopter） | 修改后必须重启飞控才会加载默认混控与 PID |
| `BAT1_N_CELLS` | `4` | 电池电芯串数（4S LiPo） | 设错会导致低电百分比与低电返航判断严重失真 |
| `BAT_CRIT_THR` | `0.15` (15%) | 严重低电阈值 | 配合 `COM_LOW_BAT_ACT` 触发返航或自动降落 |
| `COM_RC_LOSS_T` | `0.5` s | 判定遥控信号丢失的时间 | 室内短距调试也不要设为过大值 |
| `NAV_RCL_ACT` | `2` (RTL) | 遥控失控动作（自动返航） | 需提前确认 `RTL_RETURN_ALT` 高于场地障碍物 |
| `MIS_TAKEOFF_ALT` | `2.5` m | 自动起飞默认目标高度 | 首飞与航线测试建议设在 2.5~5.0 m |
| `SER_TEL1_BAUD` | `57600` | TELEM1 数传端口波特率 | 需与地面端/天空端数传电台波特率保持一致 |

## 步骤

1. **烧录 PX4 稳定版固件**：保持电池断开，仅用 USB-C 将飞控连接电脑。打开 QGC 进入 `Vehicle Setup -> Firmware`，重新插拔 USB 触发 Bootloader 识别，选择 `PX4 Pro Stable Release` 完成烧录并等待自动重启。
2. **选择机架（Airframe）**：进入 `Airframe` 页面，选择 `Quadrotor x -> Generic Quadcopter (SYS_AUTOSTART=4001)`，点击右上角 `Apply and Restart`。
3. **执行传感器全套校准**：在 `Sensors` 页面依次完成以下校准（建议远离铁桌、音箱与强磁电源）：
   - **Compass（罗盘）**：按提示完成 6 个姿态面旋转，优先确保外置 GPS 磁力计优先级高于内置罗盘。
   - **Gyroscope（陀螺仪）**：机身静置在稳固平面上 5 秒，勿碰桌面。
   - **Accelerometer（加速度计）**：依次将机身六个面稳定放置并等待绿色提示。
   - **Level Horizon（水平面）**：在水平地面完成最终水平基准标定。
4. **遥控器校准与飞行模式映射**：接通电池为接收机供电，进入 `Radio` 页面校准摇杆行程（确认打杆方向与油门/副翼/升降/方向一致）。在 `Flight Modes` 中将三段开关映射为 `Stabilized / Altitude / Position`，并单独分配 `Return`（返航）与 `Kill Switch`（紧急停桨开关）。
5. **电源模块校准与失控保护设置**：用万用表实测电池端电压，在 `Power` 页面输入实测电压点击 `Calculate` 校准 `BAT1_V_DIV`，设置 `Number of Cells = 4`。随后在 `Safety` 页面配置低电返航、遥控失控返航（`RTL_RETURN_ALT = 25m`）以及电子围栏最大半径与高度。
6. **通过 MAVLink 控制台核查状态与参数**：在 QGC 打开 `Analyze Tools -> MAVLink Console`，执行以下命令检查固件版本、传感器健康度与关键参数：

```bash
# 1. 查看飞控硬件版本与 PX4 固件版本
ver all

# 2. 检查解锁前健康检查结果（确认无未校准或失控保护告警）
commander check

# 3. 核对关键安全与电池参数
param show SYS_AUTOSTART
param show BAT1_N_CELLS
param show COM_LOW_BAT_ACT
param show NAV_RCL_ACT

# 4. 查看当前电调输出驱动状态（PWM 或 DShot）
pwm_out status
```

7. **无桨电机顺序与转向验证**：再次确认未装桨叶。进入 `Actuators` 页面，核对 1~4 号电机映射至 `MAIN 1~4`（或对应 `AUX` 通道），开启右上角测试安全滑块，逐台轻推滑条至 10%~15%：
   - 核对转动位置是否与 PX4 X 型布局一致（M1 右前、M2 左后、M3 左前、M4 右后）。
   - 用手指轻触电机钟罩边缘或贴一小段纸胶带，核对转向（M1/M2 逆时针，M3/M4 顺时针）；若转向相反，断电后对调该电机任意两根三相线或在 BLHeli 中勾选 `Reversed`。
8. **导出完整参数快照**：在 `Parameters -> Tools -> Save to file` 保存一份 `.params` 基准备份，便于后续调参对比与回滚。

## 验收

- [ ] QGC 正确识别飞控与 PX4 稳定版固件，HUD 姿态球随手倾斜/旋转方向完全正确，无明显延迟。
- [ ] 罗盘、陀螺仪、加速度计、水平面与遥控器五项校准均为绿色通过状态。
- [ ] QGC 显示电压与万用表实测误差 <= 0.05V，电量低电与失控保护策略已配置完成。
- [ ] `Actuators` 无桨单电机测试中，1~4 号电机位置与 CW/CCW 转向 100% 匹配，起转平稳无卡顿。
- [ ] 已导出初始 `.params` 参数文件，并确认所有 `CBRK_*` 断路器参数均为默认安全值（未绕过安全检查）。
"""

WORKFLOW_GAZEBO_SIM_MD = """\
在真机上直接测试新参数、航线或自主控制代码成本高且存在安全风险。PX4 Software-In-The-Loop（SITL）结合 Gazebo 物理仿真器，能够在与真机完全一致的飞控代码、EKF2 状态估计与 MAVLink 通信链路上提前暴露 80% 以上的逻辑与控制问题。本流程指导你在 Ubuntu 22.04 上搭建 PX4 + Gazebo Harmonic 仿真环境，并完成 QGC 联调、MAVSDK 脚本控制与 ULog 复盘。

## 前置条件

- 宿主机或双系统安装 Ubuntu 22.04 LTS（建议至少 4 核 CPU、8GB 内存、20GB 可用磁盘；支持 OpenGL 加速显卡优先）。
- 具备稳定的 Git / Python / apt 网络环境，已安装 `git`、`python3-pip`、`cmake`、`ninja-build`。
- 已安装 QGroundControl（可与仿真同机运行，也可在同局域网另一台电脑连接）。
- 熟悉基础 Linux 终端命令与 Python 异步语法（`asyncio`）。

## SITL 通信端口与常用仿真模型

理解 PX4 SITL 的本地端口拓扑，是排查“QGC 连不上”或“MAVSDK 收不到心跳”的关键：

| 端口 / 协议 | 默认端点 | 用途说明 | 典型连接方 |
| :--- | :--- | :--- | :--- |
| UDP `14550` | `udp://:14550` | 地面站主遥测通道（GCS Link） | QGroundControl 自动监听并连接 |
| UDP `14540` | `udp://:14540` | 机载计算机 / Offboard 通信端口 | MAVSDK-Python、MAVROS2、ROS 2 |
| TCP `4560` | `127.0.0.1:4560` | 锁步仿真（Lockstep）传感器/执行器同步 | Gazebo 物理引擎插件与 PX4 SITL |
| UDP `18570` | `127.0.0.1:18570` | PX4 内部 MAVLink 实例监听端口 | SITL 进程自身收发控制指令 |

常用默认模型目标：
- `gz_x500`：标准 X500 四旋翼基础模型（本流程默认使用）。
- `gz_x500_depth`：搭载深度相机的 X500 模型，适用于避障与 SLAM 仿真。
- `gz_x500_vision`：支持外部视觉里程计（VIO）话题注入的仿真模型。

## 步骤

1. **拉取 PX4-Autopilot 源码并安装工具链**：克隆官方仓库（保持子模块完整），运行官方 Ubuntu 依赖脚本安装编译链与 Gazebo Harmonic。

```bash
git clone https://github.com/PX4/PX4-Autopilot.git --recursive
cd PX4-Autopilot
git checkout v1.15.2
git submodule update --init --recursive

# 安装编译工具链与 Gazebo 仿真依赖（完成后建议重新登录终端使环境变量生效）
bash ./Tools/setup/ubuntu.sh
```

2. **编译并启动 X500 四旋翼仿真**：在源码根目录启动 SITL，首次编译耗时约 5~10 分钟。成功启动后会同时弹出 Gazebo 3D 场景窗口与终端 `pxh>` 交互提示符。

```bash
make px4_sitl gz_x500
```

3. **使用 QGC 与 `pxh>` 控制台完成基础飞行**：启动 QGC，等待右上角自动识别到仿真机（UDP 14550）并提示 `Ready to Fly`。在 `pxh>` 终端中依次输入 `commander takeoff` 观察无人机起飞至默认高度，再输入 `commander land` 平稳降落。
4. **编写 MAVSDK-Python 自主起飞降落脚本**：新建 Python 虚拟环境安装 `mavsdk`，连接 UDP `14540` 端口验证代码控制闭环：

```python
import asyncio
from mavsdk import System


async def run_hover_mission() -> None:
    drone = System()
    await drone.connect(system_address="udp://:14540")

    print("等待飞控心跳...")
    async for state in drone.core.connection_state():
        if state.is_connected:
            print("已连接 PX4 SITL")
            break

    print("等待全局定位与 Home 点就绪...")
    async for health in drone.telemetry.health():
        if health.is_global_position_ok and health.is_home_position_ok:
            print("飞控健康检查通过")
            break

    print("解锁并起飞...")
    await drone.action.arm()
    await drone.action.set_takeoff_altitude(5.0)
    await drone.action.takeoff()
    await asyncio.sleep(10)

    print("触发自动返航并降落...")
    await drone.action.return_to_launch()
    await asyncio.sleep(15)


if __name__ == "__main__":
    asyncio.run(run_hover_mission())
```

5. **注入故障条件做安全预演**：在 `pxh>` 中使用 `failure gps off` 或 `param set SIM_BAT_DRAIN 30` 模拟 GPS 失效与快速掉电，观察飞控是否按预期切换降级模式或触发 RTL 返航，验证失控保护逻辑。
6. **导出并分析 ULog 飞行日志**：每次解锁飞行后，PX4 会在 `build/px4_sitl_default/rootfs/log/` 下生成 `.ulg` 文件。使用 `pyulog` 或上传至 Flight Review / PlotJuggler 检查姿态跟踪误差（`vehicle_attitude_setpoint` vs `vehicle_attitude`）与 EKF2 新息（`estimator_innovations`）。

## 验收

- [ ] `make px4_sitl gz_x500` 可正常启动 Gazebo 窗口与 `pxh>` 终端，无缺库或显卡渲染崩溃。
- [ ] QGroundControl 在 UDP `14550` 自动连接成功，可实时查看电池、姿态、GPS 卫星数与地图航迹。
- [ ] 运行 MAVSDK-Python 脚本完成自动解锁、起飞至 5m 悬停并执行 RTL 自动降落，全程无报错。
- [ ] 成功模拟一次低电或遥控丢失故障，验证飞控触发预期保护动作。
- [ ] 已定位并打开本次仿真生成的 `.ulg` 日志文件，能够绘制高度与姿态跟踪曲线。
"""

WORKFLOW_FIRST_FLIGHT_MD = """\
首次外场试飞是将数周的理论、装机与仿真转化为真实飞行的关键节点，同时也是炸机与人身伤害风险最高的阶段。本流程提供一套工程化的分级飞行测试方案与强制检查单，核心原则只有一条：**先在低空手动可控状态下验证机械与基础姿态，再逐级解锁高度、定点与自动返航功能，任何异常立即中止并降落复盘。**

## 前置条件

- 已完成 `机架、动力与电源组装`、`PX4 固件烧录与 QGroundControl 配置` 以及至少一次 `Gazebo 仿真环境搭建与调试`。
- 选定合法合规的开阔草地或空地：半径 >= 50 米内无行人、建筑物、高压线、树木与强电磁发射源。
- 气象条件满足首飞红线：持续风速 < 5 m/s（阵风 < 7 m/s）、无降水、能见度良好。
- 现场配备至少 2 人协同：1 名飞手专注目视机身与遥控器操作，1 名观察员负责盯守 QGC 遥测画面、周边行人安全与计时。
- 携带工具包：备桨、测电器、六角扳手、扎带、笔记本电脑（已连数传）、灭火毯/防爆袋与基础急救用品。

## 分级试飞科目与中止判据

严格按以下五个阶段推进，上一阶段未全部达标前，严禁进入下一阶段：

| 阶段 | 飞行模式 | 测试动作与高度 | 合格判据 | 立即中止 / 切手控红线 |
| :--- | :--- | :--- | :--- | :--- |
| 阶段 1：地面怠速 | `Stabilized` | 解锁不推油门（0% 杆量，5 秒） | 四桨同步平稳怠速，无剧烈抖动或单桨停转 | 机身弹跳、高频异响、单电机不转或反转 |
| 阶段 2：低空悬停 | `Stabilized` | 轻推油门离地 1.5 m，悬停 30 秒 | 悬停油门在 35%~55%，轻打横滚/俯仰响应跟手无发散 | 明显高频振荡（果冻/尖啸）、自旋偏航、姿态大幅漂移 |
| 阶段 3：定高测试 | `Altitude` | 切入定高模式，升降 1.5~4 m | 摇杆回中高度漂移 < ±0.3 m，气压计无明显跳变 | 高度持续窜升或突然下坠 |
| 阶段 4：定点测试 | `Position` | 悬停 2~5 m，做 5 m 矩形平移 | 放杆立即刹停，水平位置漂移 < ±0.5 m | 绕圈（Toilet Bowling，磁力计异常）或单向拉偏 |
| 阶段 5：返航验证 | `Return (RTL)` | 飞至 20 m 外高度 10 m，手动拨动 RTL | 按设定高度直线返航并对准起飞点平稳降落 | 航向异常、未爬升高度或降落点偏差 > 3 m |

## 步骤

1. **装桨前最终复检**：在起飞区外围检查全机螺丝、电调扎带、减震台与天线紧固度；使用测电器检查电池单节电压（满电 4.18~4.20V，单体压差 <= 0.03V）。
2. **安装螺旋桨并双人互检**：按 PX4 X 型转向安装正反桨（M1/M2 逆时针桨、M3/M4 顺时针桨），**确认桨叶迎风高边（前缘）朝向旋转方向**，拧紧自锁螺母后由观察员二次逐桨复核并签字确认。
3. **上电与等待 EKF2 / GPS 收敛**：将飞机平稳置于起飞点（机尾朝向飞手，保持左右手方向直觉一致），固定好电池并检查重心。接通电池，所有人员退至 5 米安全线外。观察 QGC 确认 GPS 卫星数 >= 10、`HDOP < 1.5`、Home 点已锁定且无 `Preflight Fail` 提示。
4. **校验遥控器 Kill Switch 与解锁**：确认油门在最低位、模式开关处于 `Stabilized`，先测试一次无油门解锁并立刻触发 Kill Switch 确认停桨有效，再复位执行阶段 1 地面怠速检查。
5. **按分级表依次完成悬停、定高、定点与返航**：全程保持飞手“视线不离飞机”，由观察员每 30 秒播报一次电池电压、剩余百分比与飞行时间。任一阶段若出现绕圈或姿态抖动，立即切回 `Stabilized` 手动接管并缓慢降落。
6. **降落断电与温升巡检**：飞机完全触地且上锁（Disarmed）后，等待 3 秒再靠近断电。用手背轻触四台电机、电调与电池表面，确认无异常烫手（> 60°C 需排查过载或 PID 振荡）。
7. **导出首飞 ULog 做量化复盘**：取下飞控 SD 卡（或通过 QGC 下载日志），在电脑上使用 `pyulog` 快速检查告警消息、振动底噪与实际悬停油门，再决定是否调整 `MPC_THR_HOVER` 与 PID 增益：

```bash
# 查看本次首飞日志概况（时长、固件、软件版本与关键参数）
ulog_info first_flight_001.ulg

# 提取所有飞控告警、模式切换与故障保护记录
ulog_messages first_flight_001.ulg

# 导出关键主题 CSV 用于 Python/PlotJuggler 进一步绘制曲线
ulog2csv -m actuator_controls_0,vehicle_local_position,sensor_combined -o ./ulog_csv first_flight_001.ulg
```

## 验收

- [ ] 首飞前完成装桨方向双人复核、电池压差检查（<= 0.03V）与遥控器急停开关有效性验证。
- [ ] 在 `Stabilized` 模式下稳定悬停 >= 30 秒，悬停油门处于 35%~55% 区间，无自旋与高频振荡。
- [ ] `Altitude` 与 `Position` 模式切换平滑，无高度突跳与绕圈现象。
- [ ] 电池电压降至 3.65V/片（约 25% 余量）前安全降落，落地后电机、电调与电池温升正常。
- [ ] 已导出首飞 `.ulg` 日志并完成复盘，确认最大加速度振动指标与 EKF2 创新值处于健康范围。
"""

PROCESS_BUILD_LOG_MD = """\
本文完整记录我们首次按照《机架、动力与电源组装》流程搭建 F450 四旋翼教学机的真实工程过程，包括两次返工踩坑、万用表与限流电源实测数据，以及整机重量与推重比核验结果，供后续复现或排障对照。

## 实践概览

- **开始日期**：2026-03-08
- **完工日期**：2026-03-11（累计有效工时约 7.5 小时，分 3 个阶段完成）
- **关联流程**：机架、动力与电源组装（`frame-and-power-assembly`）
- **实测结果**：一次限流通电成功，无短路冒烟；整机含 4S 5200mAh 电池起飞全重 **1485 g**，推重比 **2.42**，4 路电调无桨测试全部通过。

## 实测硬件清单与称重记录

组装前逐件使用 0.1g 电子秤称重，避免理论估算与实际偏差过大：

| 部件名称 | 实际型号 / 规格 | 数量 | 实测总重 (g) | 备注 |
| :--- | :--- | :--- | :--- | :--- |
| 机架 + PDB 中心板 | F450 玻纤/碳管版（前红后黑机臂） | 1 套 | 286.4 | 含所有 M2.5/M3 不锈钢螺丝 |
| 无刷电机 | 2212 920KV（配 1045 桨座） | 4 颗 | 224.0 | 56.0 g / 颗 |
| 电子调速器 | 好盈 XRotor 40A（去 BEC 线） | 4 颗 | 108.8 | 27.2 g / 颗，已套散热热缩管 |
| 飞控与减震台 | Pixhawk 6C + 3M 减震泡棉 | 1 套 | 68.5 | 含安全开关与蜂鸣器 |
| 电源模块 + 滤波电容 | PM02 v3 + 680uF 35V 低 ESR | 1 套 | 34.2 | 线长裁剪为 90 mm |
| GPS / 磁力计 + 支架 | Holybro M9N + 14cm 折叠碳杆 | 1 套 | 52.6 | 原配 10cm 杆加高以远离 PDB |
| 接收机与 915MHz 数传 | ELRS EP1 双天线 + SiK 500mW | 1 套 | 38.5 | 含双天线固定座 |
| 螺旋桨（称重计入，台架不装） | 1045 玻纤增强尼龙桨（2正2反） | 4 片 | 54.0 | 装机全程独立收纳 |
| 动力电池 + 绑带 | 4S 14.8V 5200mAh 30C LiPo | 1 块 | 578.0 | 附硅胶防滑垫与双魔术贴 |
| 扎带、热缩管、线材裕量 | 各类辅料 | 若干 | 40.0 | — |
| **合计（起飞全重 AUW）** | — | — | **1485.0 g** | 4S 单电机最大拉力 900g，推重比 2.42 |

## 分阶段实践记录与踩坑复盘

### Day 1（2026-03-08）：分电板焊接与第一次返工

1. **尝试 1（失败）**：使用默认尖头烙铁（350°C）焊接 XT60 12AWG 负极主焊盘，由于 PDB 铺铜面积极大、散热极快，焊锡仅浮在表面形成明显的灰暗“豆腐渣”虚焊点，轻拉线缆即有松动。
2. **改进措施**：更换为 **T12-BC3 大马蹄头**，控温调至 **400°C**，在焊盘与线芯分别涂覆少量松香助焊膏并预先饱满上锡，再合并加热 3 秒后撤离。重焊后焊点呈光滑银亮半月形，徒手用力拉拽无丝毫位移。
3. **万用表门禁测量**：焊接全部 4 路电调与 680uF 滤波电容后，清洗助焊剂残留并实测 XT60 端子电阻：红黑表笔正接瞬间蜂鸣约 0.4 秒后跳升至 `48.2 kΩ` 并持续攀升，反接为 `31.6 kΩ`，确认无硬短路。

### Day 2（2026-03-09）：机臂电机装配与螺丝长度隐患拦截

1. **尝试 2（隐患发现）**：使用电机包装袋附带的 M3×8mm 螺丝穿过 F450 机臂安装 1 号电机，用手电筒从电机散热槽侧面观察，发现螺丝尖端距离定子铜漆包线仅剩不足 0.5 mm，一旦受冲击形变极易磨破绝缘层引发相间短路。
2. **解决处理**：立即停工更换为 **M3×6mm 半圆头不锈钢螺丝 + 1mm 尼龙垫片**，并逐颗点涂乐泰 243 螺纹胶。复测螺丝末端与定子线圈间隙达到 2.2 mm 以上，使用万用表通断档测量任意电机相线对机臂金属螺丝孔，阻值均为 `OL`（无穷大）。

### Day 3（2026-03-11）：飞控布线、限流通电与磁干扰优化

1. **首次限流通电**：将可调直流稳压电源设定为 `15.2V / 1.5A` 限流模式接入 XT60。上电瞬间峰值电流约 `0.42 A`，飞控完成启动后稳态静态电流回落至 **`0.31 A`**，实测 `POWER1` 输出电压 `5.26 V`，飞控与电调无异常发热。
2. **磁干扰对比测试**：初期将 GPS 安装在 8 cm 短杆上，使用 QGC 查看电机 30% 油门推力时的罗盘读数，磁场总强度波动约 `11%`。随后将 GPS 支架加高至 14 cm，并将电调两根主电源线拧成麻花双绞，相同油门下磁场波动降至 **`2.8%`**（远低于 10% 告警线）。

## 结果与关键验证证据

以下为 2026-03-11 台架首次接通 QGC 后通过 MAVLink Console 抓取的硬件自检与供电实测输出（全程无桨）：

```text
nsh> ver all
HW arch: PX4_FMU_V6C
PX4 git-hash: 4a9e3c1b28f0
PX4 version: Release 1.15.2 (17760511)
OS: NuttX

nsh> listener battery_status -n 1
TOPIC: battery_status
 battery_status
    timestamp: 48219402
    voltage_v: 15.38200
    voltage_filtered_v: 15.37950
    current_a: 0.34000
    remaining: 0.58000
    cell_count: 4
    connected: True

nsh> listener sensor_mag -n 1
TOPIC: sensor_mag
 sensor_mag
    device_id: 396322 (Type: 0x06, I2C:1 (0x0E) IST8310 External)
    x: 0.2145, y: -0.0412, z: 0.4388
    error_count: 0
```

### 阶段结论

- 整个装机过程最关键的两道防线分别是 **“焊后万用表通断检查 + 限流电源首次上电”** 与 **“装电机时目视检查螺丝余量”**，本次直接避免了一次虚焊隐患和一次潜在定子击穿事故。
- 后续进入《PX4 固件烧录与 QGroundControl 配置》阶段，将重点验证电调油门行程与四通道输出一致性。
"""

ISSUE_MOTOR_NOT_SPINNING_MD = """\
在完成 Pixhawk 6C 的 PX4 固件烧录与基础校准后，进行无桨台架解锁测试时，出现 3 号电机完全不转、推高油门后偶尔左右微幅抖动的问题。本文记录完整的定位过程、根因分析与已验证的修复方案。

## 现象

- 在 QGroundControl `Actuators` 页面逐台测试电机（无桨）：1、2、4 号电机在滑条推至 8% 时均可顺滑起转，**3 号电机（左前，接 `MAIN 3`）无任何响应**。
- 使用遥控器解锁（`Stabilized` 模式）后，1、2、4 号电机进入正常怠速旋转，3 号电机保持静止；缓慢推油门至 35% 左右，3 号电机发出短促“咔哒”声并原地轻微抖动，随后进入电调保护停转。
- QGC 未弹出明确硬件故障弹窗，电调上电自检音为三声短鸣后仅有一声长鸣（缺少最后一声“油门就绪”确认音）。

## 环境

- **飞控与固件**：Pixhawk 6C / PX4 v1.15.2（`SYS_AUTOSTART = 4001`）
- **地面站**：QGroundControl v4.4.2（Ubuntu 22.04 USB-C 直连）
- **动力系统**：BLHeli_S 40A 4合1电调 + 2212 920KV 无刷电机 + 4S 5200mAh LiPo（15.4V）
- **连接方式**：电调 4 路信号线接在 Pixhawk 6C 的 `I/O PWM OUT`（`MAIN 1~4`）端口

## 排查过程

1. **确认驱动与通道输出映射**：打开 QGC `MAVLink Console`，执行 `pwm_out status` 与 `dshot status`，发现此前调试时曾误把 `DSHOT_CONFIG` 设为 `DShot600`，而 **Pixhawk 6C 的 `I/O PWM OUT (MAIN 1~8)` 由独立 IO 协处理器驱动，硬件上仅支持标准 PWM / OneShot，不支持 DShot**（DShot 需接在 FMU 直连的 `FMU PWM OUT / AUX` 引脚）。

```bash
nsh> pwm_out status
INFO  [pwm_out] instance 0:
INFO  [pwm_out]   PWM_MAIN_TIM0: 400 Hz
INFO  [pwm_out]   Channel 1: func=101 (Motor 1), disarmed=1000, min=1075, max=1950
INFO  [pwm_out]   Channel 2: func=102 (Motor 2), disarmed=1000, min=1075, max=1950
INFO  [pwm_out]   Channel 3: func=103 (Motor 3), disarmed=1000, min=1000, max=1950
INFO  [pwm_out]   Channel 4: func=104 (Motor 4), disarmed=1000, min=1075, max=1950
```

2. **核查 3 号通道参数差异**：对比上述输出立刻发现异常——`Channel 3` 的 `min` 值竟然仍为 `1000`（与 `disarmed=1000` 相同），而 1、2、4 号通道均为 `1075`。同时复测电调启动音，发现 3 号电调在 `1000 us` 下未能完成最低油门识别。
3. **交叉替换排除电机与电调硬件损坏**：断电后将 3 号电机与 4 号电机在信号端交叉对调（`MAIN 3` <-> `MAIN 4`），现象随之转移到原本正常的 4 号电机，证明 3 号电机本身与电调功率管完好。
4. **进一步检查三相焊点与信号排线**：在抖动复现期间顺带检查了 3 号电调排线端子，发现 JST-GH 信号插头中 M3 对应针脚略微退针（约 1 mm），导致高油门振动时信号存在瞬时接触不良。

## 根本原因

本次故障由两个叠加因素共同导致：

1. **飞控输出参数配置不一致**：使用 `I/O PWM OUT` 端口时误开了无关的 `DSHOT_CONFIG` 且手动修改 `PWM_MAIN_MIN*` 时遗漏了 3 号通道（`PWM_MAIN_MIN3 = 1000`），同时 4 路电调在 PWM 模式下未做统一油门行程校准，导致 3 号电调在解锁怠速下未越过起转门槛。
2. **信号插针轻微退针**：3 号信号线 JST-GH 端子卡扣未完全锁入胶壳，造成推油门时出现间歇丢脉冲，表现为电机抖动后触发电调失步保护。

## 解决方案

1. **修复物理连接**：用镊子将 M3 信号端子金属簧片轻拨复位后重新插入胶壳，听到清晰“咔嗒”锁紧声，轻拉线材确认不再退针。
2. **统一飞控 PWM 输出参数**：在 `MAVLink Console` 中关闭未使用的 DShot 配置，并统一四路电调 PWM 区间参数（重启飞控生效）：

```bash
# 关闭未使用的 DShot 选项，明确使用 MAIN 400Hz PWM 输出
param set DSHOT_CONFIG 0

# 统一 1~4 通道上锁、怠速与满油门脉宽 (us)
param set PWM_MAIN_DIS1 1000
param set PWM_MAIN_DIS2 1000
param set PWM_MAIN_DIS3 1000
param set PWM_MAIN_DIS4 1000

param set PWM_MAIN_MIN1 1075
param set PWM_MAIN_MIN2 1075
param set PWM_MAIN_MIN3 1075
param set PWM_MAIN_MIN4 1075

param set PWM_MAIN_MAX1 1950
param set PWM_MAIN_MAX2 1950
param set PWM_MAIN_MAX3 1950
param set PWM_MAIN_MAX4 1950

param save
reboot
```

3. **执行四路电调同步油门行程校准**：确保无桨状态，进入 QGC `Power / Actuators -> ESC Calibration`，按提示先断开电池、点击校准按钮后再接入电池，听完“最高油门确认音”与“最低油门长鸣确认音”后断电重启。

## 验证

- [x] 重新上电后，四台电调同步发出完整启动音与就绪长鸣音，无缺失或错拍。
- [x] `pwm_out status` 显示 Channel 1~4 的 `disarmed / min / max` 完全一致（`1000 / 1075 / 1950`）。
- [x] QGC `Actuators` 逐台与联动测试（0% -> 40% 油门往返 5 次），4 台电机同步起转、线性加减速无抖动。
- [x] 遥控器解锁测试连续 3 次，怠速平稳持续 60 秒，轻晃信号排线未再复现停转。
"""

ISSUE_GPS_NO_FIX_INDOORS_MD = """\
在实验室窗边及教学楼半遮挡中庭进行飞前预检时，Holybro M9N GPS 模块长时间停留在 0~3 颗星、`No Fix` 状态，导致 PX4 在 `Position` 模式下拒绝解锁并报 `Preflight Fail: No global position`。目前已完成初步环境对照与干扰排查，仍在推进屏蔽改造与室内光流备选方案验证。

## 现象

- 上电等待超过 8 分钟，QGC 顶部 GPS 图标始终呈红色闪烁，卫星数在 `0 ~ 4` 之间跳变，`HDOP` 长期 > `8.5`。
- 切换至 `Position` 模式尝试解锁，QGC 提示：`Arming denied: Preflight Fail: No global position` 与 `EKF2: GPS horizontal position accuracy too low`。
- 在室外开阔楼顶空地测试同一套硬件，冷启动约 55 秒即可锁定 `14` 颗星（3D Fix，`HDOP = 0.85`），但回到半遮挡中庭后约 20 秒内重新失锁。

## 环境

- **飞控与固件**：Pixhawk 6C / PX4 v1.15.2
- **GNSS 与罗盘**：Holybro M9N（u-blox M9N + IST8310 外置磁力计），接 `GPS1`（UART + I2C）
- **地面站与辅助设备**：Ubuntu 22.04 + QGC v4.4.2，测试期间曾并行挂载 USB 3.0 线缆连接机载计算模块
- **测试场地**：室内实验室靠窗工作台 / 四周 6 层楼围合中庭 / 顶层无遮挡天台

## 排查过程

1. **检查 GPS 驱动与串口通信**：排除接线与波特率问题。在 `MAVLink Console` 执行 `gps status` 与 `listener vehicle_gps_position -n 1`，确认驱动正常握手且 u-blox M9N 模块以 5Hz 输出数据，仅信号载噪比（C/N0）极低。

```bash
nsh> gps status
INFO  [gps] Main GPS
INFO  [gps] protocol: UBX
INFO  [gps] status: NOT OK, port: /dev/ttyS0, baudrate: 115200
INFO  [gps] sat info: enabled
INFO  [gps] rate position: 5.00 Hz
INFO  [gps] rate velocity: 5.00 Hz
INFO  [gps] jam_indicator: 48 (中庭开机连接 USB3.0 时上升至 92)

nsh> listener vehicle_gps_position -n 1
TOPIC: vehicle_gps_position
 vehicle_gps_position
    fix_type: 0
    eph: 14.82000
    epv: 28.41000
    hdop: 9.40000
    satellites_used: 3
    noise_per_ms: 142
    jamming_indicator: 92
```

2. **多场地对照实验**：对比三种环境下的载噪比与干扰指标（`jamming_indicator`，理想值应 < 30）：

| 测试场地与配置 | 冷启动定位时间 (TTFF) | 可用卫星数 | 水平精度 `eph` | `jamming_indicator` | 能否切入 `Position` |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 室内靠窗（接 USB3.0） | > 10 min 未定位 | 0~3 | > 12 m | 85~105 | 否 |
| 室内靠窗（断开 USB3.0） | > 10 min 未定位 | 2~4 | 8~14 m | 32~45 | 否 |
| 围合中庭（断开 USB3.0） | 约 3.5 min 偶发 3D | 6~8（不稳定） | 2.8~6.5 m | 35~50 | 偶发丢星不安全 |
| 开阔楼顶（断开 USB3.0） | 55 s 稳定 3D Fix | 14~17 | 0.65 m | 18~24 | 是（稳定） |

3. **定位干扰源线索**：断开机载电脑的未屏蔽 USB 3.0 线缆后，`jamming_indicator` 从 `92` 骤降至 `38` 左右，说明 USB 3.0 的宽带噪声已侵入 GNSS L1 频段（1575.42 MHz）。

## 原因分析

综合当前数据，问题并非单一模块故障，而是物理环境与电磁兼容（EMC）共同作用：

1. **钢筋混凝土衰减与多径效应（主因）**：室内建筑顶板对 L1/L2 卫星信号衰减超过 20~30 dB，半遮挡中庭则存在严重的楼面反射多径信号，导致 EKF2 拒绝采信高误差的 GPS 观测值。
2. **未屏蔽 USB 3.0 射频干扰（次因，待彻底治理）**：机载计算机 USB 3.0 接口与数据线距 M9N 天线过近，抬高了底噪（`noise_per_ms` 与 `jamming_indicator` 显著升高），在弱信号场地直接压垮搜星能力。

## 解决进展与临时规避

- **已确认的流程规范**：严禁在室内或高楼围合中庭依赖 GPS 执行 `Position` / `RTL` 试飞；若仅在室内台架做姿态与执行器检查，保持 `Stabilized` 模式（必要时仅在无桨台架临时确认 `COM_ARM_WO_GPS = 1`，外出试飞前务必核对安全策略）。
- **进行中的硬件整改（调研与采购中）**：
  1. 在 GPS 底座下方加装接地铜箔反射地网（Ground Plane），并将 USB 3.0 替换为带双层铝箔+编织屏蔽的短线，同时加套铁氧体磁环。
  2. 评估为室内飞行测试增配 **PMW3901 光流传感器 + VL53L1X/TFmini 激光测距仪**，通过 `EKF2_OF_CTRL` 实现无 GPS 场景下的室内定点悬停。

## 验证计划

- [x] 完成室内、中庭、开阔天台三场景对比，排除 M9N 模块本身损坏与串口通信故障。
- [x] 复现并量化未屏蔽 USB 3.0 对 `jamming_indicator` 的影响（92 -> 38）。
- [ ] 完成屏蔽 USB 3.0 线材与铜箔地网改装，复测挂载机载电脑时的 `jamming_indicator` 是否稳定 < 30。
- [ ] 完成光流 + 激光定高模块接入与室内无 GPS 定点悬停验证，确认后更新本问题状态为 `resolved`。
"""


DEMO_DOCUMENTS: tuple[DemoDocumentSpec, ...] = (
    DemoDocumentSpec(
        slug="drone-basics-overview",
        doc_type="workflow",
        chapter_title="认识无人机",
        title="认识无人机：结构、原理与选型",
        summary="建立四旋翼空气动力学与电气系统基础认知，通过推重比、放电倍率与 LiPo 安全核算完成 450 级教学机选型。",
        tags=("入门基础", "四旋翼原理", "硬件选型", "LiPo安全"),
        body_md=WORKFLOW_DRONE_BASICS_MD,
    ),
    DemoDocumentSpec(
        slug="frame-and-power-assembly",
        doc_type="workflow",
        chapter_title="硬件组装",
        title="机架、动力与电源组装",
        summary="按工程规范完成 F450/S500 机架紧固、分电板与滤波电容焊接、PX4 电机编号布线及限流防烧烟首次通电。",
        tags=("硬件组装", "动力系统", "电源管理", "焊接规范", "LiPo安全"),
        body_md=WORKFLOW_FRAME_ASSEMBLY_MD,
    ),
    DemoDocumentSpec(
        slug="px4-firmware-and-qgc",
        doc_type="workflow",
        chapter_title="飞控与固件",
        title="PX4 固件烧录与 QGroundControl 配置",
        summary="在 Pixhawk 6C 上烧录 PX4 稳定版固件，完成机架选择、全套传感器与遥控器校准、失控保护及无桨电机转向验证。",
        tags=("PX4", "QGroundControl", "MAVLink", "飞控校准", "失控保护"),
        body_md=WORKFLOW_PX4_QGC_MD,
    ),
    DemoDocumentSpec(
        slug="gazebo-simulation-debugging",
        doc_type="workflow",
        chapter_title="仿真与调试",
        title="Gazebo 仿真环境搭建与调试",
        summary="在 Ubuntu 22.04 搭建 PX4 SITL 与 Gazebo Harmonic 仿真环境，贯通 QGC 遥测联调、MAVSDK 自主控制与 ULog 日志分析。",
        tags=("PX4 SITL", "Gazebo", "MAVSDK", "仿真调试", "ULog"),
        body_md=WORKFLOW_GAZEBO_SIM_MD,
    ),
    DemoDocumentSpec(
        slug="first-flight-test-checklist",
        doc_type="workflow",
        chapter_title="飞行测试",
        title="首飞测试：检查单与安全流程",
        summary="遵循分级飞行测试矩阵与双人互检制度，安全完成地面怠速、低空悬停、定高、定点与自动返航首飞及 ULog 复盘。",
        tags=("首飞测试", "安全检查单", "飞行测试", "ULog复盘"),
        body_md=WORKFLOW_FIRST_FLIGHT_MD,
    ),
    DemoDocumentSpec(
        slug="build-log-first-assembly",
        doc_type="process",
        chapter_title="硬件组装",
        title="首次 F450 四旋翼整机组装实践记录",
        summary="记录 F450 教学机三天装机的实测称重、XT60 虚焊返工、电机螺丝长度排雷与 GPS 磁干扰优化全过程。",
        tags=("实践记录", "硬件组装", "F450", "焊接调试", "通电测试"),
        body_md=PROCESS_BUILD_LOG_MD,
        related_workflow_slug="frame-and-power-assembly",
        environment="F450 碳纤机架 / Pixhawk 6C / 2212 920KV / 好盈 XRotor 40A / 4S 5200mAh LiPo / 室内防静电工作台",
    ),
    DemoDocumentSpec(
        slug="issue-motor-not-spinning",
        doc_type="issue",
        chapter_title="飞控与固件",
        title="PX4 解锁后单个电机不转或仅抖动排查记录",
        summary="定位并解决 Pixhawk 6C MAIN 端口协议与 PWM_MAIN_MIN3 参数失配叠加信号排线退针导致的 3 号电机不转问题。",
        tags=("问题排查", "电机不转", "电调协议", "PX4", "PWM校准"),
        body_md=ISSUE_MOTOR_NOT_SPINNING_MD,
        related_workflow_slug="px4-firmware-and-qgc",
        issue_status="resolved",
        environment="Pixhawk 6C (PX4 v1.15.2) / QGroundControl v4.4.2 / BLHeli_S 40A 4合1电调 / 4S LiPo (15.4V)",
    ),
    DemoDocumentSpec(
        slug="issue-gps-no-fix-indoors",
        doc_type="issue",
        chapter_title="飞行测试",
        title="室内及半遮挡场地 GPS 无法定位导致 Position 模式拒解锁",
        summary="分析建筑衰减、多径效应与未屏蔽 USB 3.0 射频噪声对 M9N 搜星的影响，持续跟进屏蔽整改与室内光流备选方案。",
        tags=("GPS定位", "EKF2", "室内测试", "射频干扰", "飞行测试"),
        body_md=ISSUE_GPS_NO_FIX_INDOORS_MD,
        related_workflow_slug="first-flight-test-checklist",
        issue_status="investigating",
        environment="Pixhawk 6C (PX4 v1.15.2) / Holybro M9N + IST8310 / Ubuntu 22.04 + QGC v4.4.2 / 实验室窗边与半遮挡中庭",
    ),
)


def _resolve_author(db: Session) -> User:
    author = db.execute(
        select(User)
        .where(User.is_active.is_(True))
        .order_by(User.username.asc(), User.id.asc())
        .limit(1)
    ).scalar_one_or_none()
    if author is None:
        author = db.execute(
            select(User).order_by(User.username.asc(), User.id.asc()).limit(1)
        ).scalar_one_or_none()
    if author is None:
        raise DemoSeedError(
            "数据库中未找到管理员账号，无法生成演示内容。请先运行 python -m app.seed（或 make seed-dev）初始化管理员。"
        )
    return author


def _ensure_course_and_chapters(db: Session, now: Any) -> tuple[Course, dict[str, Chapter], bool, int]:
    course_created = False
    course = db.execute(
        select(Course).where(Course.slug == DEFAULT_COURSE_SLUG)
    ).scalar_one_or_none()
    if course is None:
        course = Course(
            name=DEFAULT_COURSE_NAME,
            slug=DEFAULT_COURSE_SLUG,
            description=DEFAULT_COURSE_DESC,
            visible=True,
            version=1,
            created_at=now,
            updated_at=now,
        )
        db.add(course)
        db.flush()
        course_created = True

    chapters_by_title: dict[str, Chapter] = {}
    chapters_created = 0
    for title, sort_order in DEFAULT_CHAPTERS:
        chapter = db.execute(
            select(Chapter).where(
                Chapter.course_id == course.id,
                Chapter.parent_id.is_(None),
                Chapter.title == title,
                Chapter.deleted_at.is_(None),
            )
        ).scalar_one_or_none()
        if chapter is None:
            chapter = Chapter(
                course_id=course.id,
                parent_id=None,
                title=title,
                sort_order=sort_order,
                visible=True,
                version=1,
                created_at=now,
                updated_at=now,
            )
            db.add(chapter)
            db.flush()
            chapters_created += 1
        chapters_by_title[title] = chapter

    return course, chapters_by_title, course_created, chapters_created


def seed_demo_content(db: Session) -> dict[str, Any]:
    author = _resolve_author(db)
    now = utcnow()
    _course, chapters_by_title, course_created, chapters_created = _ensure_course_and_chapters(db, now)

    summary: dict[str, Any] = {
        "author": author.username,
        "course_created": course_created,
        "chapters_created": chapters_created,
        "created": [],
        "skipped": [],
    }

    workflow_ids_by_slug: dict[str, str] = {}
    base_time = now - timedelta(seconds=len(DEMO_DOCUMENTS) + 2)

    for idx, spec in enumerate(DEMO_DOCUMENTS):
        existing = db.execute(
            select(Document).where(Document.slug == spec.slug)
        ).scalar_one_or_none()
        if existing is not None:
            if existing.type == "workflow" and existing.deleted_at is None:
                workflow_ids_by_slug[spec.slug] = existing.id
            summary["skipped"].append(spec.slug)
            continue

        chapter = chapters_by_title.get(spec.chapter_title)
        if chapter is None:
            raise DemoSeedError(f"未找到章节「{spec.chapter_title}」，无法创建文档 {spec.slug}。")

        related_workflow_id: str | None = None
        if spec.related_workflow_slug is not None:
            related_workflow_id = workflow_ids_by_slug.get(spec.related_workflow_slug)
            if related_workflow_id is None:
                wf_doc = db.execute(
                    select(Document).where(
                        Document.slug == spec.related_workflow_slug,
                        Document.type == "workflow",
                        Document.deleted_at.is_(None),
                    )
                ).scalar_one_or_none()
                if wf_doc is None:
                    raise DemoSeedError(
                        f"文档 {spec.slug} 关联的流程文档 {spec.related_workflow_slug} 不存在或已删除。"
                    )
                related_workflow_id = wf_doc.id

        doc_time = base_time + timedelta(seconds=idx)
        publish_time = doc_time + timedelta(milliseconds=100)

        meta = normalize_metadata(
            tags=list(spec.tags),
            cover_asset_id=None,
            related_workflow_id=related_workflow_id,
            issue_status=spec.issue_status,
            environment=spec.environment,
        )
        content_hash = compute_content_hash(
            title=spec.title,
            summary=spec.summary,
            body_md=spec.body_md,
            chapter_id=chapter.id,
            metadata=meta,
        )

        # 1. 创建草稿状态的 Document 与 DocumentDraft（与 create_document 语义一致）
        doc = Document(
            type=spec.doc_type,
            slug=spec.slug,
            status="draft",
            version=1,
            created_by=author.id,
            updated_by=author.id,
            created_at=doc_time,
            updated_at=doc_time,
        )
        db.add(doc)
        db.flush()

        draft = DocumentDraft(
            document_id=doc.id,
            title=spec.title,
            summary=spec.summary,
            body_md=spec.body_md,
            chapter_id=chapter.id,
            metadata_json=meta,
            content_hash=content_hash,
            updated_by=author.id,
            updated_at=doc_time,
        )
        db.add(draft)
        db.flush()

        validate_and_sync_draft_assets(
            db,
            document_id=doc.id,
            body_md=draft.body_md,
            cover_asset_id=meta.get("cover_asset_id"),
        )
        validate_assets_ready_for_publish(
            db,
            body_md=draft.body_md,
            cover_asset_id=meta.get("cover_asset_id"),
        )

        # 2. 生成发布快照并发布（与 publish_document 语义一致）
        rev, _rev_created = create_revision_from_draft(
            db,
            doc=doc,
            draft=draft,
            actor_id=author.id,
            note="演示内容初始发布",
            reuse_if_same_hash=True,
        )

        doc.published_revision_id = rev.id
        doc.status = "published"
        doc.published_at = publish_time
        if doc.first_published_at is None:
            doc.first_published_at = publish_time
        doc.version += 1
        doc.updated_by = author.id
        doc.updated_at = publish_time
        db.flush()

        if doc.type == "workflow":
            workflow_ids_by_slug[doc.slug] = doc.id
        summary["created"].append(spec.slug)

    db.commit()
    return summary


def main() -> int:
    settings = get_settings()
    engine, factory = make_session_factory(settings.database_url)
    try:
        with factory() as db:
            result = seed_demo_content(db)
        print(
            "演示内容种子执行完成："
            f"author={result['author']}, "
            f"course_created={result['course_created']}, "
            f"chapters_created={result['chapters_created']}, "
            f"created={len(result['created'])}, "
            f"skipped={len(result['skipped'])}, "
            f"total={len(DEMO_DOCUMENTS)}"
        )
        if result["created"]:
            print(f"  新建文档 ({len(result['created'])}): {', '.join(result['created'])}")
        if result["skipped"]:
            print(f"  跳过已存在 ({len(result['skipped'])}): {', '.join(result['skipped'])}")
        return 0
    except DemoSeedError as exc:
        print(f"演示内容种子失败：{exc}", file=sys.stderr)
        return 1
    finally:
        engine.dispose()


if __name__ == "__main__":
    raise SystemExit(main())
