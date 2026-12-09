# -*- coding: utf-8 -*-
"""
Supervisor：意图识别 + 任务拆解。

有 key 时用结构化输出让模型判断；没有 key 时用关键词规则。
两条路径都必须返回同样的三样东西：intent / filters / plan。
路由只认 plan，不认模型的自由发挥 —— 这是实验可复现的前提。
模型漏步骤时用规则补齐（实测它会把「最近」漏掉、不排 trend），补位规则写在 supervisor() 里。
"""

import time

from core import llm
from data_layer import get_repository

TREND_KW = ("趋势", "变化", "最近", "预警", "上升", "下降", "波动", "越来越", "恶化",
            "变多", "变少", "增多", "减少", "加重", "好转")
ISSUE_KW = ("抱怨", "问题", "吐槽", "不满", "差评", "投诉", "毛病")
OVERVIEW_KW = ("哪个", "哪些", "对比", "比较", "全区", "总体", "汇总")

INTENT_DESC = {
    "single_object": "针对单个文旅对象的诊断（抱怨什么、评价如何）",
    "trend_alert": "时间维度的变化或预警（最近有没有变差）",
    "overview": "跨对象的比较或整体盘点",
    "direct": "不需要查数据，直接回答",
}

SYSTEM = (
    "你是文旅分析系统的调度器。判断用户问题属于哪类意图，并拆出执行计划。"
    "只输出 JSON，不要解释。"
)

USER_TMPL = """可用的文旅对象（名称必须原样使用）：
%s

意图类型：
- single_object：针对单个对象的诊断
- trend_alert：时间变化或预警
- overview：跨对象比较或整体盘点
- direct：不需要查数据

可选的执行步骤：
- sentiment：对该对象的评论做方面级情感分析
- issue：统计负面方面排行，找出高频问题
- trend：按月统计负面评论变化

输出 JSON：{"intent":"single_object","object_name":"对象名或null","steps":["sentiment","issue"]}

用户问题：%s"""


def _pick_object(query: str, objects: list[str]):
    hits = [o for o in objects if o in query]
    return max(hits, key=len) if hits else None


def _plan_by_rules(query: str, obj) -> tuple[str, list[str]]:
    has_trend = any(k in query for k in TREND_KW)
    has_issue = any(k in query for k in ISSUE_KW)
    has_overview = any(k in query for k in OVERVIEW_KW) and not obj

    if has_overview:
        return "overview", (["issue", "trend"] if has_trend else ["issue"]) + ["decision"]
    if has_trend:
        return "trend_alert", ["trend", "issue", "decision"]
    if obj:
        # 单对象诊断默认带问题挖掘；用户没提细粒度诉求时情感分析也一起做
        return "single_object", ["sentiment", "issue", "decision"]
    return "direct", ["decision"]


def _plan_by_llm(query: str, objects: list[str]):
    raw = llm.chat_json(SYSTEM, USER_TMPL % ("、".join(objects), query))
    intent = raw.get("intent") if raw.get("intent") in INTENT_DESC else "single_object"
    obj = raw.get("object_name")
    steps = [s for s in (raw.get("steps") or [])
             if s in ("sentiment", "issue", "trend")]
    if not steps:
        steps = ["issue"]
    return intent, steps + ["decision"], obj


ORDER = {"sentiment": 0, "issue": 1, "trend": 2}


def _order(steps: list[str]) -> list[str]:
    """步骤顺序必须和图里的边一致：sentiment → issue → trend，否则条件边会跳步。"""
    seen, out = set(), []
    for s in sorted(steps, key=lambda x: ORDER.get(x, 9)):
        if s not in seen:
            seen.add(s)
            out.append(s)
    return out


def supervisor(state) -> dict:
    t0 = time.time()
    query = state.get("query", "")
    objects = get_repository().list_objects()
    obj = _pick_object(query, objects)
    engine = "rule"
    plan_note = None

    if llm.is_live():
        try:
            intent, plan, obj_llm = _plan_by_llm(query, objects)
            obj = obj_llm if obj_llm in objects else obj
            engine = llm.model_name()
        except Exception as exc:
            intent, plan = _plan_by_rules(query, obj)
            plan_note = f"supervisor 调用模型失败，已降级规则：{exc}"
    else:
        intent, plan = _plan_by_rules(query, obj)

    # direct 意图不查数据
    if intent == "direct":
        plan = ["decision"]
    else:
        # 模型偶尔漏步骤，用规则补齐硬性要求
        steps = [s for s in plan if s in ORDER]
        if isinstance(obj, str) and obj:
            steps.append("issue")
        if any(k in query for k in TREND_KW):
            steps.append("trend")
        plan = _order(steps) + ["decision"]
        # 问「最近/变化」就该算趋势类问题，模型判成 single_object 时以规则为准
        if "trend" in plan and intent == "single_object" \
                and any(k in query for k in TREND_KW):
            intent = "trend_alert"

    out = {
        "intent": intent,
        "plan": plan,
        "filters": {"object_name": obj},
        "trace": [{"node": "supervisor", "ok": True, "engine": engine,
                   "intent": intent, "object": obj, "plan": plan,
                   "ms": int((time.time() - t0) * 1000)}],
    }
    if plan_note:
        out["warnings"] = [plan_note]
    return out