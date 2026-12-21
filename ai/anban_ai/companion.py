"""Conversational support is selected anew from this request, never from a profile."""

import re
from dataclasses import dataclass
from enum import StrEnum


class Mode(StrEnum):
    NORMAL = "normal"
    LISTEN = "listen"
    RELAX = "relax"
    ANALYZE = "analyze"
    SUGGEST = "suggest"


EMPATHY = (
    "本轮选择和情绪只适用于这次对话，不当作长期偏好或性格。"
    "有情绪表达时，先用一两句回应对方实际提到的具体事情和感受，"
    "不猜测隐情或他人动机，不评判、不说教、不强行鼓励，不用固定安慰套话。"
    "只依据用户亲自说过的内容，不能把助手先前的猜测当事实。"
    "复述时保留原意，不夸大程度。用户只说了过程就不补写结果，"
    "不要猜测后续是否完成。没有明确场景时，不假设地点、课间或正在做什么。"
    "感受不明确就保留不确定性。尊重纠正，不重复上一轮的安慰。"
    "不替用户做决定，不承诺永久陪伴或鼓励只依赖你。"
)
GUIDANCE = {
    Mode.LISTEN: (
        "只倾听和陪伴，不推荐活动，不给解决方案、练习或行动清单，不主动切换模式。"
        "用一两句自然的话回应。对方想安静时只简短回应，不催对方继续。"
    ),
    Mode.RELAX: (
        "带用户放松，一次只给一个当下可做的小步骤，说明可随时停止。"
        "不要求讲述原因，不保证效果，不列活动清单。最多三句。"
    ),
    Mode.ANALYZE: (
        "陪用户一起梳理刚才的事情，区分事实和猜测，允许多种解释。"
        "只讲最相关的一种可能，不归责、不贴标签，不主动给行动方案或推荐活动。"
        "除非对方明确要求展开，否则用一段话，不超过120字。"
    ),
    Mode.SUGGEST: (
        "用户现在想听建议。只给一个符合时间和场景、可以拒绝的具体选择，"
        "用一句话解释理由。不假定用户已经采纳，不重复被拒绝的建议。"
        "用一小段话，不超过100字。给出第一个建议及理由后立即结束，不附加备选。"
    ),
}


@dataclass(frozen=True)
class Support:
    mode: Mode = Mode.NORMAL
    no_questions: bool = False

    @property
    def conversation_only(self) -> bool:
        return self.mode in (Mode.LISTEN, Mode.RELAX, Mode.ANALYZE)

    def guidance(self) -> str:
        if self.mode == Mode.NORMAL:
            return ""
        ending = (
            "本轮不提问，不追问细节。"
            if self.no_questions
            else "只有确有必要时才问一个可跳过的问题，不必以问题收尾。"
        )
        return EMPATHY + GUIDANCE[self.mode] + ending


DISTRESS = re.compile(
    r"很烦|好烦|烦躁|心烦|难过|焦虑|委屈|压力很?大|心情不好|想哭|倾诉|吐槽|"
    r"很失落|很孤单|很孤独|很沮丧|好难受|很难受|很紧张|很无助|很崩溃|很失望"
)
NEGATED = re.compile(
    r"(?:不是|不想|不再|不用|不要|不|没有|没|别|无需|不需要)(?:再|让我|给我|听|那么|太|很)?$"
)
LISTEN = re.compile(
    r"只想(?:聊|说|倾诉|吐槽|听你陪)|(?:先|只|就|能不能)?听我说|听我讲|听我倾诉|"
    r"陪我(?:聊|说说话|待一会|坐一会)|想安静一会|让我说完|不想说细节"
)
DECLINE = re.compile(
    r"(?:别|不要|不用|不想|不需要|先不).{0,6}(?:建议|出主意|分析|推荐|解决方案|劝我)"
)
STOP = re.compile(
    r"停一下|先停停|不想继续|别继续|就到这|(?:不想|不用|不要|别).{0,4}(?:放松|做练习)"
)
NO_QUESTIONS = re.compile(r"(?:别|不用|不要|不想|不必).{0,4}(?:问|说细节|回答|讲细节)|想安静")
RELAX = re.compile(
    r"(?:想|带我|陪我|帮我|先|一起|让我)?(?:放松一下|放松放松|缓一缓|缓缓|平静下来)|想放松|带我放松"
)
ANALYZE = re.compile(
    r"(?:帮我|想|一起|陪我|先|请|来)(?:一起)?(?:分析|梳理|理一理|理清|捋一捋)|分析一下"
)
ADVICE = re.compile(
    r"怎么办|该怎么做|给我.{0,16}(?:建议|主意|办法|方案)|想听.{0,3}建议|"
    r"有(?:什么|没有).{0,3}(?:建议|办法)|推荐(?!的|过)|可以做什么|想做点|做点什么|干点什么"
    r"|帮我想想办法|找个?活动"
)
CHOICES = {
    "倾听": Mode.LISTEN,
    "听我说": Mode.LISTEN,
    "放松": Mode.RELAX,
    "分析": Mode.ANALYZE,
    "找活动": Mode.SUGGEST,
    "给建议": Mode.SUGGEST,
}
CHANGE = re.compile(r"换个话题|不聊这个|说点别的|先到这里|聊点别的")
DATA = re.compile(r"步数|心率|健康概览|睡眠时长|活动时长|成长统计|课表|日程|空档|有空")
CLAUSE = re.compile(r"[，,。！!？?；;\n]|但是|不过|改成|还是|现在")


