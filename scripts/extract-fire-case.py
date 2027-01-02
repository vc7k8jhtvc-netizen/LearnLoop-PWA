#!/usr/bin/env python3
"""从 2021–2026 年一级注册消防工程师《消防安全案例分析》真题文本与配图抽取 fire_case.json。

用法:
  python3 scripts/extract-fire-case.py \
    --text-2026 /path/to/2026_case.pdf.txt \
    --text-2125 /path/to/2021_2025_case.pdf.txt \
    --images-dir /path/to/pdf_images \
    --output public/data/fire_case.json \
    --output-images public/data/images/fire_case
"""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import shutil
import sys
from pathlib import Path
from typing import Any


def require(condition: object, message: object = '解析校验失败') -> None:
    if not condition:
        raise ValueError(str(message))

# 12 张经人工视觉核验的题干/案例原理图与参数表（已排除广告与二维码）
VERIFIED_IMAGES: dict[str, tuple[str, str, str]] = {
    '2026-C2': (
        'y2026_p06_02_Im65.jpg',
        '2026-C2.webp',
        '组合分配七氟丙烷气体灭火系统原理示意图（含1#至4#七氟丙烷瓶组、1#至5#氮气启动瓶、选择阀、压力讯号器与电磁阀）',
    ),
    '2026-C6': (
        'y2026_p15_03_Im125.jpg',
        '2026-C6.webp',
        '图6-1 4#楼消防给水系统原理图（1F至4F管网、消防水池、水泵房、高位消防水箱、湿式报警阀组、DN150管径及编号1至6部件）',
    ),
    '2025-C2': (
        'y2125_p04_03_IM44.jpg',
        '2025-C2.webp',
        '气体灭火系统防护区主要参数表（一区、二区、三区尺寸、灭火设计浓度62%及贮瓶个数17、17、12）',
    ),
    '2025-C6': (
        'y2125_p09_04_IM70.jpg',
        '2025-C6.webp',
        '湿式自动喷水及消防给水系统原理示意图（标注编号1至13设备与阀门节点）',
    ),
    '2024-C4': (
        'y2125_p16_05_IM106.jpg',
        '2024-C4.webp',
        '表4-1 星级宾馆各装修场所顶棚、墙面与地面装修材料对照表',
    ),
    '2024-C6': (
        'y2125_p18_06_IM117.jpg',
        '2024-C6.webp',
        '图6-1 室内消火栓系统原理示意图（B1至3F管网及编号1至7部件）',
    ),
    '2023-C2': (
        'y2125_p22_07_IM143.jpg',
        '2023-C2.webp',
        '通信机房一至三区气体灭火防护区容积、设计用量、泄压口面积及储瓶数参数表',
    ),
    '2023-C5': (
        'y2125_p27_08_IM169.jpg',
        '2023-C5.webp',
        '图4-1 大型商业综合体建筑剖面示意图（1F至5F，标高23.850m、±0.000m与-0.150m）',
    ),
    '2023-C6': (
        'y2125_p28_09_IM175.jpg',
        '2023-C6.webp',
        '图6-1 自动喷水灭火系统原理示意图（B1至3F管网及编号1至14节点）',
    ),
    '2022-C4': (
        'y2125_p36_10_IM216.jpg',
        '2022-C4.webp',
        '表4-1 餐饮建筑各建筑构件的燃烧性能和耐火极限(h)参数表',
    ),
    '2022-C5': (
        'y2125_p37_11_IM222.jpg',
        '2022-C5.webp',
        '图6-1 预作用报警阀组示意图（标注编号1至8组件）',
    ),
    '2022-C6': (
        'y2125_p38_12_IM228.jpg',
        '2022-C6.webp',
        '图5-1 组合分配IG541混合气体灭火系统示意图（1#与2#数据机房及1至40号储瓶）',
    ),
}

# 16 个专题知识点（id 901–916，与实务 552–824 / 综合 590–823 无冲突）
KNOWLEDGE_POINTS_DEF: list[dict[str, Any]] = [
    {
        'id': 901,
        'code': 'fire_case.topic.01',
        'title': '工业建筑防火与防爆',
        'group': '建筑防火案例',
        'chapter': '第一篇 建筑防火案例分析',
        'regex': r'厂房|仓库|中间仓库|中间储罐|甲类|乙类|丙类|丁类|戊类|防爆|泄压面积|生产火灾危险性|储存物品',
    },
    {
        'id': 902,
        'code': 'fire_case.topic.02',
        'title': '民用建筑防火与平面布置',
        'group': '建筑防火案例',
        'chapter': '第一篇 建筑防火案例分析',
        'regex': r'建筑分类|一类高层|二类高层|多层公共|商业服务网点|防火分区|耐火等级|防火隔墙|防火墙|平面布置|卡拉\s*OK|儿童活动|老年人照料|锅炉房|柴油发电机|燃气|厨房',
    },
    {
        'id': 903,
        'code': 'fire_case.topic.03',
        'title': '安全疏散与避难设施',
        'group': '建筑防火案例',
        'chapter': '第一篇 建筑防火案例分析',
        'regex': r'安全出口|疏散楼梯|防烟楼梯间|封闭楼梯间|剪刀楼梯|避难间|避难层|防火门|前室|合用前室|疏散距离|疏散宽度|袋形走道|门禁|客梯.*疏散',
    },
    {
        'id': 904,
        'code': 'fire_case.topic.04',
        'title': '灭火救援设施',
        'group': '建筑防火案例',
        'chapter': '第一篇 建筑防火案例分析',
        'regex': r'消防车道|登高操作场地|消防救援口|消防救援窗|灭火救援窗|消防电梯|灭火救援设施',
    },
    {
        'id': 905,
        'code': 'fire_case.topic.05',
        'title': '建筑装修与外保温防火',
        'group': '建筑防火案例',
        'chapter': '第一篇 建筑防火案例分析',
        'regex': r'装修材料|顶棚|墙面|地面|外墙外保温|保温材料|铝塑板|酚醛|聚苯乙烯|防护层|外墙装饰|燃烧性能|B1级|B2级',
    },
    {
        'id': 906,
        'code': 'fire_case.topic.06',
        'title': '消防给水及消火栓系统',
        'group': '消防设施应用案例',
        'chapter': '第二篇 消防设施应用案例分析',
        'regex': r'消火栓|消防水泵|消防水池|高位消防水箱|水泵接合器|稳压泵|市政供水|转输|减压水箱|干式消火栓|消防水泵控制柜|水泵控制柜|流量开关|低压压力开关',
    },
    {
        'id': 907,
        'code': 'fire_case.topic.07',
        'title': '自动喷水灭火系统',
        'group': '消防设施应用案例',
        'chapter': '第二篇 消防设施应用案例分析',
        'regex': r'自动喷水|喷淋|洒水喷头|湿式报警阀|预作用|干式报警阀|雨淋阀|水力警铃|水流指示器|末端试水|通透性吊顶|快速响应|隐蔽式|流量系数|PVC-C',
    },
    {
        'id': 908,
        'code': 'fire_case.topic.08',
        'title': '火灾自动报警系统',
        'group': '消防设施应用案例',
        'chapter': '第二篇 消防设施应用案例分析',
        'regex': r'火灾自动报警|火灾报警控制器|感烟|感温|线型光束|手动火灾报警按钮|图形显示装置|声光警报|火灾警报器|应急广播|联动控制|防火门监控|非消防电源|控制模块|回路总线',
    },
    {
        'id': 909,
        'code': 'fire_case.topic.09',
        'title': '防烟与排烟系统',
        'group': '消防设施应用案例',
        'chapter': '第二篇 消防设施应用案例分析',
        'regex': r'排烟|防烟|加压送风|挡烟垂壁|排烟防火阀|280℃|(?:前室|楼梯间|走道|余压|送风).{0,8}压差|压差.{0,6}Pa|风速|风量|送风口|可开启外窗|防风雨篷|防烟分区',
    },
    {
        'id': 910,
        'code': 'fire_case.topic.10',
        'title': '气体、泡沫与干粉灭火系统',
        'group': '消防设施应用案例',
        'chapter': '第二篇 消防设施应用案例分析',
        'regex': r'气体灭火|七氟丙烷|IG541|二氧化碳|CO2|选择阀|驱动气瓶|储瓶|集流管|模拟喷气|模拟启动|泄压口|低泄高封阀|喷放指示灯|泡沫-水喷淋|泡沫液|泡沫比例',
    },
    {
        'id': 911,
        'code': 'fire_case.topic.11',
        'title': '建筑灭火器配置与维护',
        'group': '消防设施应用案例',
        'chapter': '第二篇 消防设施应用案例分析',
        'regex': r'灭火器|MF/ABC|送修|报废|灭火级别|铭牌|筒体|翻盖',
    },
    {
        'id': 912,
        'code': 'fire_case.topic.12',
        'title': '消防应急照明与疏散指示',
        'group': '消防设施应用案例',
        'chapter': '第二篇 消防设施应用案例分析',
        'regex': r'应急照明|疏散指示|标志灯|集中电源|持续应急工作时间|蓄电池|应急启动',
    },
    {
        'id': 913,
        'code': 'fire_case.topic.13',
        'title': '消防供配电与电气防火',
        'group': '消防设施应用案例',
        'chapter': '第二篇 消防设施应用案例分析',
        'regex': r'电气火灾监控|剩余电流|备电故障|供配电|配电箱|用电管理|电动自行车.*充电|负荷',
    },
    {
        'id': 914,
        'code': 'fire_case.topic.14',
        'title': '消防安全管理与隐患整改',
        'group': '消防安全管理案例',
        'chapter': '第三篇 消防安全管理案例分析',
        'regex': r'消防安全管理|防火巡查|应急疏散预案|演练|动火|消防档案|告知承诺|公众聚集场所|重大火灾隐患|法律责任|延伸调查|立案查处|消防控制室.*值班|微型消防站|补漆|涂漆|油漆|易燃液体|隐患整改|防范措施|原料.{0,6}半成品',
    },
    {
        'id': 915,
        'code': 'fire_case.topic.15',
        'title': '消防设施维保检测与验收',
        'group': '消防安全管理案例',
        'chapter': '第三篇 消防安全管理案例分析',
        'regex': r'消防技术服务机构|维护保养|年度检测|从业条件|执业行为|挂牌|标识|检测技术规程|GB/T\s*44481|XF\s*503',
    },
    {
        'id': 916,
        'code': 'fire_case.topic.16',
        'title': '火灾风险评估与性能化设计',
        'group': '消防安全评估案例',
        'chapter': '第四篇 消防安全评估案例分析',
        'regex': r'火灾风险评估|性能化设计|ASET|RSET|热释放速率',
    },
]

# 各年主观题 3 道大题目标总分（确保每年客观+主观严格等于 120.0 分）
SUBJECTIVE_CASE_TARGETS: dict[tuple[str, int], int] = {
    ('2026', 4): 24,
    ('2026', 5): 24,
    ('2026', 6): 24,
    ('2025', 4): 24,
    ('2025', 5): 24,
    ('2025', 6): 24,
    ('2024', 4): 24,
    ('2024', 5): 24,
    ('2024', 6): 24,
    # 2023: 23 obj (46pt) + 24 + 24 + 26 = 120pt（修正原PDF大标题“每题25分共75分”导致的121分误差）
    ('2023', 4): 24,
    ('2023', 5): 24,
    ('2023', 6): 26,
    # 2022: 23 obj (46pt) + 24 + 25 + 25 = 120pt（原PDF大标题误写21道客观题）
    ('2022', 4): 24,
    ('2022', 5): 25,
    ('2022', 6): 25,
    # 2021: 21 obj (42pt) + 26 + 26 + 26 = 120pt
    ('2021', 4): 26,
    ('2021', 5): 26,
    ('2021', 6): 26,
}

# 2023 案例四（原第24题）卷面明确标注的小题分值（4+5+3+4+3+5 = 24分）
OFFICIAL_SUB_SCORES: dict[tuple[str, int, int], float] = {
    ('2023', 4, 1): 4.0,
    ('2023', 4, 2): 5.0,
    ('2023', 4, 3): 3.0,
    ('2023', 4, 4): 4.0,
    ('2023', 4, 5): 3.0,
    ('2023', 4, 6): 5.0,
}

