# -*- coding: utf-8 -*-
"""
决策节点：把 findings 拼成事实行 + 让模型写建议。

关键设计：**数字全部由代码写进字符串，模型只负责把建议说人话**。
这是"数字可溯源率 100%"的根本原因，也是答辩最该讲的一点——试过让模型自由总结，
它把 374 条写成 370 条、百分比算错。
"""

from core import llm
from data_layer import get_repository
from workflow.nodes.base import safe

DECISION_SYSTEM = (
    "你是文旅管理顾问。基于给定的统计数据写 2~3 条具体改进建议。"
    "只使用材料里出现的数字和方面，不要补充材料之外的数据，不要下确定性结论。"
    "每条建议一句话，格式：针对{方面}，建议{动作}。"
)

ASPECT_ORDER = ("景色", "环境", "价格", "交通", "服务",
                "卫生", "排队", "设施", "餐饮")


def _collect(state):
    f = state.get("findings") or []
    get = lambda k: next((x for x in f if x.get("node") == k), None)
    return get("sentiment"), get("issue"), get("trend"), get("stats") or {}


@safe("decision")
def decision_node(state):
    obj = (state.get("filters") or {}).get("object_name") or "整体"
    senti, issue, trend, _ = _collect(state)

    # 超出系统范围的问题直接说清楚，不要硬凑数据
    if state.get("intent") == "direct":
        return {"answer": "这个问题不在本系统的分析范围内。我目前只做昆明文旅评论的方面级情感分析，"
                          "可以问我：某个片区的游客主要抱怨什么、某个对象的负面评论是否在变多、"
                          "哪个片区的问题最集中。",
                "findings": [{"node": "decision", "level": "out_of_scope"}]}

    # 用户点名某个方面（如"有卫生问题吗"），就让该方面排在最前面
    focus = next((a for a in ASPECT_ORDER if a in (state.get("query") or "")), None)
    issues = list((issue or {}).get("issues") or [])
    if focus:
        issues.sort(key=lambda i: (i["aspect"] != focus, -i["count"]))

    facts, lines, pct = [], [], None
    if issues:
        top = issues[0]
        total = sum(i["count"] for i in issues)
        pct = round(top["count"] / max(total, 1) * 100)
        if focus and top["aspect"] == focus:
            lines.append(f"关于「{focus}」：负面观点 {top['count']} 条，"
                         f"占已归类负面观点的 {pct}%。")
            rest = max((i for i in issues if i["aspect"] != focus),
                       key=lambda i: i["count"], default=None)
            if rest and rest["count"] > top["count"]:
                lines.append(f"整体上数量最多的是「{rest['aspect']}」（{rest['count']} 条）。")
        else:
            lines.append(f"负面问题最集中在「{top['aspect']}」（{top['count']} 条，"
                         f"占已归类负面观点的 {pct}%）。")
            if len(issues) > 1:
                lines.append(f"其次是「{issues[1]['aspect']}」（{issues[1]['count']} 条）。")
        facts.append({"aspect": top["aspect"], "count": top["count"], "pct": pct})
    if senti and senti.get("negative_aspects"):
        lines.append(f"抽样 {senti.get('analyzed')} 条评论做方面级分析，"
                     f"负面集中在：{'、'.join(list(senti['negative_aspects'])[:3])}。")
    if trend and trend.get("points"):
        chg = trend["change_pct"]
        tail = ("，已达到预警阈值。" if trend.get("alert")
                else "，呈明显下降。" if chg <= -30 else "，未见明显异常。")
        lines.append(f"近三个月负面评论月均 {trend['recent_3m_avg']} 条，"
                     f"较此前均值变化 {chg}%{tail}")

    if not lines:
        repo = get_repository()
        if obj not in repo.list_objects():
            covered = "、".join(repo.list_objects()[:5])
            answer = (f"当前数据里没有「{obj}」的评论。系统覆盖的对象包括：{covered} 等，"
                      f"共 {len(repo.list_objects())} 个，可以换个对象再问。")
        else:
            answer = f"「{obj}」名下没有可用的评论数据。"
        return {"answer": answer,
                "findings": [{"node": "decision", "level": "empty"}]}

    advisories = []
    if llm.is_live() and facts:
        try:
            material = "\n".join(lines) + f"\n对象：{obj}"
            text = llm.chat_text(DECISION_SYSTEM, material)
            advisories = [x.strip() for x in text.split("\n") if x.strip()][:3]
        except Exception:
            advisories = []

    if not advisories and issues:
        top = issues[0]
        advisories = [
            f"针对{top['aspect']}问题，建议优先排查高频投诉点并限期整改。",
            "对已识别的高频问题，建议在页面公示整改进度以便游客预期管理。",
        ]

    # 答案第一句必须点明对象，否则用户看不出这段话在说谁
    if obj != "整体" and lines:
        lines[0] = f"在{obj}，" + lines[0]

    answer = "".join(lines)
    if advisories:
        answer += "\n\n改进建议：\n" + "\n".join(f"{i + 1}. {a}"
                                                 for i, a in enumerate(advisories))
    return {"answer": answer,
            "findings": [{"node": "decision", "advisories": advisories,
                          "top_share_pct": pct}]}