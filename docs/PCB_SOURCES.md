# PCB 练习手册的样本与核对方法

[三份模板](../apps/web/src/lib/pcbSamples.ts)取自立创商城商品页链接的原厂 PDF。商品页用来确认品牌、订货号和封装。下表页码从 PDF 第一页开始计数。原件按商城编号保存在本机 `media/`，Git 仅收录提炼的字段和来源。

| 商城商品 | 核对的手册版本 | 取值位置 |
| --- | --- | --- |
| [C51118 · AP2112K-3.3TRG1](https://item.szlcsc.com/52131.html) | [Diodes DS39724 Rev. 2-2](https://atta.szlcsc.com/upload/public/pdf/source/20171221/C51118_15138312998391195590.pdf) | 第 1–2 页 SOT25 俯视图和外接电容，第 3 页推荐工作条件，第 8 页 3.3 V 档，第 12 页订货号。 |
| [C99269 · TMP102AIDRLR](https://item.szlcsc.com/100482.html) | [TI TMP102，2024 年 6 月修订](https://www.ti.com/cn/lit/ds/symlink/tmp102.pdf) | 第 1、3–5 页封装、引脚和电气特性，第 11 页地址表，第 22 页旁路和上拉，第 26 页 DRL 订货号。 |
| [C6203 · AT24C02C-SSHM-T](https://item.szlcsc.com/6669.html) | [Atmel 8700F–SEEPR–6/12](https://atta.szlcsc.com/upload/public/pdf/source/20150601/1457707316447.pdf) | 第 1–6 页容量、SOIC 引脚、直流和交流条件，第 9 页地址与页写入，第 15 页 8S1 订货号。商城品牌为 Microchip。 |

替换样本时先核对封装俯视图，再按脚号填表。电气特性保留测试条件和单位，空格表示该栏没有列值。电源范围取推荐工作条件，绝对最大额定值不能用作日常工作点。

- AP2112 的第 2 页引脚表漏列了 SOT25 的 4 脚，按第 1 页俯视图标为 NC。输出上下限由 3.3 V 乘以 98.5% 和 101.5% 换算。第 8 页测试采用输入、输出各 1 µF 陶瓷电容。
- TMP102 的测温误差随温区变化。转换时间取第 5 页电气特性表，25 °C 下典型 10 ms，最大 15 ms。
- AT24C02C 的时钟上限要与 VCC 对照。表内地址采用七位表示，读写位另算。32 页每页 8 字节，页内写入超过边界会回到当页开头。