# 经人工核验与现行消防规范复核的勘误/提示（15 题，全部保持 verification_pending 非隔离）
MANUAL_NOTICES: dict[str, dict[str, str]] = {
    'fire-case|2026|C4-S2': {
        'level': 'verification_pending',
        'label': '原卷排版已修复（已复核）',
        'detail': '已修复原题源参考答案断行错位（原为“（1）地上：1个防火分区地下一层。（2）2个防火分区”），按现行 GB 55037-2022 §4.3.16（无自喷前提）整理为地上各层1个、地下一层2个（设备用房1000m²、管理用房500m²）、地下二层1个（普通车道汽车库1500m²）。另提示：背景中“2个商业服务网点跨地下一层至地上二层”不符合 GB 55037-2022 §4.3.2(4)。',
    },
    'fire-case|2026|C4-S5': {
        'level': 'verification_pending',
        'label': '数据差异已复核',
        'detail': '原题源背景与答案中合用前室净尺寸存在差异（背景 5.8m×2.2m=12.76m²，原答案 5.0m×2.2m=11.00m²）。依据 GB 55037-2022 §4.3.2(2)、§2.2.8(2) 与 GB 50016-2014(2018) §5.5.28(2)(4)，剪刀楼梯梯段间隔墙应不低于1.00h，合用前室使用面积应不小于12.0m²且短边不小于2.4m：按背景尺寸仅短边不达标，按答案尺寸则面积与短边均不达标。',
    },
    'fire-case|2026|C4-S6': {
        'level': 'verification_pending',
        'label': '答案口径提示（已复核）',
        'detail': '原题源参考答案仅列出灭火救援设施（消防车道、登高操作场地、灭火救援窗，对应 GB 55037-2022 §3.4.3 / §3.4.6 / §2.2.3）。依据现行规范，自评时还应补充：消防水泵接合器（§8.1.12(2)(8)）、地下二层停车数大于10辆汽车库自动灭火系统（§8.1.10；49m住宅未超100m不强制）、加压送风楼梯间顶部常闭式应急排烟窗（§2.2.4）及火灾自动报警系统（§8.3.2，联动防排烟或商业设施超标情形）等。',
    },
    'fire-case|2026|C5-S6': {
        'level': 'verification_pending',
        'label': '题干与答案差异（已复核）',
        'detail': '铭牌朝外与挂钩顶面离地不大于1.50m符合 GB 50140-2005 §5.1.3。原题源背景描述为“1具灭火器箱有破损”（应修复或更换箱体，不报废灭火器），参考答案误写为“1具灭火器筒体有凹坑”；依据 GB 55036-2022 §10.0.7～10.0.8（已废止 GB 50444-2008 §5.3.2），仅筒体锈蚀面积不小于1/3且表面有凹坑、或明显变形及机械损伤严重时须强制报废并等效替换。',
    },
    'fire-case|2025|C1-Q8': {
        'level': 'verification_pending',
        'label': '规范版本复核（GB 35181-2025）',
        'detail': '现行《重大火灾隐患判定规则》（GB 35181-2025，2025年11月施行）已替代原 GB 35181-2017。经对照复核，A（地上与地下疏散楼梯未防火分隔）、B（人员密集场所彩钢夹芯板芯材低于A级）、D（室内消火栓与自喷水泵均无法正常启动且联动失效）及E（门诊楼地下室顶棚采用B1级装修材料）在现行口径下仍属重大火灾隐患判定要素，C项为综合保障楼而非门诊楼或病房楼，原答案 ABDE 维持有效。',
    },
    'fire-case|2023|C6-S1': {
        'level': 'verification_pending',
        'label': '分值平衡与规范说明',
        'detail': '原 2023 年 PDF 大标题误标“每题 25 分共 75 分”，本卷按实际小题分值 24+24+26=74 分与 23 道客观题（46 分）配平为 120 分。另经复核，GB 50261-2017 末端试水 0.94～1.5L/s 放水检测及水力警铃故障分析口径现行有效。',
    },
    'fire-case|2022|C1-Q2': {
        'level': 'verification_pending',
        'label': '规范口径细化（已复核）',
        'detail': '原 GB 50116-2013 §11.2.2 强条已被 GB 55036-2022 废止；依据现行 GB 55036-2022 §12.0.16，供电线路与消防联动控制线路应采用燃烧性能不低于 B2 级的耐火铜芯电线电缆，报警总线等传输线路应采用燃烧性能不低于 B2 级的铜芯电线电缆。明敷穿金属管（GB 50116 §11.2.3）与总线短路隔离器不超32点（GB 55036 §12.0.4）仍有效，历史真题答案 BCDE 维持不变。',
    },
    'fire-case|2022|C1-Q6': {
        'level': 'verification_pending',
        'label': '新旧规范口径提示',
        'detail': '原 GB 50016 §10.1.5 强条已废止并整合至 GB 55037-2022 §10.1.4 及表 10.1.4；参照 GB 51309-2018 §3.2.4（大于100m民建不小于1.5h，医疗/养老/大于100000m²公建/大于20000m²地下不小于1.0h，其他不小于0.5h），本题涉考5栋高校建筑（最高60m、最大62000m²）均按不小于0.5h核定，答案 BCDE 不变（建议对照官方版表 10.1.4 复核附表细节）。',
    },
    'fire-case|2022|C2-Q8': {
        'level': 'verification_pending',
        'label': '规范附表说明（已修正算式）',
        'detail': 'GB 51251-2017 表 4.2.4 与 §4.2.2 现行有效：防烟分区最大允许面积与长边最大允许长度为净高≤3m取500m²/24m，3m＜H≤6m取1000m²/36m，H＞6m取2000m²/60m。另已修正原解析 D 项算式瑕疵（吊顶开孔率20%≤25%，应取吊顶下净高4.5m而非层高5.4m，600mm≥max(4.5m×10%, 500mm)=500mm，结论不变）。',
    },
    'fire-case|2022|C2-Q9': {
        'level': 'verification_pending',
        'label': '规范已复核（答案有效）',
        'detail': '原解析误标“部分考点已过期”，实际仅为强条迁移：现行 GB 55036-2022 §11.2.5 仍规定前室/合用前室余压 25Pa～30Pa、防烟楼梯间余压 40Pa～50Pa，§11.2.3 仍规定自然通风独立前室可开启外窗面积不小于2.0m²（合用前室不小于3.0m²），核心数值未变，原答案 BCDE 完全成立。',
    },
    'fire-case|2022|C3-Q18': {
        'level': 'verification_pending',
        'label': '规范已复核（答案有效）',
        'detail': '原 GB 50016 §6.2.7 强条已废止；现行 GB 55037-2022 §4.1.4(3) 要求油浸变压器室等设甲级防火门窗，普通通风空调机房与干式变配电室设在不低于2.00h隔墙上的门按 §6.4.3(8) 不低于乙级（地下室变配电室通向走道实务仍采用甲级），C 项甲级门高于底线仍合规；A 项厨房开口按 §4.1.3(2) 与 §6.4.8 核验，原答案 ABCD 不变。',
    },
    'fire-case|2022|C4-S5': {
        'level': 'verification_pending',
        'label': '规范更新修订',
        'detail': '现行 GB 55037-2022 §7.1.10(3)(4) 已替代旧规 GB 50016 §6.4.4(3)：取消首层允许设乙级防火门连通的规定，改为在直通室外地面的楼层采用耐火极限不低于2.00h且无开口的防火隔墙分隔，并在楼梯各楼层入口处均设明显标识。已按现行规范修订参考答案与评分要点（要点1、3对应 §7.1.10(2)、§4.1.7(4) 与 §4.1.8(3)）。',
    },
    'fire-case|2022|C5-S1': {
        'level': 'verification_pending',
        'label': '分值平衡与答案勘误',
        'detail': '原 2022 年 PDF 卷首误标客观题 21 道，实际收录 23 道（46 分）；主观题按 24+25+25=74 分平衡，使整卷总分保持 120 分。另经复核，原参考答案第⑥条“未设置消火栓按钮”与 GB 50974-2014 §11.0.19 冲突（消火栓按钮不宜作为直接启动消防水泵的开关，仅可作报警信号开关或启动干式消火栓系统快速启闭装置）；本题排查地上一层湿式消火栓未自动启泵，已移除第⑥条计分并按要点①～⑤重配4.0分。',
    },
    'fire-case|2022|C6-S1': {
        'level': 'verification_pending',
        'label': '分值平衡与规范说明',
        'detail': '原 2022 年 PDF 卷首误标客观题 21 道，实际收录 23 道（46 分）；主观题按 24+25+25=74 分平衡，使整卷总分保持 120 分。另经复核，依据 GB 55036-2022 §8.0.2（耐超压、密闭、门向疏散方向开启且自行关闭）与 GB 50370-2005 §3.2.5（围护结构及门窗不宜低于0.50h）；原 GB 50370 §3.2.7“净高2/3以上”仅针对七氟丙烷，本题 IG541 错在泄压口未设于外墙且被玻璃罩封堵。',
    },
    'fire-case|2021|C6-S3': {
        'level': 'verification_pending',
        'label': '规范更新修订',
        'detail': '现行 GB 55037-2022 §4.2.2(3) 已替代旧规 GB 50016 §3.3.5：丙类厂房内仅允许设置直接服务于生产的办公室、休息室等辅助用房，防火隔墙耐火极限由2.50h调整为不低于2.00h，楼板不低于1.00h，至少设1个独立安全出口；连通门窗耐火性能依 §6.4.3(8) 不应低于乙级（建筑高度大于100m时为甲级）。已按现行口径修订参考答案并移除原卷过期水印评分要点。',
    },
}

# 经人工质量审计与规范复核重切的主观题原子评分要点（19 题：总分精确等于 maxScore，步长 0.5 分）
MANUAL_RUBRIC_OVERRIDES: dict[str, list[tuple[str, float]]] = {
    'fire-case|2026|C4-S2': [
        ('（1）地上各层：每层至少划分1个防火分区', 1.5),
        ('（2）地下一层：至少划分2个防火分区（设备用房1000m²、管理用房500m²）', 1.0),
        ('（3）地下二层：至少划分1个防火分区（普通车道汽车库1500m²）', 1.5),
    ],
    'fire-case|2026|C4-S3': [
        ('住宅部分与非住宅部分之间应采用耐火极限不低于2.00h且无开口的防火隔墙完全分隔', 2.0),
        ('住宅部分与非住宅部分之间应采用耐火极限不低于2.00h的不燃性楼板完全分隔', 2.0),
    ],
    'fire-case|2026|C4-S5': [
        ('住宅部分与商业服务网点部分的疏散楼梯不能共用', 1.0),
        ('理由：住宅部分与非住宅部分的安全出口和疏散楼梯应分别独立设置', 1.0),
        ('问题①：剪刀楼梯梯段之间的防火隔墙耐火极限为0.5h，低于1.00h，不符合要求', 1.0),
        ('问题②：楼梯间前室与消防电梯前室合用，合用前室短边2.2m小于2.4m，不符合要求（背景5.8m×2.2m=12.76m²，原答案5.0m×2.2m=11.00m²）', 1.0),
    ],
    'fire-case|2026|C5-S2': [
        ('（1）钢丝拉绳损坏或松脱；处理：更换或重新紧固钢丝拉绳', 1.0),
        ('（2）手动启动装置损坏或卡死；处理：检修或更换手动启动装置', 1.0),
        ('（3）排烟阀执行机构锈蚀、叶片卡阻；处理：清理障碍物、除锈润滑或更换执行机构', 1.0),
        ('（4）排烟阀本身质量缺陷或变形；处理：更换合格的排烟阀并重新测试', 1.0),
    ],
    'fire-case|2026|C5-S3': [
        ('（1）原因：反馈线路故障；处理：更换或修复反馈线路', 0.5),
        ('（2）原因：反馈模块故障；处理：更换反馈模块', 0.5),
        ('（3）原因：风机控制柜故障；处理：检修风机控制柜', 1.0),
        ('（4）原因：风机故障；处理：检修或更换风机', 1.0),
        ('（5）原因：控制柜未通电；处理：恢复控制柜供电', 0.5),
        ('（6）原因：电磁干扰；处理：消除电磁干扰', 0.5),
    ],
    'fire-case|2026|C6-S3': [
        ('（1）管材选用与连接：泳池区域属轻危险级湿式系统且管径DN≤50mm（不大于DN80），采用氯化聚氯乙烯（PVC-C）管材并配套快速响应喷头本身合规；但PVC-C管道应采用专用胶粘剂承插粘接，不宜随意采用卡箍连接，且不应穿越防火分区', 1.5),
        ('（2）室内消防管道设计及安装因素：应考虑系统工作压力、管道与环境介质的耐腐蚀能力（泳池潮湿含氯环境）、连接方式与抗震及支吊架设置、无吊顶顶板平整度或吊顶耐燃性及防冻保温措施', 1.5),
        ('（3）若涉及室外或埋地消防给水管道，还应考虑覆土深度、土壤性质以及土壤、建筑基础、机动车和铁路等附加荷载的影响', 1.0),
    ],
    'fire-case|2026|C6-S6': [
        ('（1）查看消防水箱的有效容积符合要求', 0.5),
        ('（2）出水管有止回阀', 0.5),
        ('（3）查验水箱的补水设施不大于8h', 0.5),
        ('（4）对于严寒和寒冷地区，查看消防水箱及其相关附件的防冻设施是否完好', 1.0),
        ('（5）查看就地水位显示装置及消防控制室或值班室的水箱水位显示装置是否正常', 1.0),
        ('（6）核查露天设置的消防水箱的人孔、进出口水管阀门的保护措施', 0.5),
    ],
    'fire-case|2025|C6-S3': [
        ('存在的问题：（1）屋顶水箱进水管阀门关闭', 0.5),
        ('存在的问题：（2）水箱水位在箱体1/2处', 0.5),
        ('保证措施：（1）设置有效容积满足规范要求的高位消防水箱', 0.5),
        ('保证措施：（2）高位消防水箱出水管应位于最低水位以下', 0.5),
        ('保证措施：（3）进水管应设置带有指示启闭装置的阀门，确保处于开启状态', 0.5),
        ('保证措施：（4）进水管管径应满足8h充满水的要求且不应小于DN32，宜设液位阀或浮球阀', 0.5),
        ('保证措施：（5）消防控制柜或控制盘应能显示高水位、低水位报警信号及正常水位', 0.5),
        ('保证措施：（6）显著位置悬挂“消防用水严禁挪用”警示牌；（7）合用水箱时确保消防水量不被占用', 0.5),
    ],
    'fire-case|2025|C6-S6': [
        ('可用喷头类型：（1）采用标准覆盖面积洒水喷头', 0.5),
        ('可用喷头类型：（2）采用标准响应喷头、特殊响应喷头或快速响应喷头', 0.5),
        ('可用喷头类型：（3）采用流量系数不小于80的喷头', 0.5),
        ('可用喷头类型：（4）通透面积占吊顶总面积比例大于70%时，喷头设于吊顶上方，采用直立型喷头', 0.5),
        ('可用喷头类型：（5）通透面积占吊顶总面积比例不大于70%时，吊顶上方采用直立型喷头，下方采用下垂型喷头', 0.5),
        ('应考虑的因素：（1）喷头安装方式、覆盖面积、设置场所火灾危险等级、布置形式和障碍物影响', 0.5),
        ('应考虑的因素：（2）有无吊顶、吊顶类型、障碍物影响及梁的类型、间距和高度', 0.5),
        ('应考虑的因素：（3）闷顶和技术夹层内的净空高度、配电线路保护、风管保温材料和可燃物情况', 0.5),
    ],
    'fire-case|2024|C5-S3': [
        ('前室与疏散走道之间的压差应为25Pa～30Pa', 1.5),
        ('原因1：电源电压低、达不到转速或风机故障', 0.5),
        ('原因2：管道内调节阀门开度不足', 0.5),
        ('原因3：风管、软连接破损或连接口漏气', 0.5),
        ('原因4：风管过长或配用的风机风量过小', 0.5),
        ('原因5：风口开启过多', 0.5),
    ],
    'fire-case|2024|C5-S4': [
        ('原因1：执行器损坏', 1.5),
        ('原因2：叶片转轴锈死', 1.5),
        ('原因3：阀体内有异物，卡住叶片', 1.0),
    ],
    'fire-case|2024|C6-S1': [
        ('（1）编号1：消防水池；功能：储存火灾延续时间内所需的消防用水量', 1.0),
        ('（2）编号2：消防水泵；功能：为室内消火栓系统提供满足设计流量与扬程的加压消防用水', 0.5),
        ('（3）编号3：消防水泵接合器；功能：供消防车向室内消防给水管网加压补水', 1.0),
        ('（4）编号4：高位消防水箱；功能：储存火灾初期消防用水，并维持最不利点静水压力', 1.0),
        ('（5）编号5：稳压泵；功能：平时维持消防给水管网处于准工作压力状态，弥补管网渗漏', 0.5),
    ],
    'fire-case|2024|C6-S6': [
        ('（1）检测内容①：查看消防水泵控制柜的仪表、指示灯、控制按钮和标识', 1.0),
        ('（2）检测内容②：模拟主泵故障，查看自动切换启动备用泵情况，同时查看仪表及指示灯显示', 1.5),
        ('（3）检测结果判断及理由：检测结果错误，消防水泵控制柜设置在专用消防水泵控制室时防护等级不应低于IP30，设在消防水泵房内时防护等级不应低于IP55', 1.5),
    ],
    'fire-case|2023|C5-S5': [
        ('火灾隐患（1）：外墙保温采用B1级阻燃型聚苯乙烯板不正确，人员密集场所应采用不低于A级保温材料', 1.0),
        ('火灾隐患（2）：首层防护层厚度10mm不正确，应不小于15mm', 1.0),
        ('整改（1）：报上级主管人员', 0.5),
        ('整改（2）：消防安全管理人或部门消防安全责任人组织对报告的火灾隐患进行认定，并对整改情况进行确认', 0.5),
        ('整改（3）：在火灾隐患整改期间，应采取相应的安全保障措施', 1.0),
    ],
    'fire-case|2023|C6-S3': [
        ('常开阀门：6水流指示器前信号阀，12供水侧信号阀', 1.0),
        ('常闭阀门：4末端试水装置试水阀，13试水阀，8泡沫液控制阀', 1.0),
        ('措施（1）：报警阀进出口的控制阀应采用信号阀，不采用信号阀时应设锁定阀位的锁具', 1.0),
        ('措施（2）：水流指示器前应采用信号阀', 1.0),
    ],
    'fire-case|2022|C4-S5': [
        ('（1）地下采用封闭楼梯间，不正确。理由：室内地面与室外出入口地坪高差大于10m或3层及以上的地下、半地下建筑（室），应采用防烟楼梯间', 1.5),
        ('（2）地上地下共用楼梯间未做分隔，不正确。理由：按现行GB 55037-2022 §7.1.10(3)(4)，地下与地上楼层的疏散楼梯间应在直通室外地面的楼层采用耐火极限不低于2.00h且无开口的防火隔墙分隔，并在楼梯各楼层入口处均设置明显标识', 1.5),
        ('（3）消控室、消防水泵房疏散门未直通室外，不正确。理由：应直通室外或安全出口', 1.0),
    ],
    'fire-case|2022|C5-S1': [
        ('①水泵低压压力开关和高位水箱流量开关设定值错误或者存在故障', 1.0),
        ('②水泵控制柜故障或者设置在手动状态', 0.5),
        ('③水泵故障或者水泵主电源故障', 0.5),
        ('④消防水泵控制线路故障', 1.0),
        ('⑤出水干管低压压力开关和高位水箱流量开关到水泵控制柜之间的线路存在故障', 1.0),
    ],
    'fire-case|2022|C5-S3': [
        ('应选用直立型洒水喷头', 2.0),
        ('或选用干式下垂型洒水喷头', 2.0),
    ],
    'fire-case|2021|C6-S3': [
        ('（1）丙类厂房内不应设置宿舍，仅允许设置直接服务于生产的办公室、休息室等辅助用房', 1.0),
        ('（2）应采用耐火极限不低于2.00h的防火隔墙（旧规2.50h）和不低于1.00h的楼板与厂房内其他部位分隔', 1.0),
        ('（3）应设置至少1个独立的安全出口', 1.0),
        ('（4）隔墙上需开设连通门、窗时，应采用防火门、防火窗；依GB 55037-2022 §6.4.3(8)，耐火性能不应低于乙级防火门（建筑高度大于100m时为甲级）', 1.0),
    ],
}


def strip_page_markers_and_footers(raw: str) -> str:
    """移除 <<<PAGE N>>> 标记与独立页码行（如 `1 / 18` 或纯数字页脚）。"""
    # 移除 2026 PDF 的三行页码 `1\n / \n18`
    raw = re.sub(r'\n\s*\d{1,2}\s*\n\s*/\s*\n\s*18\s*\n', '\n', raw)
    # 移除 <<<PAGE N>>>
    raw = re.sub(r'\n?<<<PAGE \d+>>>\n?', '\n', raw)
    # 移除单行页码（如 `第 12 页`、`12/95`）
    raw = re.sub(r'^\s*\d{1,2}\s*/\s*\d{1,2}\s*$', '', raw, flags=re.M)
    return raw


