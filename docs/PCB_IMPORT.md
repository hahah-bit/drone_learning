# 导入嘉立创 EDA 标准版 PCB

在标准版中打开 PCB，通过「文件 → 嘉立创EDA文件…」下载源码。若下载了整套工程，先解压，选择其中的 PCB JSON。详见[标准版官方导出说明](https://docs.lceda.cn/cn/Export/Export-EasyEDA-Source-File/)。

在展示端的在线设计中导入该 JSON，阅读导入提示，再核对板宽、板高和关键引脚。保留原始工程。导入后的板子用于学习布局与走线，不能据此下单生产。

## 转换范围

依据 [EasyEDA 标准版文件结构](https://docs.easyeda.com/en/DocumentFormat/EasyEDA-Format-Standard/)和 [PCB 源码字段说明](https://docs.easyeda.com/en/DocumentFormat/3-EasyEDA-PCB-File-Format/)解析 `docType=3` 的独立 PCB，包括旧版字符串文件头。原理图、封装库、专业版工程、Gerber 和压缩包均不适用。

| 源码内容 | 练习板中的结果 |
| --- | --- |
| 第 10 层的折线、矩形、整圆 | 取矩形包围范围，左上为原点。识别不出二维板框时依次尝试文件 `BBox`、图元范围四周各加 2.54 mm |
| 第 1、2 层的 `TRACK` | 顶层、底层的可编辑折线，保留网络、宽度和拐点。源码每单位为 0.254 mm |
| `LIB` 中的编号、名称、焊盘 | 保留封装原点和旋转。由焊盘绝对位置反算局部坐标，避免二次旋转。名称为空时取封装名 |
| 独立 `PAD` | 单焊盘元件。焊盘名优先使用网络名，不能当作厂商引脚定义 |

空白或重复位号、同一元件内空白或重复焊盘号会重新编号并提示。封装外形、安装面、焊盘形状、孔径、内层、铺铜、过孔、圆弧、开槽、丝印、锁定状态、设计规则和 3D 模型不保留。请单独核对跨层连接与电气功能。

板宽与板高各限 5 至 500 mm。元件上限 300 个，独立焊盘也算一个元件。单个元件至多 256 个焊盘，全板至多 10000 个。顶底层合计至多 2000 条走线、50000 个节点，每条 2 至 512 个点，线宽 0.05 至 10 mm。越界或无可编辑内容的文件会被拒绝。

## 验证

- 运行 `node --experimental-strip-types --test scripts/pcb-import.test.mjs`。离线用例覆盖双层线、非零原点、旋转、移动后走线跟随、独立焊盘、重复编号、边界回退及错误输入。
- 用 [Didactic-HIL 的实板源码](https://github.com/VictorSamano/Didactic-HIL/blob/eb7448de2c8c9c288bba4b1b0eb666670445a606/PCB/EasyEDA/PCB_PCB_emuladorHIL_2025-01-22.json) 另行核验。EasyEDA 6.5.46 导出的板框为 245.5 × 227 个内部单位，转换后为 62.357 × 57.658 mm。读入 9 个元件、128 个焊盘和 25 条底层走线，略过 14 个文本图元和 1 个铺铜图元。原板未纳入仓库。