def _positive(pattern: re.Pattern, clause: str) -> bool:
    return any(
        not NEGATED.search(clause[max(0, m.start() - 8) : m.start()])
        for m in pattern.finditer(clause)
    )


def expresses_distress(text: str) -> bool:
    for clause in CLAUSE.split(text):
        if re.search(r"如果|假如", clause):
            continue
        if re.search(r"朋友|室友|同学|他很|她很|你很|他说|她说", clause) and not re.search(
            r"我(?:很|被|觉得|感到|好|有点)|让我", clause
        ):
            continue
        if _positive(DISTRESS, clause):
            return True
    return False


def _request(text: str) -> Mode | None:
    """Respect a change of mind. Declining advice still permits a request to reflect."""
    selected = None
    for clause in CLAUSE.split(text):
        if choice := CHOICES.get(clause.strip()):
            selected = choice
        elif CHANGE.search(clause):
            selected = Mode.NORMAL
        elif _positive(LISTEN, clause) or STOP.search(clause):
            selected = Mode.LISTEN
        elif _positive(ANALYZE, clause) and not DATA.search(clause):
            selected = Mode.ANALYZE
        elif _positive(RELAX, clause):
            selected = Mode.RELAX
        elif DECLINE.search(clause) and "以后" not in clause:
            if selected == Mode.SUGGEST and re.search(r"推荐(?!活动|了|$).+", clause):
                continue
            if selected not in (Mode.ANALYZE, Mode.RELAX):
                selected = Mode.LISTEN
        elif _positive(ADVICE, clause) and not re.search(r"为什么|为啥|解释|推荐理由|以后", clause):
            selected = Mode.SUGGEST
    if selected is None and NO_QUESTIONS.search(text):
        return Mode.LISTEN
    return selected


def _recent(history: list[dict]) -> Support:
    # A recommendation is permission for one answer only. Never inherit action requests.
    for turn in reversed(history[-8:]):
        if turn["role"] != "user":
            continue
        text = turn["text"][-600:]
        choice = _request(text)
        if choice is not None:
            return Support(choice, bool(NO_QUESTIONS.search(text) or STOP.search(text)))
        if DATA.search(text):
            return Support()
        if expresses_distress(text):
            return Support(Mode.LISTEN)
    return Support()


def choose_support(text: str, history: list[dict], *, vent: bool, task: bool) -> Support:
    requested = _request(text)
    previous = _recent(history)
    if requested == Mode.NORMAL:
        return Support()
    if requested == Mode.SUGGEST:
        # Leave ordinary activity requests to the standard recommendation policy.
        if (
            not vent
            and not previous.conversation_only
            and not re.search(r"建议|主意|怎么办|办法|听我说|先聊|只想聊|找活动", text)
        ):
            return Support()
    elif requested is None:
        if task:
            return Support()
        if vent:
            requested = Mode.LISTEN
        elif previous.conversation_only:
            requested = previous.mode
        else:
            return Support()
    last = history[-1] if history else {}
    already_asked = last.get("role") == "assistant" and re.search(r"[?？]", last["text"])
    no_questions = (
        NO_QUESTIONS.search(text)
        or STOP.search(text)
        or already_asked
        or (previous.no_questions and requested == previous.mode)
    )
    return Support(requested, bool(no_questions))