def clean_ocr_text(text: str) -> str:
    """清理常见 OCR/排版瑕疵与网校水印，保留规范语义。"""
    s = text.replace('\u3000', ' ').replace('\u2003', ' ').replace('\xa0', ' ')
    # 移除网校广告标签
    s = re.sub(r'【\s*233\s*网校独家解析\s*】\s*', '', s)
    s = re.sub(r'【\s*233\s*网校参考答案\s*】\s*[A-Ea-e,，、\s]*', '', s)
    s = re.sub(r'【\s*解析\s*】\s*[:：]?\s*', '', s)
    # 修复 OCR 编号 1" -> 1#（保留 "CO2" / "N2" / "119" 等成对引号）
    s = re.sub(r'(?<!CO)(?<!N)(?<!11)(\d)"(?=[避展驱楼号四一二三、，,。\-~～至）\)]|\s*CO2)', r'\1#', s)
    s = s.replace('洒水喷头头', '洒水喷头')
    s = s.replace('警铃声声强', '警铃声强')
    s = s.replace('喷头与顶板的距不大于', '喷头与顶板的距离不大于')
    s = s.replace('对整改情况的进行确认', '对整改情况进行确认')
    s = s.replace('地下、半地下建筑（室）室', '地下、半地下建筑（室）')
    s = s.replace('不正确（可写）。', '不正确。')
    s = s.replace('GB S0016', 'GB 50016').replace('2893.25m2：地下', '2893.25m2；地下').replace('GBS0016', 'GB 50016')
    s = s.replace('灯其进行检查', '灯具进行检查')
    s = s.replace('符合标准要的有', '符合标准要求的有')
    s = s.replace('0.20Mpas', '0.20MPa').replace('0.22Mpa', '0.22MPa')
    s = s.replace('窗琨的钢化玻璃窗', '窗框的钢化玻璃窗')
    s = s.replace('5.0mx2.0m', '5.0m×2.0m').replace('5.2mx5.0m', '5.2m×5.0m')
    s = s.replace('3.0mx2.0m', '3.0m×2.0m').replace('20mx10m', '20m×10m').replace('80mx10m', '80m×10m')
    s = s.replace('确应急照明灯具频繁启动', '应急照明灯具频繁启动')
    s = s.replace('员密集场所内严禁', '人员密集场所内严禁')
    s = s.replace('相通的”均应采用', '相通的门均应采用')
    # 合并 PDF 硬换行：在中文/标点之间去除多余换行与多余空格
    lines = [ln.strip() for ln in s.splitlines()]
    merged: list[str] = []
    for ln in lines:
        if not ln:
            continue
        # 段落起始标记：保留分段
        if merged and re.match(
            r'^(（[0-9一二三四五六七八九十]+）|\([0-9]+\)|[①②③④⑤⑥⑦⑧⑨⑩]|[0-9]+[）\)]|问题\s*[0-9]+|[A-E]\s*选项|综上所述|【)',
            ln,
        ):
            merged.append('\n' + ln)
        elif merged:
            prev = merged[-1]
            # 若上一行以 ASCII 字母/数字结尾且本行以 ASCII 字母/数字开头，补一个空格
            if re.search(r'[A-Za-z0-9]$', prev) and re.match(r'^[A-Za-z0-9]', ln):
                merged[-1] = prev + ' ' + ln
            else:
                merged[-1] = prev + ln
        else:
            merged.append(ln)
    out = ''.join(merged)
    # 规范中文间多余单空格（保留英文/数字间的必要空格）
    out = re.sub(r'(?<=[\u4e00-\u9fff，。；：！？、（）《》【】])\s+(?=[\u4e00-\u9fff，。；：！？、（）《》【】])', '', out)
    out = re.sub(r'[ \t]{2,}', ' ', out)
    out = out.replace('。。', '。')
    out = re.sub(r'\n{3,}', '\n\n', out)
    return out.strip()


def clean_case_body(text: str) -> str:
    """清理案例背景正文，尽量保留自然段落便于分栏阅读。"""
    s = text.replace('\u3000', ' ').replace('\u2003', ' ').replace('\xa0', ' ')
    s = re.sub(r'(?<!CO)(?<!N)(?<!11)(\d)"(?=[避展驱楼号四一二三、，,。\-~～至）\)]|\s*CO2)', r'\1#', s)
    s = s.replace('“乙公司"', '“乙公司”')
    s = s.replace('GB S0016', 'GB 50016')
    s = s.replace('0.20Mpas', '0.20MPa').replace('0.22Mpa', '0.22MPa')
    s = s.replace('窗琨的钢化玻璃窗', '窗框的钢化玻璃窗')
    s = s.replace('5.0mx2.0m', '5.0m×2.0m').replace('5.2mx5.0m', '5.2m×5.0m').replace('3.0mx2.0m', '3.0m×2.0m')
    # 去掉开头的“1、根据材料，回答 1-8 题”之类引导语
    s = re.sub(
        r'^(?:\d+\s*[、\.]\s*)?(?:案例\s*\d+-\d+\s*[一二三四五六]?|根据(?:下列|以下|下面)?(?:背景)?(?:材料|资料)[，,]?\s*回答(?:问)?\s*\d+[-~～]\d+\s*题(?:\s*[（(][^）)]*[）)])?)\s*[。：:]?\s*',
        '',
        s.strip(),
    )
    # 去掉尾部“根据以上材料，回答下列问题...”
    s = re.sub(
        r'根据(?:以?上|下列|以下)?材料[，,]?\s*回答下列问题[\s\S]{0,120}$',
        '',
        s.strip(),
    )
    # 去掉前置大题号如 `25、` `17、` `1、`
    s = re.sub(r'^\d{1,2}\s*[、\.]\s*', '', s.strip())
    lines = [ln.strip() for ln in s.splitlines()]
    paras: list[str] = []
    for ln in lines:
        if not ln:
            continue
        is_new_para = bool(
            re.match(
                r'^(（[0-9一二三四五六七八九十]+）|\([0-9]+\)|[0-9]+[）\)]|[①②③④⑤⑥⑦⑧⑨⑩]|202\d年|表\s*\d+-\d+|图\s*\d+-\d+|对.{2,16}进行|检查发现|测试发现|火灾发生)',
                ln,
            )
        )
        if not paras:
            paras.append(ln)
        elif is_new_para:
            paras.append(ln)
        elif paras[-1].endswith(('。', '：', ':', '；')) and len(paras[-1]) > 140:
            paras.append(ln)
        else:
            if re.search(r'[A-Za-z0-9]$', paras[-1]) and re.match(r'^[A-Za-z0-9]', ln):
                paras[-1] += ' ' + ln
            else:
                paras[-1] += ln
    out = '\n\n'.join(paras)
    out = re.sub(r'(?<=[\u4e00-\u9fff，。；：！？、（）《》【】])\s+(?=[\u4e00-\u9fff，。；：！？、（）《》【】])', '', out)
    out = re.sub(r'[ \t]{2,}', ' ', out)
    return out.strip()


def clean_stem(text: str) -> str:
    s = clean_ocr_text(text).replace('\n', ' ')
    s = re.sub(r'^\d{1,2}\s*[、\.．]\s*', '', s).strip()
    # 移除尾部遗留空括号规范化
    s = re.sub(r'[（(]\s*[）)]', '（ ）', s)
    # 防止以 '(' 结尾触发 dataContract 截断报错
    s = re.sub(r'[（(]$', '', s).strip()
    return s


def parse_options_block(block: str) -> tuple[str, list[dict[str, str]]]:
    """将单道客观题文本拆分为 (stem, options[A..E])。"""
    # 在行首或空白后匹配 A. / A． / A、 / B. ... E.
    pattern = re.compile(r'(?:^|\n)\s*([A-E])\s*[\.．、]\s*')
    matches = list(pattern.finditer(block))
    if len(matches) < 4:
        # 宽松匹配同行选项
        pattern2 = re.compile(r'(?:^|[\s。；）)])([A-E])\s*[\.．、]\s*')
        matches = list(pattern2.finditer(block))
    # 选取按 A, B, C, D(, E) 顺序连续出现的一组
    ordered: list[re.Match[str]] = []
    expected_letters = ['A', 'B', 'C', 'D', 'E']
    idx = 0
    for m in matches:
        if idx < len(expected_letters) and m.group(1) == expected_letters[idx]:
            ordered.append(m)
            idx += 1
    require(len(ordered) >= 4, f'选项解析失败（仅找到 {len(ordered)} 个）: {block[:200]}')
    stem_raw = block[: ordered[0].start()]
    opts: list[dict[str, str]] = []
    for i, m in enumerate(ordered):
        start = m.end()
        end = ordered[i + 1].start() if i + 1 < len(ordered) else len(block)
        opt_text = clean_ocr_text(block[start:end]).replace('\n', ' ').strip()
        opt_text = re.sub(rf'^{m.group(1)}\s*[\.．、]\s*', '', opt_text).strip()
        require(opt_text, f'空选项 {m.group(1)} in {block[:120]}')
        opts.append({'id': m.group(1), 'text': opt_text})
    return clean_stem(stem_raw), opts


def parse_answer_letters(raw: str) -> list[str]:
    letters = re.findall(r'[A-E]', raw.upper())
    seen: list[str] = []
    for ch in letters:
        if ch not in seen:
            seen.append(ch)
    return sorted(seen)


def extract_keywords(text: str) -> list[str]:
    """从单条评分要点中提取 2–5 个用于前端局部高亮的关键词/数值（无机械截断）。"""
    kws: list[str] = []
    seen: set[str] = set()

    def add(tok: str) -> None:
        t = tok.strip('，。；：！？（）()、 ')
        if not t or t in seen or len(t) < 2 or len(t) > 16:
            return
        seen.add(t)
        kws.append(t)

    # 1. 优先提取关键数字+单位 / 规范代号 / 型号（长单位优先并加字母边界，避免 30min/50mm 被截断为 30m/50m）
    for m in re.finditer(
        r'(?:\d+(?:\.\d+)?\s*(?:[~～\-]\s*\d+(?:\.\d+)?)?\s*(?:m²|㎡|m³|min(?![a-zA-Z])|mm(?![a-zA-Z])|m(?![a-zA-Z])|MPa|kPa|Pa(?![a-zA-Z])|L/s|℃|h(?![a-zA-Z])|s(?![a-zA-Z])|dB(?![a-zA-Z])|%|具|个|套|只|瓶|层|倍|级|A(?![a-zA-Z])|B(?![a-zA-Z])))|(?:IP\d{2})|(?:GB/?T?\s*\d{4,5}(?:-\d{4})?)|(?:MF/ABC\d+)|(?:IG541)|(?:CO2)|(?:PVC-C)|(?:K-ZST[A-Z]*\d+)',
        text,
    ):
        add(m.group(0).replace(' ', ''))
        if len(kws) >= 4:
            break

    # 2. 提取消防专业高频词
    domain_terms = [
        '一类高层', '二类高层', '多层公共', '耐火等级', '耐火完整性', '防火分区', '防火隔墙', '防火墙',
        '乙级防火门', '甲级防火门', '丙级防火门', '常开防火门', '常闭防火门', '防火门', '防火分隔', '防爆',
        '防烟楼梯间', '封闭楼梯间', '剪刀楼梯', '避难间', '合用前室', '安全出口', '袋形走道', '疏散通道', '安全疏散',
        '消防车道', '登高操作场地', '消防救援口', '消防救援窗', '灭火救援窗', '消防电梯', '停靠首层',
        '不燃材料', 'A级', 'B1级', 'B2级', '外墙外保温', '保温材料', '防护层', '吊顶', '净空高度', '闷顶', '技术夹层',
        '顶棚', '墙面', '地面', '厨房', '餐厅', '管道井', '可燃物', '油烟管道', '每季度清洗', '金属管道', '切断装置',
        '消火栓', '消防水泵控制柜', '消防水泵', '消防水池', '高位消防水箱', '屋顶水箱', '水泵接合器', '稳压泵',
        '止回阀', '信号阀', '信号蝶阀', '控制阀', '控制柜', '延迟器', '滴水孔板', '报警管路', '供水侧', '系统侧',
        '流量开关', '低压压力开关', '压力开关', '报警阀', '雨淋阀', '湿式报警阀', '预作用', '水力警铃', '水流指示器',
        '末端试水装置', '末端试水', '直立型', '下垂型', '隐蔽式', '快速响应', '干式下垂型', '洒水喷头', '闭式喷头', '流量系数',
        '粘接', '耐腐蚀', '支吊架', '防冻设施', '防冻措施', '水位显示', '有效容积', '补水设施', '人孔', '压力表',
        '工作压力', '出水压力', '超压', '快速排气阀', '进水管', '启闭装置', '市政给水管网', '输水干管', '引入管',
        '复位程序', '阀瓣', '阀座', '卡阻', '大面积泄漏', '防护等级', '仪表', '指示灯', '控制按钮', '标识',
        '排烟系统', '防烟系统', '机械加压送风', '机械排烟', '排烟风机', '排烟防火阀', '排烟阀', '排烟管道', '排烟口',
        '加压送风机', '加压送风口', '挡烟垂壁', '防烟分区', '可开启外窗', '防风雨篷', '风速', '风量', '风压', '压差',
        '补风', '风管', '软连接', '漏风', '钢丝拉绳', '手动启动装置', '运转平稳', '无噪声', '型号规格', '铭牌',
        '七氟丙烷', '选择阀', '启动气瓶', '电磁阀', '泄压口', '集流管', '模拟喷气', '误喷', '短路', '防护区',
        '法定充装机构', '密封膜片', 'O型圈', '充装许可', '充装压力', '泡沫液', '水成膜', '泡沫比例式混合器',
        '灭火器', '报废', '送修', '可燃气体', '燃气灶具', '燃气总阀门', '燃气管道', '自然通风', '自动灭火装置', '紧急切断',
        '应急照明', '集中电源', '手动应急启动', '持续应急工作时间', '电源转换',
        '火灾报警控制器', '消防联动控制器', '联动控制器', '联动控制', '声光报警装置', '输入输出模块', '反馈模块', '控制模块',
        '联动传输线路', '反馈线路', '总线控制盘', '总线隔离器', '信号线', '传输线路', '回路板', '地址编码',
        '备用电源', '主电源', '低压配电箱', '配电线路', '电压', '电动机', '机械应急启动', '消音', '火灾确认',
        '双电源切换', '流量压力检测装置', '手动快开阀', '过滤器和减压装置', '减压装置', '过滤器', '机械排风装置', '通风空调系统',
        '覆土深度', '土壤性质', '附加荷载', '铝塑板', '防风雨棚', '生产火灾危险性类别', '办公室', '休息室', '碰撞变形',
        '消防控制室', '值班室', '消防安全责任人', '消防安全管理人', '安全保障措施', '火灾隐患', '施工现场',
        '专人监护', '联动试验', '性能检测', '产品质量', '安装调试', '成品', '单独仓库', '地下二层', '疏散', '119', '警戒', '明火',
        '不正确', '正确', '不符合要求', '符合要求', '不能共用',
    ]
    positive_guarded = {'正确': '不正确', '符合要求': '不符合要求'}
    for term in domain_terms:
        neg_counterpart = positive_guarded.get(term)
        if neg_counterpart:
            matched = neg_counterpart not in seen and bool(
                re.search(rf'(?<!不)(?<!不能)(?<!未){re.escape(term)}', text)
            )
        else:
            matched = term in text
        if matched:
            add(term)
            if len(kws) >= 5:
                break

    generic_only = {'正确', '不正确', '符合要求', '不符合要求', '符合规定', '不符合规定', '错误', '存在问题'}
    stripped_core = re.sub(
        r'^[（(]?\d+[）).．、\s]*|^[①②③④⑤⑥⑦⑧⑨⑩]\s*|(?:原因|理由|处理|整改|问题|存在的问题|保证措施|应考虑的因素)\s*\d*[：:]\s*',
        '',
        text,
    ).strip()
    if not kws or (all(k in generic_only for k in kws) and len(stripped_core) > 6):
        # 按标点与多字/单字虚词边界切分完整中文词组，严禁机械 6 字硬切
        stop_words = {
            '正确', '不正确', '符合要求', '不符合要求', '符合规定', '不符合规定', '存在问题', '存在', '问题',
            '理由', '原因', '说明', '处理', '措施', '整改', '应该', '应当', '进行', '设置', '要求', '规定',
            '满足', '不满足', '合理', '不合理', '不能', '可以', '不应', '需要', '查看', '核查', '考虑',
            '编号', '功能', '符合', '不符合', '错误', '主要', '相关', '确保', '及时', '有效', '情况',
        }
        parts = re.split(
            r'(?:以及|并且|而且|但是|因此|所以|如果|予以|同时|然后|[，。；：、（）()【】\s与及和或的并且应须需不得可为由在将把向从对当若时是而被等])+',
            stripped_core,
        )
        for part in parts:
            p = part.strip('以是而被等时若')
            if 2 <= len(p) <= 10 and p not in stop_words and not re.match(r'^[\d.]+$', p):
                add(p)
                if len(kws) >= 5:
                    break
        if not kws:
            for m in re.finditer(r'[\u4e00-\u9fff]{2,8}', stripped_core):
                w = m.group(0).strip('以是而被等时若的')
                if len(w) >= 2 and w not in stop_words:
                    add(w)
                    if len(kws) >= 3:
                        break
    if not kws:
        add(text[:12])
    return kws[:5]


