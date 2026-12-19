"""Orchestrate the shared API11 activity pipeline without writing user state."""

import re
from contextlib import aclosing

from ..companion import Mode
from ..contracts import SERVICE
from ..dispatch import Query, dispatch
from ..errors import bad_request, denied
from ..intent import NO_LOOKUP, Decision, Intent
from ..llm.client import LLMClient
from ..security import TaskGrant
from ..tools import ToolsClient
from .constraints import requirements
from .features import clean
from .generation import personalize
from .ranking import rank

TEMPLATES = "get_activity_templates"
PREFERENCES = "get_user_preferences"
FEEDBACK = "get_feedback_history"
ACTIVITY = SERVICE.validator({"$ref": "#/components/schemas/Activity"})
ACTIVITY_REQUEST = re.compile(
    r"活动|新爱好|新兴趣|探索兴趣|做点什么|干点?什么|做什么|想做点|换换脑子|"
    r"试试.{0,5}(?:摄影|速写|绘画|运动)|推荐.{0,10}(?:分钟|轻松|室内|户外)"
)


def chat_limit(decision: Decision, text: str) -> int:
    if decision.support.conversation_only or not ACTIVITY_REQUEST.search(text):
        return 0
    if "活动" not in text and re.search(
        r"推荐.{0,10}(电影|电视剧|小说|书籍|餐厅|歌曲|耳机|手机)|"
        r"(?:不想|不要|不考虑).{0,5}(?:新兴趣|新爱好|探索兴趣)",
        text,
    ):
        return 0
    if not (
        {Intent.RECOMMEND, Intent.EXPLORE} & set(decision.intents)
        or re.search(r"找个?活动|换一批活动", text)
    ):
        return 0
    if decision.support.mode == Mode.SUGGEST or re.search(
        r"(?:一|1)(?:个(?!人)|项|条|种|张)", clean(text)
    ):
        return 1
    return 2


def enrich_queries(
    regular: list[Query], context: dict, filters: dict, ranking: dict
) -> list[Query]:
    """One discovery and one shared three-call budget, even on mixed chat turns."""
    allowed = context["tools"]
    if NO_LOOKUP.search(filters.get("description", "")):
        return regular
    needs = requirements(filters, context)
    if needs.ambiguous or needs.scene in {"in_class", "exam"} or needs.minutes == 0:
        return regular
    queries = []
    if ranking.get("templates"):
        if not needs.has_candidate(ranking["templates"]):
            return regular
    else:
        if TEMPLATES not in allowed:
            return regular
        ranking["requirements"] = needs
        queries.append(
            Query(TEMPLATES, "templates", {"page": 1, "page_size": 20}, ranking_only=True)
        )
    queries.extend(regular)
    if (
        PREFERENCES in allowed
        and "preferences" not in context
        and not filters.get("interests")
        and not any(q.name == PREFERENCES for q in regular)
    ):
        queries.append(Query(PREFERENCES, "preferences", {}, ranking_only=True))
    if FEEDBACK in allowed:
        queries.append(Query(FEEDBACK, "feedback", {"limit": 20}, ranking_only=True))
    return queries


async def select_activities(
    llm: LLMClient,
    grant: TaskGrant,
    context: dict,
    filters: dict,
    ranking: dict,
    *,
    history: list[dict] | None = None,
    limit: int = 3,
) -> list[dict]:
    task_id = context["task_id"]
    grant.check(task_id, [])
    if not ranking.get("templates"):
        return []
    if "preferences" in ranking and "preferences" not in context:
        context = context | {"preferences": ranking["preferences"]["interests"]}
    try:
        selected = rank(
            ranking["templates"],
            filters,
            context,
            limit=limit,
            feedback=ranking.get("feedback"),
            history=history,
        )
    except (ValueError, TypeError, OverflowError):
        raise bad_request() from None
    activities = [r.activity for r in selected if ACTIVITY.is_valid(r.activity)]
    result = await personalize(llm, activities, grant, task_id)
    grant.check(task_id, [])
    return [
        item if ACTIVITY.is_valid(item) else original
        for item, original in zip(result, activities, strict=True)
    ]


async def recommend(
    llm: LLMClient, body: dict, grant: TaskGrant, tools: ToolsClient | None
) -> list[dict]:
    context = body["context"]
    filters = body["filters"]
    ranking = {"templates": body["templates"]}
    if tools is not None:
        queries = enrich_queries([], context, filters, ranking)
        try:
            async with aclosing(dispatch(queries, context, grant, tools, {}, ranking)) as progress:
                async for _ in progress:
                    pass
        except TimeoutError:
            raise denied() from None
    return await select_activities(llm, grant, context, filters, ranking)