def allocate_half_scores(weights: list[float], target: float) -> list[float]:
    """按权重将 target 分配为 strictly > 0 的 0.5 分整数倍，总和精确等于 target。"""
    n = len(weights)
    target_units = int(round(target * 2))
    require(target_units >= n, f'无法为 {n} 条要点分配总分 {target}')
    total_w = sum(max(w, 0.1) for w in weights)
    raw_units = [max(w, 0.1) / total_w * target_units for w in weights]
    units = [max(1, int(math.floor(u))) for u in raw_units]
    diff = target_units - sum(units)
    if diff > 0:
        remainders = sorted(range(n), key=lambda i: raw_units[i] - units[i], reverse=True)
        for k in range(diff):
            units[remainders[k % n]] += 1
    elif diff < 0:
        for _ in range(-diff):
            candidates = [i for i in range(n) if units[i] > 1]
            best = min(candidates, key=lambda i: raw_units[i] - units[i])
            units[best] -= 1
    require(sum(units) == target_units)
    return [u / 2.0 for u in units]


def split_answer_into_points(ans_text: str) -> list[tuple[str, float | None]]:
    """将主观题参考答案拆分为评分要点列表 [(text, explicit_score_or_None), ...]。"""
    txt = ans_text.strip()
    # 去掉前缀“答：”“答案：”
    txt = re.sub(r'^(?:参考)?答案?\s*[:：]\s*', '', txt).strip()

    # 若含 2023 Q24 式内联分值标注 `(0.5分)` / `(1分)` / `(0.5)`，按显式分值切分（排除 `（1）（2）（3）` 序号）
    inline_score_re = re.compile(r'[（(]\s*(?:(\d+(?:\.5)?)\s*分|(\d+\.5))\s*[）)]')
    inline_hits = [
        m for m in inline_score_re.finditer(txt)
        if float(m.group(1) or m.group(2)) in {0.5, 1.0, 1.5, 2.0, 2.5, 3.0}
    ]
    if len(inline_hits) >= 2:
        pts: list[tuple[str, float | None]] = []
        cursor = 0
        for m in inline_hits:
            seg = txt[cursor : m.start()].strip(' ；;，,。:：\n')
            score = float(m.group(1) or m.group(2))
            cursor = m.end()
            if seg:
                pts.append((seg, score))
            elif pts:
                prev_t, prev_s = pts[-1]
                pts[-1] = (prev_t, (prev_s or 0) + score)
        tail = txt[cursor:].strip(' ；;，,。:：\n')
        if tail and len(tail) > 4 and pts:
            prev_t, prev_s = pts[-1]
            pts[-1] = (f'{prev_t}；{tail}', prev_s)
        if pts:
            return pts

    # 按常见序号（1）/(1)/①/1）/问题1 切分（不消费前导标点，避免黏连）
    marker_re = re.compile(
        r'(?:(?<=^)|(?<=[\s。；;!！:：\n，,]))(?=(?:（\d{1,2}）|\(\d{1,2}\)|[①②③④⑤⑥⑦⑧⑨⑩]|\d{1,2}[）\)]|问题\s*\d{1,2}\s*[:：\.、]))'
    )
    chunks = [c.strip(' \n；;。') for c in marker_re.split(txt) if c and c.strip(' \n；;。')]
    # 合并过短的引导前缀（如 “存在的问题：”、“应对集中控制型系统检查项目包括：”）到下一条
    merged: list[str] = []
    def is_intro(seg: str) -> bool:
        t = seg.strip()
        return len(t) <= 26 and t.endswith(('：', ':', '包括', '如下', '主要有', '有'))
    for c in chunks:
        if merged and is_intro(merged[-1]):
            merged[-1] = merged[-1].rstrip('：:') + '：' + c
        else:
            merged.append(c)
    chunks = [c for c in merged if len(c.strip()) >= 2]

    if len(chunks) <= 1:
        # 尝试按句号或分号拆分
        sub = [s.strip() for s in re.split(r'[；;。]\s*', txt) if len(s.strip()) >= 4]
        if len(sub) >= 2:
            chunks = sub
        else:
            # 再按顿号拆分（如“消防车道、消防车登高操作场地、消防救援窗”）
            sub2 = [s.strip() for s in re.split(r'[、，,]\s*', txt) if len(s.strip()) >= 2]
            chunks = sub2 if len(sub2) >= 2 else [txt]

    # 若单题要点超过 8 条，合并相邻短条以保持自评清单清晰（3–8 条最佳）
    while len(chunks) > 8:
        # 找相邻之和最短的一对合并
        best_i = min(range(len(chunks) - 1), key=lambda i: len(chunks[i]) + len(chunks[i + 1]))
        chunks[best_i : best_i + 2] = [f'{chunks[best_i]}；{chunks[best_i + 1]}']

    return [(c, None) for c in chunks]


def build_rubric(ans_text: str, max_score: float, source_key: str | None = None) -> list[dict[str, Any]]:
    """构建 0.5 分步长的评分要点数组，保证总分精确等于 max_score。"""
    if source_key and source_key in MANUAL_RUBRIC_OVERRIDES:
        override = MANUAL_RUBRIC_OVERRIDES[source_key]
        require(abs(sum(sc for _, sc in override) - max_score) < 1e-6, (
            f'MANUAL_RUBRIC_OVERRIDES 总分不匹配 {source_key}: {sum(sc for _, sc in override)} vs {max_score}')
        )
        return [
            {
                'id': f'r{idx}',
                'text': pt_text,
                'score': float(sc),
                'keywords': extract_keywords(pt_text),
            }
            for idx, (pt_text, sc) in enumerate(override, start=1)
        ]
    raw_points = split_answer_into_points(ans_text)
    max_items = int(round(max_score * 2))
    while len(raw_points) > max_items:
        best_i = min(range(len(raw_points) - 1), key=lambda i: len(raw_points[i][0]) + len(raw_points[i + 1][0]))
        t1, s1 = raw_points[best_i]
        t2, s2 = raw_points[best_i + 1]
        combined_s = (s1 + s2) if (s1 is not None and s2 is not None) else None
        raw_points[best_i : best_i + 2] = [(f'{t1}；{t2}', combined_s)]

    explicit_scores = [s for _, s in raw_points]
    if all(s is not None for s in explicit_scores):
        s_sum = sum(s for s in explicit_scores if s is not None)
        if abs(s_sum - max_score) < 1e-6:
            scores = [float(s) for s in explicit_scores if s is not None]
        else:
            scores = allocate_half_scores([float(s or 1.0) for s in explicit_scores], max_score)
    else:
        weights = [max(1.0, math.sqrt(len(t))) for t, _ in raw_points]
        scores = allocate_half_scores(weights, max_score)

    rubric: list[dict[str, Any]] = []
    for idx, ((pt_text, _), sc) in enumerate(zip(raw_points, scores), start=1):
        clean_pt = re.sub(r'\s+', ' ', pt_text).strip(' ；;')
        rubric.append(
            {
                'id': f'r{idx}',
                'text': clean_pt,
                'score': sc,
                'keywords': extract_keywords(clean_pt),
            }
        )
    return rubric


def assign_kp_ids(stem: str, answer_or_opts: str, explanation: str, case_content: str) -> list[int]:
    """按题内文本优先匹配 1–3 个最相关专题知识点 (901–916)，避免整案例跨系统标签噪音。"""
    local_scored: list[tuple[float, int]] = []
    bg_scored: list[tuple[float, int]] = []
    for kp in KNOWLEDGE_POINTS_DEF:
        rx = re.compile(kp['regex'], re.I)
        q_w = (
            3.0 * len(rx.findall(stem + ' ' + answer_or_opts))
            + 1.5 * len(rx.findall(explanation))
        )
        bg_w = 0.25 * len(rx.findall(case_content))
        if q_w > 0:
            # 仅对题内已命中的考点施加轻微背景加成用于打破平局，防止未提及系统串标
            local_scored.append((q_w + min(bg_w, 1.0), kp['id']))
        elif bg_w > 0:
            bg_scored.append((bg_w, kp['id']))
    if local_scored:
        local_scored.sort(key=lambda x: (-x[0], x[1]))
        top_w = local_scored[0][0]
        chosen = [local_scored[0][1]]
        for w, kid in local_scored[1:3]:
            if w >= max(3.0, top_w * 0.45):
                chosen.append(kid)
        return chosen
    if bg_scored:
        bg_scored.sort(key=lambda x: (-x[0], x[1]))
        return [bg_scored[0][1]]
    return [914]


def detect_notice(source_key: str, text_blob: str, year: str, case_no: int, sub_no: int | None) -> dict[str, str] | None:
    if source_key in MANUAL_NOTICES:
        return dict(MANUAL_NOTICES[source_key])
    if '考点已过期' in text_blob:
        return {
            'level': 'verification_pending',
            'label': '规范更新提示',
            'detail': '原题源解析标注该考点已过期或依据旧版规范命制，作答与复盘请以现行 GB 55037-2022 / GB 55036-2022 等通用规范为准。',
        }
    if '【新规规定】' in text_blob or '新规规定' in text_blob or '【新规】' in text_blob:
        return {
            'level': 'verification_pending',
            'label': '新旧规范口径提示',
            'detail': '原题源解析包含“新规规定”修订说明，请对照现行消防通用规范口径核验。',
        }
    if year == '2022' and case_no in (5, 6) and sub_no == 1:
        return {
            'level': 'verification_pending',
            'label': '分值平衡说明',
            'detail': '原 2022 年 PDF 卷首误标客观题 21 道，实际收录 23 道（46 分）；主观题按 24+25+25=74 分平衡，使整卷总分保持 120 分。',
        }
    if year == '2023' and case_no == 6 and sub_no == 1:
        return {
            'level': 'verification_pending',
            'label': '分值平衡说明',
            'detail': '原 2023 年 PDF 大标题误标“每题 25 分共 75 分”，本卷按实际小题分值 24+24+26=74 分与 23 道客观题（46 分）配平为 120 分。',
        }
    return None


CASE_TITLE_OVERRIDES: dict[str, str] = {
    '2023-C2': '案例二（客观不定项）· 电信综合楼',
    '2023-C4': '案例四（主观简答）· 高层商业综合楼',
    '2024-C5': '案例五（主观简答）· 酒店建筑',
    '2021-C2': '案例二（客观不定项）· 超高层综合建筑',
    '2021-C4': '案例四（主观简答）· 省级电力调度指挥综合楼',
}


def make_case_title(year: str, case_no: int, kind: str, content: str) -> str:
    case_id = f'{year}-C{case_no}'
    if case_id in CASE_TITLE_OVERRIDES:
        return CASE_TITLE_OVERRIDES[case_id]
    cn_num = ['', '一', '二', '三', '四', '五', '六'][case_no]
    tag = '客观不定项' if kind == 'objective' else '主观简答'
    # 提取首句主体建筑关键词
    first_sent = re.split(r'[，。；\n]', content.strip())[0]
    first_sent = re.sub(r'^(?:\d+年(?:\d+月(?:\d+日)?)?(?:竣工并)?投入使用的)?', '', first_sent).strip()
    m = re.search(
        r'(?:某|北方寒冷地区某|南方某|北方严寒地区某)?([\u4e00-\u9fff0-9A-Za-z]{0,20}?(?:养老机构|养老中心|办公综合楼|电信综合楼|商业综合体|金融中心|展览中心|综合楼|门诊楼|档案馆|酒店|宾馆|仓库|酒楼|学校|校园|餐饮建筑|印刷厂|写字楼|工业厂房|厂房|指挥综合楼|商业建筑|住宅建筑|博物馆|大学|高校|调度指挥楼|高层综合楼|综合体|医院))',
        first_sent,
    )
    subject_hint = re.sub(r'^(?:使用的|投入使用的|位于)?某?', '', m.group(1)).strip() if m else ''
    if subject_hint:
        return f'案例{cn_num}（{tag}）· {subject_hint}'
    return f'案例{cn_num}（{tag}）'


def parse_2026(raw_text: str) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    txt = strip_page_markers_and_footers(raw_text)
    # 截断末尾课程广告（案例六参考答案之后）
    ad_cut = re.search(r'(?:2027年|扫码|关注公众号|课程|备考资料|一消全科)', txt[txt.find('案例六'):])
    if ad_cut:
        cut_pos = txt.find('案例六') + ad_cut.start()
        # 仅在案例六第6问答案之后截断
        c6_ans = txt.find('参考答案', txt.find('案例六'))
        if cut_pos > c6_ans + 200:
            txt = txt[:cut_pos]

    case_matches = list(re.finditer(r'案例([一二三四五六])（(不定项|主观题)）', txt))
    require(len(case_matches) == 6, f'2026 案例数异常: {len(case_matches)}')

    materials: list[dict[str, Any]] = []
    questions: list[dict[str, Any]] = []
    cn_map = {'一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6}
    obj_qno_ranges = {1: range(1, 9), 2: range(9, 17), 3: range(17, 25)}

    for idx, cm in enumerate(case_matches):
        cno = cn_map[cm.group(1)]
        kind = 'objective' if cm.group(2) == '不定项' else 'subjective'
        seg_start = cm.end()
        seg_end = case_matches[idx + 1].start() if idx + 1 < len(case_matches) else len(txt)
        seg = txt[seg_start:seg_end]
        # 去掉末尾“根据以下材料，回答9-16题”这种下一案例引导语
        seg = re.sub(r'\n?根据以下材料[，,]?回答\d+-\d+题\s*$', '', seg.strip())

        case_id = f'2026-C{cno}'
        if kind == 'objective':
            qrange = list(obj_qno_ranges[cno])
            first_q = qrange[0]
            q_starts: list[tuple[int, int]] = []
            for qno in qrange:
                m = re.search(rf'(?:^|\n)\s*{qno}\s*[、\.．]\s*', seg)
                require(m, f'2026 案例{cno} 未找到第 {qno} 题')
                q_starts.append((qno, m.start()))
            body_raw = seg[: q_starts[0][1]]
            body = clean_case_body(body_raw)
            mat: dict[str, Any] = {
                'id': case_id,
                'year': '2026',
                'caseNo': cno,
                'kind': kind,
                'title': make_case_title('2026', cno, kind, body),
                'content': body,
            }
            if case_id in VERIFIED_IMAGES:
                _, dst_name, alt = VERIFIED_IMAGES[case_id]
                mat['imagePaths'] = [f'data/images/fire_case/{dst_name}']
                mat['imageAltTexts'] = [alt]
            materials.append(mat)

            for qi, (qno, pos) in enumerate(q_starts):
                end_pos = q_starts[qi + 1][1] if qi + 1 < len(q_starts) else len(seg)
                q_block = seg[pos:end_pos].strip()
                ans_m = re.search(r'【答案】\s*[:：]?\s*([A-Ea-e,，、\s]+)', q_block)
                require(ans_m, f'2026 Q{qno} 缺少【答案】')
                correct = parse_answer_letters(ans_m.group(1))
                stem_opts_part = q_block[: ans_m.start()]
                exp_part = q_block[ans_m.end() :]
                # 兼容 `【解析：` 缺右括号
                exp_part = re.sub(r'^\s*【解析\s*】?\s*[:：]?\s*', '', exp_part.strip())
                stem, options = parse_options_block(stem_opts_part)
                explanation = clean_ocr_text(exp_part)
                require(explanation, f'2026 Q{qno} 解析为空')
                source_key = f'fire-case|2026|C{cno}-Q{qno}'
                notice = detect_notice(source_key, q_block, '2026', cno, None)
                q_obj: dict[str, Any] = {
                    'sourceKey': source_key,
                    'year': '2026',
                    'questionNo': qno,
                    'sourceLabel': f'2026年真题 · 案例{cm.group(1)} 第{qno}题',
                    'type': 'indefinite_choice',
                    'caseId': case_id,
                    'maxScore': 2,
                    'stem': stem,
                    'options': options,
                    'correctOptionIds': correct,
                    'explanation': explanation,
                    'kpIds': assign_kp_ids(stem, ' '.join(o['text'] for o in options), explanation, body),
                }
                if notice:
                    q_obj['notice'] = notice
                questions.append(q_obj)
        else:
            ans_split = re.search(r'(?:^|\n)\s*参考答案\s*[:：]\s*', seg)
            require(ans_split, f'2026 案例{cno} 缺少参考答案')
            q_part = seg[: ans_split.start()]
            a_part = seg[ans_split.end() :]
            # 移除重复的 `参考答案：`
            a_part = re.sub(r'^(?:参考答案\s*[:：]\s*)+', '', a_part.strip())

            # 定位 6 个小题干
            sub_q_starts: list[tuple[int, int]] = []
            search_from = 0
            # 先定位“根据以上材料”或直接从后半段找 1、..6、
            intro_m = re.search(r'根据(?:以?上|下列)?材料[，,]?回答下列问题', q_part)
            if intro_m:
                search_from = intro_m.end()
            for sno in range(1, 7):
                m = re.search(rf'(?:^|\n)\s*{sno}\s*[、\.．]\s*', q_part[search_from:])
                require(m, f'2026 案例{cno} 未找到小题 {sno}')
                abs_pos = search_from + m.start()
                sub_q_starts.append((sno, abs_pos))
                search_from = abs_pos + len(m.group(0))

            body = clean_case_body(q_part[: sub_q_starts[0][1]])
            mat = {
                'id': case_id,
                'year': '2026',
                'caseNo': cno,
                'kind': kind,
                'title': make_case_title('2026', cno, kind, body),
                'content': body,
            }
            if case_id in VERIFIED_IMAGES:
                _, dst_name, alt = VERIFIED_IMAGES[case_id]
                mat['imagePaths'] = [f'data/images/fire_case/{dst_name}']
                mat['imageAltTexts'] = [alt]
            materials.append(mat)

            sub_stems: list[str] = []
            for si, (_, pos) in enumerate(sub_q_starts):
                end_pos = sub_q_starts[si + 1][1] if si + 1 < len(sub_q_starts) else len(q_part)
                sub_stems.append(clean_stem(q_part[pos:end_pos]))

            # 定位 6 个小题答案
            sub_a_starts: list[tuple[int, int]] = []
            a_from = 0
            for sno in range(1, 7):
                m = re.search(rf'(?:^|\n)\s*{sno}\s*[、\.．]\s*', a_part[a_from:])
                require(m, f'2026 案例{cno} 未找到答案小题 {sno}\n{a_part[:400]}')
                abs_pos = a_from + m.start()
                sub_a_starts.append((sno, abs_pos))
                a_from = abs_pos + len(m.group(0))

            sub_answers: list[str] = []
            for si, (sno, pos) in enumerate(sub_a_starts):
                end_pos = sub_a_starts[si + 1][1] if si + 1 < len(sub_a_starts) else len(a_part)
                raw_a = a_part[pos:end_pos]
                raw_a = re.sub(rf'^\s*{sno}\s*[、\.．]\s*', '', raw_a).strip()
                sub_answers.append(clean_ocr_text(raw_a))

            case_target = SUBJECTIVE_CASE_TARGETS[('2026', cno)]
            sub_scores = allocate_half_scores([max(1.0, math.sqrt(len(a))) for a in sub_answers], float(case_target))
            # 2026 均分更贴近真题习惯：若目标 24 分且 6 问，优先 4.0 分/问
            if case_target == 24 and len(sub_stems) == 6:
                sub_scores = [4.0] * 6

            for si in range(6):
                sno = si + 1
                qno = 24 + (cno - 4) * 6 + sno
                source_key = f'fire-case|2026|C{cno}-S{sno}'
                ref_ans = sub_answers[si]
                # 2026 案例6 第6问后如混入“（注：”等不影响，保持清洁
                rubric = build_rubric(ref_ans, sub_scores[si], source_key)
                notice = detect_notice(source_key, sub_stems[si] + '\n' + ref_ans, '2026', cno, sno)
                q_obj = {
                    'sourceKey': source_key,
                    'year': '2026',
                    'questionNo': qno,
                    'sourceLabel': f'2026年真题 · 案例{cm.group(1)} 第{sno}问',
                    'type': 'short_answer',
                    'caseId': case_id,
                    'maxScore': sub_scores[si],
                    'scoreSource': 'estimated',
                    'stem': sub_stems[si],
                    'options': [],
                    'correctOptionIds': [],
                    'referenceAnswer': ref_ans,
                    'rubric': rubric,
                    'explanation': f'参考答案要点（参考估分 {sub_scores[si]:g} 分，按要点 0 / 0.5 / 1 三态自评）：\n{ref_ans}',
                    'kpIds': assign_kp_ids(sub_stems[si], ref_ans, ref_ans, body),
                }
                if notice:
                    q_obj['notice'] = notice
                questions.append(q_obj)

    return materials, questions


def split_2125_objective_answers(ans_chunk: str, total_obj: int, year: str) -> dict[int, tuple[list[str], str]]:
    """解析 2021–2025 客观题答案块 {qno: (correctOptionIds, explanation)}。"""
    starts: list[tuple[int, int, int]] = []
    pos = 0
    for qno in range(1, total_obj + 1):
        m = re.search(rf'(?:^|\n)\s*{qno}\s*[、\.．]\s*【答案】\s*([A-Ea-e,，、\s]+)', ans_chunk[pos:])
        require(m, f'{year} 答案区未找到客观题 {qno}')
        starts.append((qno, pos + m.start(), pos + m.end()))
        pos = pos + m.end()

    # 找主观题答案起始边界（如 `251.`、`25 `、`24 【第 1 问】`、`22 【第`）
    first_subj = total_obj + 1
    tail_from = starts[-1][2]
    subj_m = re.search(
        rf'(?:^|\n)\s*(?:{first_subj}\s*[、\.．\s]|{first_subj}1\s*[\.．、]\s*答案|{first_subj}\s*【第\s*1\s*问】)',
        ans_chunk[tail_from:],
    )
    end_limit = (tail_from + subj_m.start()) if subj_m else len(ans_chunk)

    out: dict[int, tuple[list[str], str]] = {}
    for i, (qno, st, after_ans) in enumerate(starts):
        nxt = starts[i + 1][1] if i + 1 < len(starts) else end_limit
        header_line = ans_chunk[st:after_ans]
        correct = parse_answer_letters(header_line.split('【答案】', 1)[1])
        exp_raw = ans_chunk[after_ans:nxt].strip()
        exp = clean_ocr_text(exp_raw)
        require(exp, f'{year} Q{qno} 解析为空')
        out[qno] = (correct, exp)
    return out


def split_2125_subjective_answers(ans_chunk: str, first_subj_no: int, year: str) -> dict[int, list[str]]:
    """解析 2021–2025 主观题 3 道大题 × 6 小问参考答案。"""
    result: dict[int, list[str]] = {}
    if year == '2025':
        # 2025 年 3 道大题分别从 3 个 `1.` 开始（L1733, L1752, L1783）
        markers = [
            re.search(r'(?:^|\n)\s*1\.\s*答：该建筑属于一类高层公共建筑', ans_chunk),
            re.search(r'(?:^|\n)\s*1\.\s*餐厅机械排烟系统的排烟风机选型是否正确', ans_chunk),
            re.search(r'(?:^|\n)\s*1\.\s*根据现行国家标准[，,]指出图中维护管理', ans_chunk),
        ]
        require(all(markers), '2025 主观题答案定位失败')
        spans = [
            (25, markers[0].start(), markers[1].start()),
            (26, markers[1].start(), markers[2].start()),
            (27, markers[2].start(), len(ans_chunk)),
        ]
        for big_no, s, e in spans:
            block = ans_chunk[s:e]
            sub_pos: list[int] = []
            cur = 0
            for sno in range(1, 7):
                m = re.search(rf'(?:^|\n)\s*{sno}\s*[\.．、]\s*', block[cur:])
                require(m, f'2025 大题{big_no} 答案未找到第 {sno} 问')
                sub_pos.append(cur + m.start())
                cur = cur + m.end()
            subs: list[str] = []
            for i in range(6):
                seg = block[sub_pos[i] : (sub_pos[i + 1] if i + 1 < 6 else len(block))]
                seg = re.sub(rf'^\s*{i + 1}\s*[\.．、]\s*', '', seg).strip()
                # 2025 案例5/6 答案前重复了题干，去掉重复问句保留 `答：` 之后内容（若有）
                dm = re.search(r'(?:答\s*[:：]|存在的问题\s*[:：]|可能的原因包括\s*[:：])', seg)
                if dm and dm.start() < 90:
                    seg = seg[dm.start() :]
                subs.append(clean_ocr_text(seg))
            result[big_no] = subs
        return result

    if year == '2024':
        m25 = re.search(r'(?:^|\n)\s*25\s*1\.\s*答案', ans_chunk)
        m26 = re.search(r'(?:^|\n)\s*26\s+1\.\s*（1）排烟防火阀', ans_chunk)
        m27 = re.search(r'(?:^|\n)\s*27\s*1\.\s*答案', ans_chunk)
        require(m25 and m26 and m27, '2024 主观题答案定位失败')
        b25 = ans_chunk[m25.start() : m26.start()]
        b26 = ans_chunk[m26.start() : m27.start()]
        b27 = ans_chunk[m27.start() :]
        b25 = re.sub(r'^\s*25', '', b25.strip())
        b26 = re.sub(r'^\s*26\s+', '', b26.strip())
        b27 = re.sub(r'^\s*27', '', b27.strip())

        def split_by_anchor(b: str, anchors: list[str]) -> list[str]:
            pts: list[int] = []
            cur = 0
            for pat in anchors:
                m = re.search(pat, b[cur:])
                require(m, f'2024 锚点未匹配: {pat}\n{b[cur:cur+160]}')
                pts.append(cur + m.start())
                cur = cur + m.end()
            out_s: list[str] = []
            for i in range(len(pts)):
                seg = b[pts[i] : (pts[i + 1] if i + 1 < len(pts) else len(b))]
                seg = re.sub(r'^\s*\d\s*[\.．]\s*(?:答案\s*[:：])?\s*', '', seg).strip()
                out_s.append(clean_ocr_text(seg))
            return out_s

        result[25] = split_by_anchor(b25, [rf'{i}\.\s*答案\s*[:：]' for i in range(1, 7)])
        result[26] = split_by_anchor(
            b26,
            [
                r'1\.\s*（1）排烟防火阀',
                r'2\.\s*问题[:：]',
                r'3\.\s*（1）前室',
                r'4\.\s*原因[:：]',
                r'5\.\s*问题[:：]',
                r'6\.\s*问题\s*1[:：]',
            ],
        )
        result[27] = split_by_anchor(b27, [rf'{i}\.\s*答案\s*[:：]' for i in range(1, 7)])
        return result

    # 2023 / 2022 / 2021 均使用 `【第 N 问】`
    big_nos = [first_subj_no, first_subj_no + 1, first_subj_no + 2]
    big_starts: list[tuple[int, int]] = []
    cur = 0
    for bno in big_nos:
        m = re.search(rf'(?:^|\n)\s*{bno}\s*[、\.．\s]*【第\s*1\s*问】', ans_chunk[cur:])
        if not m:
            # 2021 兼容: 可能 `22、` 后换行才是 `【第 1 问】`
            m = re.search(rf'(?:^|\n)\s*{bno}\s*[、\.．]?\s*(?:\n\s*)?【第\s*1\s*问】', ans_chunk[cur:])
        require(m, f'{year} 主观大题 {bno} 答案未找到')
        big_starts.append((bno, cur + m.start()))
        cur = cur + m.end()

    for idx, (bno, s) in enumerate(big_starts):
        e = big_starts[idx + 1][1] if idx + 1 < len(big_starts) else len(ans_chunk)
        block = ans_chunk[s:e]
        q_marks: list[tuple[int, int]] = []
        sub_cur = 0
        for sno in range(1, 7):
            m = re.search(rf'【第\s*{sno}\s*\n?\s*问】', block[sub_cur:])
            require(m, f'{year} 大题{bno} 答案缺少 【第{sno}问】\n{block[:300]}')
            q_marks.append((sub_cur + m.start(), sub_cur + m.end()))
            sub_cur = sub_cur + m.end()
        subs = []
        for i in range(6):
            st = q_marks[i][1]
            en = q_marks[i + 1][0] if i + 1 < 6 else len(block)
            subs.append(clean_ocr_text(block[st:en]))
        result[bno] = subs
    return result


def parse_2021_2025(raw_text: str) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    txt = strip_page_markers_and_footers(raw_text)
    years_order = ['2025', '2024', '2023', '2022', '2021']

    # 切分 5 年题干区
    q_headers = []
    for y in years_order:
        m = re.search(rf'(?:^|\n)\s*{y}年一级消防工程师《消防安全案例分析》真题及答案解析', txt)
        require(m, f'未找到 {y} 年题干标题')
        q_headers.append((y, m.start(), m.end()))

    # 切分 5 年答案区
    a_headers = []
    for y in years_order:
        m = re.search(rf'(?:^|\n)\s*{y}\s*年答案解析', txt)
        require(m, f'未找到 {y} 年答案标题')
        a_headers.append((y, m.start(), m.end()))

    year_q_blocks: dict[str, str] = {}
    for i, (y, _, end_m) in enumerate(q_headers):
        nxt = q_headers[i + 1][1] if i + 1 < len(q_headers) else a_headers[0][1]
        year_q_blocks[y] = txt[end_m:nxt]

    year_a_blocks: dict[str, str] = {}
    for i, (y, _, end_m) in enumerate(a_headers):
        nxt = a_headers[i + 1][1] if i + 1 < len(a_headers) else len(txt)
        blk = txt[end_m:nxt]
        if y == '2021':
            # 移除末页广告文字（2021 第24题第6问之后）
            tail_m = re.search(r'(?:扫码|关注|233网校|考证|课程介绍|免费领)', blk[-1200:])
            if tail_m:
                blk = blk[: len(blk) - 1200 + tail_m.start()]
        year_a_blocks[y] = blk

    # 每年客观题 3 个案例的题号范围与首题锚点（处理 PDF 中缺失或重编号为 1. 的首题）
    obj_spec: dict[str, list[tuple[int, range, str, str]]] = {
        '2025': [
            (1, range(1, 9), r'1、\s*\n', r'1\.该医院在日常消防安全管理中'),
            (2, range(9, 17), r'\n9、\s*\n', r'\n对储瓶间设备设施进行检测'),
            (3, range(17, 25), r'\n17、某大型展览中心', r'\n1\.对展览厅内火灾自动报警系统进行检查'),
        ],
        '2024': [
            (1, range(1, 9), r'1、某综合楼，耐火等级为一级', r'\n1\.该养老机构在日常消防安全管理中'),
            (2, range(9, 17), r'\n2023年投入使用的某电信综合楼', r'\n1\.对气体灭火系统气体驱动管道进行检测'),
            (3, range(17, 25), r'\n某商业综合体，地上 6 层，地下 2 层', r'\n1\.对火灾自动报警系统进行维护保养'),
        ],
        '2023': [
            (1, range(1, 9), r'1、根据材料，回答 1-8 题', r'\n1、对违法行为进行法律责任追究'),
            (2, range(9, 16), r'\n9、根据材料，回答 9-15题', r'\n1、对驱动气瓶、驱动管道和灭火剂进行检测'),
            (3, range(16, 24), r'\n16、根据材料，回答 16-23 题', r'\n下列情况中造成剩余电流式电气火灾监控系统误报警的有'),
        ],
        '2022': [
            (1, range(1, 8), r'1、根据下列材料，回答问 1-7题', r'\n各消防控制室具有消防报警信息显示与控制功能'),
            (2, range(8, 16), r'\n8、案例 8-15二', r'\n对超市防烟分区进行检查'),
            (3, range(16, 24), r'\n16、案例 16-23三', r'\n地上五层美食街燃气改造工程中'),
        ],
        '2021': [
            (1, range(1, 8), r'1、根据下面背景资料，回答 1-7 题', r'\n1、根据《中华人民共和国消防法》'),
            (2, range(8, 15), r'\n8、根据下面背景资料，回答 8-14题', r'\n8、对工程相关图纸、资料进行检查'),
            (3, range(15, 22), r'\n15、根据下面背景资料，回答 15-21 题', r'\n15、火灾报警控制器（联动型）上显示 25 个部位故障'),
        ],
    }

    cn_map = {1: '一', 2: '二', 3: '三', 4: '四', 5: '五', 6: '六'}
    all_materials: list[dict[str, Any]] = []
    all_questions: list[dict[str, Any]] = []

    for y in years_order:
        q_blk = year_q_blocks[y]
        a_blk = year_a_blocks[y]
        sec2_m = re.search(r'(?:^|\n)\s*第\s*2\s*题\s*案例题', q_blk)
        require(sec2_m, f'{y} 缺少第 2 题（主观题）分隔')
        obj_q_blk = q_blk[: sec2_m.start()]
        subj_q_blk = q_blk[sec2_m.end() :]

        specs = obj_spec[y]
        total_obj = specs[-1][1].stop - 1
        obj_answers = split_2125_objective_answers(a_blk, total_obj, y)
        subj_answers = split_2125_subjective_answers(a_blk, total_obj + 1, y)

        # --- 客观案例 1..3 ---
        case_positions: list[int] = []
        for cno, _, c_pat, _ in specs:
            m = re.search(c_pat, obj_q_blk)
            require(m, f'{y} 案例{cno} 起始锚点未匹配: {c_pat}')
            case_positions.append(m.start())

        for ci, (cno, qrange, _, first_q_pat) in enumerate(specs):
            seg_s = case_positions[ci]
            seg_e = case_positions[ci + 1] if ci + 1 < len(specs) else len(obj_q_blk)
            seg = obj_q_blk[seg_s:seg_e]
            fq_m = re.search(first_q_pat, seg)
            require(fq_m, f'{y} 案例{cno} 首题锚点未匹配: {first_q_pat}')
            q_starts: list[tuple[int, int]] = [(qrange.start, fq_m.start())]
            search_cur = fq_m.end()
            for qno in list(qrange)[1:]:
                m = re.search(rf'(?:^|\n)\s*{qno}\s*[、\.．]\s*', seg[search_cur:])
                require(m, f'{y} 案例{cno} 未找到第 {qno} 题')
                q_starts.append((qno, search_cur + m.start()))
                search_cur = search_cur + m.end()

            case_id = f'{y}-C{cno}'
            body = clean_case_body(seg[: q_starts[0][1]])
            mat: dict[str, Any] = {
                'id': case_id,
                'year': y,
                'caseNo': cno,
                'kind': 'objective',
                'title': make_case_title(y, cno, 'objective', body),
                'content': body,
            }
            if case_id in VERIFIED_IMAGES:
                _, dst_name, alt = VERIFIED_IMAGES[case_id]
                mat['imagePaths'] = [f'data/images/fire_case/{dst_name}']
                mat['imageAltTexts'] = [alt]
            all_materials.append(mat)

            for qi, (qno, st) in enumerate(q_starts):
                en = q_starts[qi + 1][1] if qi + 1 < len(q_starts) else len(seg)
                stem, options = parse_options_block(seg[st:en])
                correct, explanation = obj_answers[qno]
                source_key = f'fire-case|{y}|C{cno}-Q{qno}'
                notice = detect_notice(source_key, stem + '\n' + explanation, y, cno, None)
                q_obj: dict[str, Any] = {
                    'sourceKey': source_key,
                    'year': y,
                    'questionNo': qno,
                    'sourceLabel': f'{y}年真题 · 案例{cn_map[cno]} 第{qno}题',
                    'type': 'indefinite_choice',
                    'caseId': case_id,
                    'maxScore': 2,
                    'stem': stem,
                    'options': options,
                    'correctOptionIds': correct,
                    'explanation': explanation,
                    'kpIds': assign_kp_ids(stem, ' '.join(o['text'] for o in options), explanation, body),
                }
                if notice:
                    q_obj['notice'] = notice
                all_questions.append(q_obj)

        # --- 主观案例 4..6 ---
        big_nos = [total_obj + 1, total_obj + 2, total_obj + 3]
        big_pos: list[int] = []
        b_cur = 0
        for bno in big_nos:
            m = re.search(rf'(?:^|\n)\s*{bno}\s*[、\.．]\s*', subj_q_blk[b_cur:])
            require(m, f'{y} 主观题干未找到大题 {bno}')
            big_pos.append(b_cur + m.start())
            b_cur = b_cur + m.end()

        for bi, bno in enumerate(big_nos):
            cno = 4 + bi
            seg = subj_q_blk[big_pos[bi] : (big_pos[bi + 1] if bi + 1 < 3 else len(subj_q_blk))]
            intro_m = re.search(r'根据(?:以?上|下列)?材料[，,]?\s*回答下列问题[^\n]*', seg)
            s_cur = intro_m.end() if intro_m else 0
            # 若无“根据以上材料”，从第 1 问前开始搜（避开背景中的小数）
            if not intro_m:
                m1 = re.search(r'(?:^|\n)\s*1\s*[\.．、]\s*(?=[\u4e00-\u9fff])', seg[max(0, len(seg) // 3) :])
                require(m1, f'{y} 主观大题 {bno} 未定位到第 1 问')
                s_cur = max(0, len(seg) // 3) + m1.start()

            sub_pos: list[int] = []
            for sno in range(1, 7):
                m = re.search(rf'(?:^|\n)\s*{sno}\s*[\.．、]+\s*(?=[\u4e00-\u9fff0-9A-Za-z])', seg[s_cur:])
                require(m, f'{y} 主观大题 {bno} 未找到第 {sno} 问\n{seg[s_cur:s_cur+200]}')
                sub_pos.append(s_cur + m.start())
                s_cur = s_cur + m.end()

            case_id = f'{y}-C{cno}'
            body = clean_case_body(seg[: sub_pos[0]])
            mat = {
                'id': case_id,
                'year': y,
                'caseNo': cno,
                'kind': 'subjective',
                'title': make_case_title(y, cno, 'subjective', body),
                'content': body,
            }
            if case_id in VERIFIED_IMAGES:
                _, dst_name, alt = VERIFIED_IMAGES[case_id]
                mat['imagePaths'] = [f'data/images/fire_case/{dst_name}']
                mat['imageAltTexts'] = [alt]
            all_materials.append(mat)

            sub_stems: list[str] = []
            for si in range(6):
                st = sub_pos[si]
                en = sub_pos[si + 1] if si + 1 < 6 else len(seg)
                sub_stems.append(clean_stem(seg[st:en]))

            sub_ans_list = subj_answers[bno]
            require(len(sub_ans_list) == 6, f'{y} 大题{bno} 答案数异常: {len(sub_ans_list)}')

            target_total = SUBJECTIVE_CASE_TARGETS[(y, cno)]
            has_official = all((y, cno, sno) in OFFICIAL_SUB_SCORES for sno in range(1, 7))
            if has_official:
                sub_scores = [OFFICIAL_SUB_SCORES[(y, cno, sno)] for sno in range(1, 7)]
                score_source = 'official'
            elif target_total == 24:
                sub_scores = [4.0] * 6
                score_source = 'estimated'
            elif target_total == 25:
                # 6 问合计 25 分：按答案长度挑最长的 1 问给 5 分，其余 4 分
                longest = max(range(6), key=lambda i: len(sub_ans_list[i]))
                sub_scores = [5.0 if i == longest else 4.0 for i in range(6)]
                score_source = 'estimated'
            elif target_total == 26:
                # 6 问合计 26 分：最长的 2 问各 5 分，其余 4 分
                ranked = sorted(range(6), key=lambda i: len(sub_ans_list[i]), reverse=True)[:2]
                sub_scores = [5.0 if i in ranked else 4.0 for i in range(6)]
                score_source = 'estimated'
            else:
                sub_scores = allocate_half_scores([max(1.0, math.sqrt(len(a))) for a in sub_ans_list], float(target_total))
                score_source = 'estimated'

            require(abs(sum(sub_scores) - target_total) < 1e-6)

            for si in range(6):
                sno = si + 1
                qno = total_obj + bi * 6 + sno
                source_key = f'fire-case|{y}|C{cno}-S{sno}'
                ref_ans = sub_ans_list[si]
                rubric = build_rubric(ref_ans, sub_scores[si], source_key)
                notice = detect_notice(source_key, sub_stems[si] + '\n' + ref_ans, y, cno, sno)
                src_hint = '原卷分值' if score_source == 'official' else '参考估分'
                q_obj = {
                    'sourceKey': source_key,
                    'year': y,
                    'questionNo': qno,
                    'sourceLabel': f'{y}年真题 · 案例{cn_map[cno]} 第{sno}问',
                    'type': 'short_answer',
                    'caseId': case_id,
                    'maxScore': sub_scores[si],
                    'scoreSource': score_source,
                    'stem': sub_stems[si],
                    'options': [],
                    'correctOptionIds': [],
                    'referenceAnswer': ref_ans,
                    'rubric': rubric,
                    'explanation': f'参考答案要点（{src_hint} {sub_scores[si]:g} 分，按要点 0 / 0.5 / 1 三态自评）：\n{ref_ans}',
                    'kpIds': assign_kp_ids(sub_stems[si], ref_ans, ref_ans, body),
                }
                if notice:
                    q_obj['notice'] = notice
                all_questions.append(q_obj)

    return all_materials, all_questions


def normalize_case_text(s: str) -> str:
    """全库统一标点、单位、符号与常见 OCR 瑕疵（严格幂等）。"""
    # 1. OCR 编号 #（确保在直引号配对前处理）
    s = re.sub(r'(?<!CO)(?<!N)(?<!11)(\d)"(?=[避展驱楼号四一二三、，,。\-~～至）\)]|\s*CO2)', r'\1#', s)
    # 2. 全角字母/数字与异体字/零号圈字符归一化
    fw_trans = str.maketrans('０１２３４５６７８９ｍ査〇', '0123456789m查O')
    s = s.translate(fw_trans)
    # 3. 单位统一：m² / m³ / ℃ / kg / s，并去除数字与单位间多余空格
    s = s.replace('㎡', 'm²').replace('°C', '℃')
    s = re.sub(r'(\d)m\s+2(?=[。；，、）\)\s/／]|$)', r'\1m²', s)
    s = re.sub(r'(\d)m\s+3(?=[。；，、）\)\s/／]|$)', r'\1m³', s)
    s = re.sub(r'(?<=[\d\s/／每])m2(?![0-9A-Za-z])', 'm²', s)
    s = re.sub(r'(?<=[\d\s/／每])m3(?![0-9A-Za-z])', 'm³', s)
    s = re.sub(r'(\d+)\s*平(?=[，。；,\s]|$)', r'\1m²', s)
    s = re.sub(r'(?<![A-Za-z])(\d+(?:\.\d+)?)\s*S(?![A-Za-z0-9])', r'\1s', s)
    s = re.sub(r'(?<![A-Za-z])(?:Kg|KG)(?![A-Za-z])', 'kg', s)
    s = re.sub(
        r'(?<=\d)[ \t]+(m²|m³|℃|%|MPa|kPa|Pa|kW|mm|cm|km|min|h|s|dB|kg|m/s|L/s)(?![A-Za-z])',
        r'\1',
        s,
    )
    # 4. 乘号与范围波浪号统一
    for _ in range(3):
        s = re.sub(r'(\d+(?:\.\d+)?(?:m|mm|cm)?)\s*[xX*]\s*(?=\d)', r'\1×', s)
    s = re.sub(r'长\s*[xX]\s*宽', '长×宽', s)
    s = s.replace('~', '～')
    # 5. 半全角混配括号归一化
    s = re.sub(r'\(([^()（）]{1,28})）', r'（\1）', s)
    s = re.sub(r'（([^()（）]{1,28})\)', r'（\1）', s)
    # 6. 修复未闭合中文引号，并将成对 ASCII 直双引号转为中文引号
    s = s.replace('“乙公司"', '“乙公司”')
    s = s.replace('“声光警报器启动/停止"', '“声光警报器启动/停止”')
    s = s.replace('“故障“指示灯', '“故障”指示灯').replace('”门故障“指示灯', '“门故障”指示灯')
    s = re.sub(r'和“编号$', '和“编号”', s)
    s = s.replace('关于该建筑消防控制室的关于该建筑消防控制室的值班管理', '关于该建筑消防控制室的值班管理')
    s = s.replace('对整改情况的进行确认', '对整改情况进行确认')
    if s.count('"') % 2 == 0 and '"' in s:
        _parts = s.split('"')
        _rebuilt = [_parts[0]]
        for _pi in range(1, len(_parts)):
            _rebuilt.append(('“' if _pi % 2 == 1 else '”') + _parts[_pi])
        s = ''.join(_rebuilt)
    # 7. 中文字符后的英文逗号/分号/冒号/问号归一化，及常见缺标点粘连修复
    s = re.sub(r'(?<=[\u4e00-\u9fff]),\s*(?=（[0-9]+）)', '。', s)
    s = re.sub(r'(?<=[\u4e00-\u9fff]),', '，', s)
    s = re.sub(r'(?<=[\u4e00-\u9fff]);', '；', s)
    s = re.sub(r'(?<=[\u4e00-\u9fff]):', '：', s)
    s = re.sub(r'(?<=[\u4e00-\u9fff\d）\)])\?', '？', s)
    s = re.sub(r'(?<!《)养老机构消防安全管理规定(?![》：:])', '《养老机构消防安全管理规定》：', s)
    s = re.sub(
        r'(?<!《)机关、团体、企业、事业单位消防安全管理规定（公安部令第\s*61号）(?![》：:])',
        '《机关、团体、企业、事业单位消防安全管理规定》（公安部令第 61号）：',
        s,
    )
    return s


def polish_case_pack(pack: dict[str, Any]) -> dict[str, Any]:
    """对 fire_case.json 全量执行 P0-P3 质量精修（支持 PDF 重抽与已有 JSON 原地精修，保证幂等）。"""
    materials = pack['caseMaterials']
    questions = pack['questions']

    for cm in materials:
        cid = cm['id']
        cm['title'] = make_case_title(cm['year'], cm['caseNo'], cm['kind'], cm['content'])
        if cid in VERIFIED_IMAGES:
            cm['imageAltTexts'] = [VERIFIED_IMAGES[cid][2]]

        c = cm['content']
        if cid == '2026-C1':
            c = c.replace('中医院疗馆', '中医理疗馆').replace('中医院馆', '中医理疗馆')
            c = c.replace('未明确楼栋间等建筑改扩建的管理单位', '未明确楼梯间等疏散设施的管理单位')
            c = c.replace('，焊火花飞溅', '，电焊火花飞溅')
        elif cid == '2026-C2':
            c = c.replace('观察窗固定式防火窗', '固定式防火观察窗')
            c = c.replace('图2-1 组合分配灭火系统示意图2026年8月', '图2-1 组合分配灭火系统示意图。\n\n2026年8月')
            c = c.replace('DN40的管道支架的安装间距为2.5m', 'DN40的管道支架的安装间距为2.0m')
        elif cid == '2026-C3':
            c = re.sub(
                r'（4）测试机械加压[透送]风系统联动控制功能[\s\S]*$',
                '（4）测试机械加压送风系统联动控制功能，在消防联动控制器上手动开启病房楼地上六层楼梯间前室的加压送风系统送风阀，经现场确认送风阀未开启。',
                c,
            )
        elif cid == '2026-C5':
            c = c.replace('开启了地上一至八层前室的常闭加压送风口', '开启了地上一至六层前室的常闭加压送风口')
        elif cid == '2025-C4':
            c = c.replace('I 部消防电梯', '1 部消防电梯').replace('0m：测', '0m；测')
            c = re.sub(r'[。.]\s*问题\s*$', '。', c)
        elif cid == '2025-C5':
            c = re.sub(r'[。.]\s*问题\s*[:：]?\s*$', '。', c)
        elif cid == '2025-C6':
            c = c.replace('2893.25m²：', '2893.25m²；')
            if c.rstrip().endswith('0.20MPa'):
                c = c.rstrip() + '。'
        elif cid == '2023-C1':
            c = c.replace('4 个避难所', '4 个避难层')
        elif cid == '2023-C4':
            c = re.sub(r'[。.]\s*【问题】\s*$', '。', c)
        elif cid == '2021-C1':
            c = c.replace('9日 4日中午', '9月4日中午')

        cm['content'] = normalize_case_text(c)

    _interr_period_re = re.compile(r'(?:如何|哪些|什么|几|多少|是否|为什么|吗)')
    _imperative_re = re.compile(r'(?:说明|简述|分析|指出|提出|阐述|列出|写出|回答)')

    for _q in questions:
        _sk = _q['sourceKey']

        # 单题题干特定勘误
        _raw_stem = _q['stem']
        if _sk == 'fire-case|2025|C2-Q10':
            _raw_stem = _raw_stem.replace('驱动装置.其管道', '驱动装置及其管道')
        elif _sk == 'fire-case|2026|C5-S1':
            _raw_stem = _raw_stem.replace('《建筑防烟排烟系统检测技术规范》', '《建筑消防设施检测技术规范》')
        elif _sk == 'fire-case|2023|C5-S1':
            _raw_stem = _raw_stem.replace('《建筑设计防火规范》，规定的建筑分类', '《建筑设计防火规范》（GB 50016）规定的建筑分类')

        _st = normalize_case_text(_raw_stem).strip()
        _st = re.sub(r'\s*[（(]\s*(\d+)\s*分\s*[）)]$', r'（\1分）', _st)
        if _q['type'] == 'indefinite_choice':
            if _st.endswith('（ ）'):
                _st += '。'
        else:
            if _st.endswith(('，', ',')):
                _st = _st[:-1] + '。'
            elif re.search(r'[\u4e00-\u9fff]$', _st):
                _st += '。'
            elif _st.endswith('。'):
                _last_sent = re.split(r'[？?。；]', _st.rstrip('。'))[-1]
                if _interr_period_re.search(_last_sent) and not _imperative_re.search(_last_sent):
                    _st = _st[:-1] + '？'
        _q['stem'] = _st

        # 选项清洗与特定勘误
        for _opt in _q.get('options', []):
            _ot = _opt['text']
            if _sk == 'fire-case|2026|C1-Q6' and _opt['id'] == 'E':
                _ot = _ot.replace('实体层墙', '实体隔墙')
            elif _sk == 'fire-case|2026|C2-Q13' and _opt['id'] == 'D':
                _ot = _ot.replace('机械接风口', '机械排风口')
            elif _sk == 'fire-case|2026|C3-Q17' and _opt['id'] == 'C':
                _ot = '该2处消防应急疏散标志灯具配电支路（或供电线路）断路故障'
            elif _sk == 'fire-case|2026|C3-Q20' and _opt['id'] == 'A':
                _ot = _ot.replace('手动应急自动功能', '手动应急启动功能')
            elif _sk == 'fire-case|2026|C3-Q23' and _opt['id'] == 'E':
                _ot = '门诊楼排烟阀控制模块隐蔽安装在排烟阀旁边，模块下方墙面上设置100mm×100mm的标识'
            elif _sk == 'fire-case|2025|C1-Q8' and _opt['id'] == 'B':
                _ot = _ot.replace('Bj级', 'B1级')
            elif _sk == 'fire-case|2025|C2-Q10':
                if _opt['id'] == 'B':
                    _ot = _ot.replace('气动驱动装.的', '气动驱动装置的')
                elif _opt['id'] == 'C':
                    _ot = _ot.replace('气动驱动装置.水平管道', '气动驱动装置的水平管道')
                elif _opt['id'] == 'E':
                    _ot = _ot.replace('低泄封阀', '低泄高封阀')
            elif _sk == 'fire-case|2025|C2-Q12' and _opt['id'] == 'D':
                _ot = _ot.replace('防护区内散走道', '防护区内疏散走道')
            elif _sk == 'fire-case|2024|C1-Q8' and _opt['id'] == 'B':
                _ot = _ot.replace('现场核查检查时', '现场核查时')
            elif _sk == 'fire-case|2023|C3-Q18' and _opt['id'] == 'B':
                _ot = '确定误报火警探测器的具体位置，更换相应探测器，观察是否还有误报火警现象'
            _opt['text'] = normalize_case_text(_ot).strip()

        if _q['type'] == 'short_answer':
            _ref = _q['referenceAnswer'].strip()
            # 去除 2025 年重复题干（Q910084）
            if _sk == 'fire-case|2025|C6-S6':
                _ref = re.sub(
                    r'^地上一层临时展厅可采用的洒水喷头类型有哪些[？?]对喷头布置情况进行检查[，,]应考虑哪些因素[？?]\s*',
                    '',
                    _ref,
                )
            # 去除 2026 C4-S5 重复前缀“理由：1）不能共用；”
            if _sk == 'fire-case|2026|C4-S5':
                _ref = _ref.replace(
                    '不能共用。理由：1）不能共用；理由：住宅部分与非住宅部分',
                    '不能共用。理由：住宅部分与非住宅部分',
                )
            # 修复 2026 C4-S2（Q910026）原卷断行错位
            if _sk == 'fire-case|2026|C4-S2':
                _ref = (
                    '（1）地上各层：每层至少划分1个防火分区。\n'
                    '（2）地下一层：至少划分2个防火分区（设备用房1000m²、管理用房500m²）。\n'
                    '（3）地下二层：至少划分1个防火分区（普通车道汽车库1500m²）。'
                )
            elif _sk == 'fire-case|2026|C5-S2':
                _ref = (
                    '（1）钢丝拉绳损坏或松脱；处理：更换或重新紧固钢丝拉绳。\n'
                    '（2）手动启动装置损坏或卡死；处理：检修或更换手动启动装置。\n'
                    '（3）排烟阀执行机构锈蚀、叶片卡阻；处理：清理障碍物、除锈润滑或更换执行机构。\n'
                    '（4）排烟阀本身质量缺陷或变形；处理：更换合格的排烟阀并重新测试。'
                )
            elif _sk == 'fire-case|2026|C5-S3':
                _ref = (
                    '（1）原因：反馈线路故障；处理：更换或修复反馈线路。\n'
                    '（2）原因：反馈模块故障；处理：更换反馈模块。\n'
                    '（3）原因：风机控制柜故障；处理：检修风机控制柜。\n'
                    '（4）原因：风机故障；处理：检修或更换风机。\n'
                    '（5）原因：控制柜未通电；处理：恢复控制柜供电。\n'
                    '（6）原因：电磁干扰；处理：消除电磁干扰。'
                )
            elif _sk == 'fire-case|2026|C6-S3':
                _ref = (
                    '（1）管材选用与连接：泳池区域属轻危险级湿式系统且管径DN≤50mm（不大于DN80），采用氯化聚氯乙烯（PVC-C）管材并配套快速响应喷头本身合规；但PVC-C管道应采用专用胶粘剂承插粘接，不宜随意采用卡箍连接，且不应穿越防火分区。\n'
                    '（2）室内消防管道设计及安装因素：应考虑系统工作压力、管道与环境介质的耐腐蚀能力（泳池潮湿含氯环境）、连接方式与抗震及支吊架设置、无吊顶顶板平整度或吊顶耐燃性及防冻保温措施。\n'
                    '（3）若涉及室外或埋地消防给水管道，还应考虑覆土深度、土壤性质以及土壤、建筑基础、机动车和铁路等附加荷载的影响。'
                )
            elif _sk == 'fire-case|2026|C6-S6':
                _ref = (
                    '（1）查看消防水箱的有效容积符合要求。\n'
                    '（2）出水管有止回阀。\n'
                    '（3）查验水箱的补水设施不大于8h。\n'
                    '（4）对于严寒和寒冷地区，查看消防水箱及其相关附件的防冻设施是否完好。\n'
                    '（5）查看就地水位显示装置及消防控制室或值班室的水箱水位显示装置是否正常。\n'
                    '（6）核查露天设置的消防水箱的人孔、进出口水管阀门的保护措施。'
                )
            elif _sk == 'fire-case|2024|C6-S1':
                _ref = (
                    '（1）编号1：消防水池；功能：储存火灾延续时间内所需的消防用水量。\n'
                    '（2）编号2：消防水泵；功能：为室内消火栓系统提供满足设计流量与扬程的加压消防用水。\n'
                    '（3）编号3：消防水泵接合器；功能：供消防车向室内消防给水管网加压补水。\n'
                    '（4）编号4：高位消防水箱；功能：储存火灾初期消防用水，并维持最不利点静水压力。\n'
                    '（5）编号5：稳压泵；功能：平时维持消防给水管网处于准工作压力状态，弥补管网渗漏。'
                )
            elif _sk == 'fire-case|2024|C6-S2':
                _ref = _ref.replace('应符合设计要求混合比不应低于', '应符合设计要求，混合比不应低于')
            elif _sk == 'fire-case|2024|C6-S3':
                _ref = (
                    _ref.replace('系统类别理由:', '系统类别。理由：')
                    .replace('安装方式理由:', '安装方式。理由：')
                    .replace('火灾危险等级理由:', '火灾危险等级。理由：')
                    .replace('30℃ (3)', '30℃；(3)')
                )
            elif _sk == 'fire-case|2024|C6-S5':
                _ref = _ref.replace('未安装正确的复位程序', '未按照正确的复位程序')
            elif _sk == 'fire-case|2024|C6-S6':
                _ref = (
                    '（1）消防水泵控制柜的检测内容：①查看仪表、指示灯、控制按钮和标识；②模拟主泵故障，查看自动切换启动备用泵情况，同时查看仪表及指示灯显示。\n'
                    '（2）检测结果判断及理由：检测结果错误，消防水泵控制柜设置在专用消防水泵控制室时防护等级不应低于IP30，设在消防水泵房内时防护等级不应低于IP55。'
                )
            elif _sk == 'fire-case|2024|C4-S2':
                _ref = _ref.replace('消防车登高操作场所上', '消防车登高操作场地上')
            # 按现行 GB 55037-2022 §7.1.10(3)(4) 修订 2022 C4-S5（Q910195）
            elif _sk == 'fire-case|2022|C4-S5':
                _ref = (
                    '（1）地下采用封闭楼梯间，不正确。理由：室内地面与室外出入口地坪高差大于10m或3层及以上的地下、半地下建筑（室），应采用防烟楼梯间。\n'
                    '（2）地上地下共用楼梯间未做分隔，不正确。理由：依据现行 GB 55037-2022 §7.1.10(3)(4)，地下楼层与地上楼层的疏散楼梯间，应在直通室外地面的楼层采用耐火极限不低于2.00h且无开口的防火隔墙分隔（旧规 GB 50016 §6.4.4(3) 允许设乙级防火门已取消），并在楼梯的各楼层入口处均设置明显的标识。\n'
                    '（3）消控室、消防水泵房疏散门未直通室外，不正确。理由：应直通室外或安全出口。'
                )
            # 2022 C5-S1（Q910197）第⑥条勘误标注（不计分，支持幂等重跑）
            elif _sk == 'fire-case|2022|C5-S1':
                if '⑥未设置消火栓按钮。' in _ref:
                    _ref = _ref.replace(
                        '⑥未设置消火栓按钮。',
                        '⑥原题源列“未设置消火栓按钮”【已复核不采信：依 GB 50974-2014 §11.0.19，消火栓按钮不宜直接启动消防水泵】。',
                    )
                else:
                    require('已复核不采信' in _ref, f'Unexpected Q910197 ref: {_ref}')
            # 按现行 GB 55037-2022 §4.2.2(3) 与 §6.4.3(8) 修订 2021 C6-S3（Q910244）并移除水印
            elif _sk == 'fire-case|2021|C6-S3':
                _ref = (
                    '（1）丙类厂房内不应设置宿舍，仅允许设置直接服务于生产的办公室、休息室等辅助用房。\n'
                    '（2）应采用耐火极限不低于2.00h的防火隔墙（旧规 GB 50016 §3.3.5 为2.50h）和不低于1.00h的楼板与厂房内其他部位分隔。\n'
                    '（3）应设置至少1个独立的安全出口。\n'
                    '（4）隔墙上需开设连通门、窗时，应采用防火门、防火窗；依据 GB 55037-2022 §6.4.3(8)，耐火性能不应低于乙级防火门（建筑高度大于100m时为甲级）。'
                )

            # 去除前导 `答：`、内联分值标注及 PDF 尾页码残留（如 `.26` / `。27`）
            _ref = re.sub(r'^(?:参考)?答案?\s*[:：]\s*', '', _ref).strip()
            _ref = re.sub(r'\s*[（(]\s*(?:\d+(?:\.5)?\s*分|\d+\.5)\s*[）)]\s*', '', _ref)
            _ref = re.sub(r'([。！？])\s*\d{1,3}\s*$', r'\1', _ref)
            _ref = normalize_case_text(_ref).rstrip()
            if _ref.endswith(('；', ';', '，', ',')):
                _ref = _ref[:-1] + '。'
            _q['referenceAnswer'] = _ref
            _src_hint = '原卷分值' if _q.get('scoreSource') == 'official' else '参考估分'
            _q['explanation'] = f'参考答案要点（{_src_hint} {_q["maxScore"]:g} 分，按要点 0 / 0.5 / 1 三态自评）：\n{_ref}'

            if _sk in MANUAL_RUBRIC_OVERRIDES:
                _override = MANUAL_RUBRIC_OVERRIDES[_sk]
                require(abs(sum(sc for _, sc in _override) - _q['maxScore']) < 1e-6, (
                    f'MANUAL_RUBRIC_OVERRIDES 总分不匹配 {_sk}: {sum(sc for _, sc in _override)} vs {_q["maxScore"]}')
                )
                _q['rubric'] = [
                    {
                        'id': f'r{idx}',
                        'text': normalize_case_text(pt_text).strip(' ；;，,'),
                        'score': float(sc),
                        'keywords': extract_keywords(normalize_case_text(pt_text).strip(' ；;，,')),
                    }
                    for idx, (pt_text, sc) in enumerate(_override, start=1)
                ]
            else:
                for _r in _q['rubric']:
                    _rt = re.sub(r'([。！？])\s*\d{1,3}\s*$', r'\1', _r['text'])
                    if _sk == 'fire-case|2024|C4-S2':
                        _rt = _rt.replace('消防车登高操作场所上', '消防车登高操作场地上')
                    elif _sk == 'fire-case|2024|C6-S5':
                        _rt = _rt.replace('未安装正确的复位程序', '未按照正确的复位程序')
                    _rt = normalize_case_text(_rt).strip(' ；;，,')
                    _r['text'] = _rt
                    _r['keywords'] = extract_keywords(_rt)
        else:
            # 客观题答案与解析一致性精修
            _exp = _q['explanation'].rstrip()
            if _sk == 'fire-case|2026|C1-Q5':
                if '选项评析：' not in _exp:
                    _exp = (
                        _exp
                        + '\n选项评析：A错误（对经营性个人应处2000元以上10000元以下罚款，而非一万元以上两万元以下）；'
                        'B正确（拒不改正才处罚）；C、D错误（在公共门厅、疏散走道、楼梯间、安全出口停放电动自行车即使不充电亦属违法行为）；'
                        'E正确（充电桩应具备充满自动断电功能）。故不符合规定的有ACD。'
                    )
            elif _sk == 'fire-case|2026|C1-Q6':
                _q['correctOptionIds'] = ['A', 'B', 'D']
                _exp = (
                    'A正确：《建筑架空层电动自行车停放充电消防安全要求（试行）》规定，架空层电动自行车停放充电场所应分组设置，每组停车数量不应超过20辆。'
                    'B正确：电动自行车停放充电场所设置在建筑架空层时，应采用没有门窗、洞口的防火墙和耐火极限不低于1.0h的楼板，与建筑的公共门厅、疏散走道、楼梯间、安全出口等部位进行防火分隔。'
                    'C错误：依据《建筑架空层电动自行车停放充电场所消防安全要求（试行）》，供人员和车辆进出的2个出入口最近边缘之间的水平距离不应小于5m，本题仅3m不符合要求（且案例背景未限定停车位数量不大于200辆）。'
                    'D正确：充电区域应设置专用配电箱，配电箱应设置在具有明显标识和便于操作的部位。'
                    'E错误：电动自行车停车位组与组之间，应设置间距不小于2m的隔离带，或采用高度不低于1.5m的实体隔墙分隔。故本题选ABD。'
                )
            elif _sk == 'fire-case|2026|C2-Q9':
                _q['correctOptionIds'] = ['B', 'C', 'D']
                _exp = (
                    '《气体灭火系统设计规范》GB50370-2005，6.0.5：储瓶间的门应向外开启，储瓶间内应设应急照明；储瓶间应有良好的通风条件，地下储瓶间应设机械排风装置，排风口应设在下部，可通过排风管排出室外。A错误。B正确。'
                    '容器阀和集流管之间应采用挠性连接。储存容器和集流管应采用支架固定。C正确。'
                    '《气体灭火系统施工及验收规范》GB50263-2007，5.2.7：泄压装置泄压方向严禁朝向操作面，D中朝向墙面（背向操作面）符合要求，D正确。'
                    '5.3.1：选择阀操作手柄应安装在操作面一侧，当安装高度超过1.7m时应采取便于操作的措施，靠墙一侧无法手动开启，E错误。故本题选BCD。'
                )
            elif _sk == 'fire-case|2026|C2-Q11':
                _q['correctOptionIds'] = ['A', 'B', 'E']
                _exp = (
                    '根据图2-1单向阀流向及启动管路连接：A正确，1#电子设备机房火灾时，1#氮气启动瓶经顶部启动管路仅开启1#七氟丙烷储瓶；'
                    'B正确，C、D错误：2#电子设备机房、1#通讯机房与2#通讯机房对应的2#、3#、4#启动瓶均接入中间启动管路，开启的均为1#和2#储瓶，故C（2#和3#）、D（3#和4#）均错误；'
                    'E正确，电源室火灾时，5#氮气启动瓶经底部启动管路依次开启1#、2#、3#和4#全部储瓶。故本题选ABE。'
                )
            elif _sk == 'fire-case|2026|C3-Q17':
                _exp = _exp.replace('应包通信故障', '应报通信故障').replace(
                    'BC正确：无法排除。',
                    'BC均会导致该2处消防应急疏散标志灯具报故障，无法排除，故BC正确。',
                )
            elif _sk == 'fire-case|2026|C3-Q18':
                _exp = (
                    '依据《建筑防火通用规范》（GB 55037-2022）第10.1.5条，建筑高度不大于100m的医疗建筑备用电源连续供电时间不应小于1.0h。'
                    '案例背景中门诊楼、病房楼、医技办公楼、体检中心均为医疗建筑：A（1.5h）、B（1.2h）、C（1.0h）均≥1.0h，符合要求；'
                    'D（体检中心0.5h＜1.0h）不符合要求；E（地下停车场1.5h，无论按普通地下≥0.5h还是大于20000m²地下≥1.0h均满足要求）符合要求。故本题选ABCE。'
                )
            elif _sk == 'fire-case|2026|C3-Q19':
                _exp = (
                    '建筑内疏散照明的地面最低水平照度应符合下列规定：1 疏散楼梯间、疏散楼梯间的前室或合用前室、避难走道及其前室、避难层、避难间、消防专用通道，不应低于10.0lx；'
                    '2 疏散走道、人员密集的场所，不应低于3.0lx；3 本条上述规定场所外的其他场所，不应低于1.0lx。'
                    '因此ABDE正确，C（疏散楼梯间前室7.0lx＜10.0lx）错误。'
                )
            elif _sk == 'fire-case|2026|C3-Q20':
                _q['correctOptionIds'] = ['A', 'B', 'E']
                _exp = (
                    '依据《消防应急照明和疏散指示系统技术标准》（GB 51309-2018）第7.0.5条：'
                    'A、B、E正确，集中控制型系统检查项目应包括手动应急启动功能、火灾状态下自动应急启动功能以及持续应急工作时间检查；应保证每月、季对系统进行一次手动应急启动功能检查，每年对每一个防火分区至少进行一次火灾状态下自动应急启动功能检查；'
                    'C错误，应每月（而非每季度）对每一台灯具进行一次蓄电池电源供电状态下的应急工作持续时间检查；'
                    'D错误，集中电源电源转换手动测试亦属于月度检查项目而非每季度。故本题选ABE。'
                )
            elif _sk == 'fire-case|2026|C3-Q21':
                _exp = _exp.replace('敞开防火门', '常开防火门')
            elif _sk == 'fire-case|2026|C3-Q22':
                _exp = (
                    'A错误：模块不得安装在配电箱内。B正确：总线穿越防火分区处必须设置总线短路隔离器。'
                    'C正确：每层报警、联动信号总线各设置1个隔离器，共2个，满足隔离器保护点数不超过32点的要求。'
                    'D正确：单台报警信号总线回路连接设备总数不超过200点，每层27个报警类设备，地下2层加地上12层共14层总点数378点（仅计地上12层为324点），设置3个报警总线回路（容量600点）均可满足要求；'
                    'E正确：联动设备数量=（3+6+8）×14=238点（每条联动总线不超过100点），设置3条联动信号总线可满足要求。'
                )
            elif _sk == 'fire-case|2025|C1-Q2':
                _exp = _exp.replace(
                    'D选项错误，每年应至少进行一次建筑消防设施联动检查；',
                    'D选项正确，规范要求每年应至少进行一次建筑消防设施联动检查，工程维修中心每月开展一次高于最低频次要求，符合规定；',
                )
            elif _sk == 'fire-case|2025|C1-Q3':
                _exp = _exp.replace('可燃气体改度报警装置', '可燃气体浓度报警装置')
            elif _sk == 'fire-case|2025|C1-Q4':
                _exp = _exp.replace('GB/T50720-2011', 'GB 50720-2011')
            elif _sk == 'fire-case|2025|C1-Q8':
                _exp = (
                    '下列隐患为重大火灾隐患直接判定要素：除住宅建筑套内的自用楼梯外，公共疏散楼梯间的地下与地上部分未进行防火分隔，A属于直接判定要素；'
                    '人员密集场所采用彩钢夹芯板搭建且芯材燃烧性能等级低于规定的 A级，B属于直接判定要素；'
                    '医院的门诊楼、病房楼消防救援口设置影响逃生和灭火救援的障碍物属于直接判定要素，但C项为综合保障楼，不属于直接判定要素；'
                    '自动消防设施不能正常联动控制且消防水泵采用自动、手动控制均无法正常启动，D属于直接判定要素；'
                    '门诊楼地下室诊疗区顶棚装修材料燃烧性能等级应为 A级，采用 B1级不符合要求且属于直接判定要素，E属于直接判定要素。故本题选 ABDE。'
                )
            elif _sk == 'fire-case|2025|C2-Q10':
                _q['correctOptionIds'] = ['A', 'B', 'C', 'E']
                _exp = (
                    'A选项正确，电磁驱动装置驱动器的电气连接线应沿固定灭火剂储存容器的支、框架或墙面固定。'
                    'B选项正确，竖直管道应在其始端和终端设防晃支架或采用管卡固定。'
                    'C选项正确，水平管道应采用管卡固定，管卡的间距不宜大于 0.6m，转弯处应增设 1 个管卡。'
                    'D选项错误，驱动气瓶的机械应急操作装置均应设安全销并加铅封，运输保护安全销应拆除。'
                    'E选项正确，驱动气瓶与选择阀连接的驱动管道即系统启动管路，依据 GB 50263-2007 §5.4.5，低泄高封阀安装在系统启动管路上，正常情况下处于开启状态，只有进口压力达到设定压力时才关闭，其主要作用是排除由于气源泄漏而积聚在启动管路内的气体。故本题选ABCE。'
                )
            elif _sk == 'fire-case|2025|C2-Q12':
                _exp = _exp.replace(
                    'C 错误：并非爆炸场所，无需强制设置防静电接地。',
                    'C符合要求（不选）：非爆炸危险场所不强制要求防静电接地，但设置防静电接地本身并不违反标准要求。故不符合标准要求的有BDE。',
                )
            elif _sk == 'fire-case|2024|C2-Q14':
                _exp = (
                    '管网灭火系统应设自动控制、手动控制和机械应急操作三种启动方式。'
                    'A（调整至自动状态）、B（按下一区门外手动启动按钮）、C（钢瓶间机械应急启动 1#启动瓶）均符合火灾启动要求；'
                    'D（外控设备消音）、E（控制器复位）不属于启动灭火操作的正确处置，故本题选ABC。'
                )
            elif _sk == 'fire-case|2024|C3-Q23':
                _exp = _exp.replace('电池内部的点亮', '电池内部的电量')
            elif _sk == 'fire-case|2023|C2-Q13':
                _exp = _exp.replace('（电磁型驱动装置）如图：', '（电磁型驱动装置），其启动控制回路原理如下：')
                _exp = _exp.replace('如图中的1C+和1C-', '如常见的1C+和1C-端子')
            elif _sk == 'fire-case|2023|C3-Q18':
                _q['correctOptionIds'] = ['B', 'D']
                _exp = re.sub(
                    r'C 选项正确：[\s\S]*?E选项错误：',
                    'C 选项错误：地址注释仅修改控制器显示的部位名称文字，拆下探测器重新进行地址注释不能排查或消除误报火警故障。\n'
                    'D 选项正确：对于感烟火灾探测器，如果探测器内进入灰尘或灰尘积聚的话，会折射探测器内部发出的光线，使得接收端接收到光线而导致探测器误报警。\n'
                    'E选项错误：',
                    _exp,
                )
                _exp = _exp.replace('本题答案为 BCD', '本题答案为 BD')
            elif _sk == 'fire-case|2022|C2-Q8':
                if '600mm＞5.4m×10%' in _exp:
                    _exp = _exp.replace(
                        '600mm＞5.4m×10%',
                        '600mm≥max(4.5m×10%, 500mm)=500mm（原解析误用层高5.4m计算，开孔率20%≤25%应取吊顶下净高4.5m，结论不变）',
                    )
                else:
                    require('4.5m×10%' in _exp, f'Unexpected Q910175 exp: {_exp}')
            elif _sk == 'fire-case|2022|C2-Q13':
                _exp = _exp.replace('拉筋线松动', '钢丝拉绳松动')

            _exp = normalize_case_text(_exp).rstrip()
            if _sk == 'fire-case|2022|C2-Q8' and '| --- |' not in _exp:
                _exp = _exp.replace(
                    '长边最大允许长度为 36m。',
                    '长边最大允许长度为 36m。\n\n'
                    '| 空间净高 H（m） | 防烟分区最大允许面积（m²） | 防烟分区长边最大允许长度（m） |\n'
                    '| --- | --- | --- |\n'
                    '| H≤3.0 | 500 | 24 |\n'
                    '| 3.0＜H≤6.0 | 1000 | 36 |\n'
                    '| H＞6.0 | 2000 | 60 |',
                )
            if _exp.endswith(('；', ';')):
                _exp = _exp[:-1] + '。'
            _q['explanation'] = _exp

        if _sk in MANUAL_NOTICES:
            _q['notice'] = dict(MANUAL_NOTICES[_sk])
        if _q.get('notice'):
            _q['notice']['detail'] = normalize_case_text(_q['notice']['detail'])

    # 全量校验：每年严格 120 分，6 案例，18 主观小问，非空 rubric/keywords
    years = ['2026', '2025', '2024', '2023', '2022', '2021']
    for y in years:
        y_mats = [m for m in materials if m['year'] == y]
        y_qs = [q for q in questions if q['year'] == y]
        require(len(y_mats) == 6, f'{y} 案例材料数 != 6: {len(y_mats)}')
        require(len([q for q in y_qs if q['type'] == 'short_answer']) == 18, f'{y} 主观小问数 != 18')
        total_pt = sum(q.get('maxScore', 2) for q in y_qs)
        require(abs(total_pt - 120.0) < 1e-6, f'{y} 卷面总分 != 120: {total_pt}')

    for q in questions:
        require(q['stem'].strip(), f'空题干 {q["sourceKey"]}')
        require(q['explanation'].strip(), f'空解析 {q["sourceKey"]}')
        if q['type'] == 'short_answer':
            require(q['referenceAnswer'].strip(), f'空参考答案 {q["sourceKey"]}')
            r_sum = sum(r['score'] for r in q['rubric'])
            require(abs(r_sum - q['maxScore']) < 1e-6, f'rubric 总分不匹配 {q["sourceKey"]}: {r_sum} vs {q["maxScore"]}')
            for r in q['rubric']:
                require(r['text'].strip() and r['score'] > 0 and abs(r['score'] * 2 - round(r['score'] * 2)) < 1e-6)
                require(r.get('keywords') and len(r['keywords']) > 0, f'空 keywords: {q["sourceKey"]} {r["id"]}')

    return pack


def write_json_atomic_lf(target: Path, data: dict[str, Any]) -> bytes:
    target.parent.mkdir(parents=True, exist_ok=True)
    payload = (json.dumps(data, ensure_ascii=False, indent=2) + '\n').encode('utf-8')
    tmp = target.with_name(f'.tmp-{target.name}-{os.getpid()}')
    tmp.write_bytes(payload)
    tmp.replace(target)
    return payload


def main() -> int:
    parser = argparse.ArgumentParser(description='抽取或精修 2021–2026 消防安全案例分析真题包')
    parser.add_argument('--polish-existing', type=Path, default=None, help='原地精修已有 fire_case.json（无需原始 PDF）')
    parser.add_argument('--text-2026', default=None)
    parser.add_argument('--text-2125', default=None)
    parser.add_argument('--images-dir', default=None)
    parser.add_argument('--output', default='public/data/fire_case.json')
    parser.add_argument('--output-images', default='public/data/images/fire_case')
    parser.add_argument(
        '--force',
        action='store_true',
        help='允许覆盖已包含讲义考点映射（lectureRef / >16 考点）的现有 fire_case.json',
    )
    args = parser.parse_args()

    if args.polish_existing is not None:
        in_path = args.polish_existing
        if not in_path.is_file():
            print(f'[ERROR] 未找到待精修文件: {in_path}', file=sys.stderr)
            return 1
        if not args.force:
            print(
                f'[ERROR] --polish-existing 会原地覆写 {in_path}，请先备份并显式传入 --force 确认。',
                file=sys.stderr,
            )
            return 1
        pack = json.loads(in_path.read_text(encoding='utf-8'))
        polish_case_pack(pack)
        raw = write_json_atomic_lf(in_path, pack)
        questions = pack['questions']
        notice_cnt = sum(1 for q in questions if q.get('notice'))
        print(
            f'OK: 精修 {in_path} ({len(raw):,} bytes) | '
            f'案例={len(pack["caseMaterials"])} | 总题={len(questions)} | '
            f'考点={len(pack["knowledgePoints"])} | 提示标注={notice_cnt}'
        )
        return 0

    if not args.text_2026 or not args.text_2125 or not args.images_dir:
        parser.error('全量抽取模式必须提供 --text-2026, --text-2125, --images-dir；若仅精修现有题库请传 --polish-existing')

    out_path_check = Path(args.output)
    if out_path_check.is_file() and not args.force:
        try:
            existing_pack = json.loads(out_path_check.read_text(encoding='utf-8'))
            has_lecture_mapping = len(existing_pack.get('knowledgePoints', [])) > len(KNOWLEDGE_POINTS_DEF) or any(
                isinstance(q, dict) and q.get('lectureRef') for q in existing_pack.get('questions', [])
            )
        except Exception as exc:
            print(f'[ERROR] 无法解析已有题库 {out_path_check}: {exc}。未传 --force 时拒绝继续覆写。', file=sys.stderr)
            return 1
        if has_lecture_mapping:
            print(
                f'[ERROR] 拒绝覆写已包含讲义考点映射与人工复核的 {out_path_check}。\n'
                '若确需重抽，请先备份并显式传入 --force，随后重新执行 scripts/extract-fire-case-lectures.py 与 npm run data:sync。',
                file=sys.stderr,
            )
            return 1

    t26 = Path(args.text_2026).read_text(encoding='utf-8')
    t21 = Path(args.text_2125).read_text(encoding='utf-8')

    m26, q26 = parse_2026(t26)
    m21, q21 = parse_2021_2025(t21)

    materials = m26 + m21
    raw_questions = q26 + q21

    # 转换并写入 12 张经核验的案例原理图与参数表（WebP）
    img_src_dir = Path(args.images_dir)
    img_dst_dir = Path(args.output_images)
    img_dst_dir.mkdir(parents=True, exist_ok=True)
    for case_id, (src_name, dst_name, _) in VERIFIED_IMAGES.items():
        src_p = img_src_dir / src_name
        require(src_p.is_file(), f'缺少图片源文件: {src_p} ({case_id})')
        dst_p = img_dst_dir / dst_name
        if dst_name.endswith('.webp'):
            from PIL import Image, ImageOps

            with Image.open(src_p) as im:
                im = ImageOps.exif_transpose(im)
                if im.mode not in ('RGB', 'RGBA'):
                    im = im.convert('RGB')
                im.save(dst_p, format='WEBP', quality=82, method=6)
        else:
            shutil.copy2(src_p, dst_p)

    # 分配稳定递增 ID（910001 起，避开实务/综合 902656–903861）
    questions: list[dict[str, Any]] = []
    used_kps: set[int] = set()
    for i, q in enumerate(raw_questions, start=1):
        qid = 910000 + i
        rec = {'id': qid, 'canonicalId': qid, **q}
        questions.append(rec)
        used_kps.update(rec['kpIds'])

    # 仅保留至少被 1 题引用的专题考点，确保 orphanKpCount === 0
    knowledge_points = [
        {
            'id': kp['id'],
            'code': kp['code'],
            'title': kp['title'],
            'kind': 'topic',
            'group': kp['group'],
            'sourceTitle': '2021–2026 消防安全案例分析历年真题专题归类',
            'pageStart': None,
            'pageEnd': None,
            'chapter': kp['chapter'],
        }
        for kp in KNOWLEDGE_POINTS_DEF
        if kp['id'] in used_kps
    ]

    years = ['2026', '2025', '2024', '2023', '2022', '2021']
    pack = {
        'schemaVersion': 1,
        'exportedAt': '2026-12-06T08:25:00+08:00',
        'baseline': '2021-2026 真题与 12 张核验原理图',
        'subject': {
            'code': 'fire_case',
            'name': '消防安全案例分析',
            'shortName': '案例分析',
            'exam': '一级注册消防工程师',
        },
        'years': years,
        'examConfig': {
            'fullScore': 120,
            'durationSec': 10800,
            'paperSummary': '120 分 · 3 客观案例 + 3 主观案例 · 180 分钟',
            'mockPolicy': 'case_3_3',
        },
        'caseMaterials': materials,
        'knowledgePoints': knowledge_points,
        'questions': questions,
    }

    polish_case_pack(pack)
    for y in years:
        y_mats = [m for m in materials if m['year'] == y]
        y_qs = [q for q in questions if q['year'] == y]
        y_obj = [q for q in y_qs if q['type'] == 'indefinite_choice']
        y_sub = [q for q in y_qs if q['type'] == 'short_answer']
        print(
            f'[{y}] 案例={len(y_mats)} 客观={len(y_obj)}({len(y_obj)*2}分) '
            f'主观={len(y_sub)}({sum(q["maxScore"] for q in y_sub):g}分) 合计={sum(q["maxScore"] for q in y_qs):g}分'
        )

    out_path = Path(args.output)
    raw = write_json_atomic_lf(out_path, pack)
    notice_cnt = sum(1 for q in questions if q.get('notice'))
    print(
        f'OK: 生成 {out_path} ({len(raw):,} bytes) | '
        f'案例={len(materials)} | 总题={len(questions)} '
        f'(客观={sum(1 for q in questions if q["type"]=="indefinite_choice")}, '
        f'主观={sum(1 for q in questions if q["type"]=="short_answer")}) | '
        f'考点={len(knowledge_points)} | 提示标注={notice_cnt} | 配图={len(VERIFIED_IMAGES)}'
    )
    return 0


if __name__ == '__main__':
    sys.exit(main())
