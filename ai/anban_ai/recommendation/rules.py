"""Auditable defaults. Keys are local tags, never substitute them for backend IDs."""

WEIGHTS = {
    "need": 25,
    "interest": 20,
    "energy": 15,
    "time": 10,
    "scene": 10,
    "feedback": 10,
    "novelty": 10,
}

TOPICS = {
    "photo": (
        "摄影",
        "拍照",
        "拍摄",
        "拍一张",
        "拍下",
        "拍光影",
        "光影",
        "照相",
        "构图",
        "拍张",
        "photography",
    ),
    "sketch": ("绘画", "速写", "素描", "配色", "画画", "画下", "涂鸦", "画一", "drawing"),
    "music": ("听歌", "听一首", "听音乐", "音乐", "乐曲", "旋律", "唱歌", "歌曲"),
    "walk": ("走一圈", "散步", "慢走", "快走", "漫步", "走一小圈", "步行", "walking"),
    "running": ("跑步", "慢跑", "快跑", "跑圈", "冲刺", "run"),
    "relax": ("呼吸", "放松", "冥想", "静坐", "正念", "换换脑子"),
    "stretch": ("伸展", "拉伸", "舒展"),
    "reading": ("读书", "阅读", "读一", "看书"),
    "writing": ("写作", "写日记", "写诗", "随笔", "日记"),
    "plan": ("整理计划", "整理安排", "待办", "规划"),
    "basketball": ("投篮", "篮球"),
    "cycling": ("骑车", "骑行"),
    "games": ("游戏", "桌游"),
    "languages": ("英语", "外语", "单词"),
    "programming": ("编程", "写代码"),
    "dance": ("舞蹈", "跳舞"),
    "skipping": ("跳绳",),
}
RELATED = (
    {"photo", "sketch"},
    {"photo", "walk"},
    {"music", "dance"},
    {"reading", "writing", "languages"},
    {"walk", "running", "cycling"},
    {"stretch", "relax"},
    {"music", "relax"},
)
PLACES = {
    "classroom": ("教室", "课桌"),
    "dorm": ("宿舍", "寝室", "dormitory"),
    "library": ("图书馆", "阅览室"),
    "indoor": (
        "室内",
        "屋内",
        "楼内",
        "走廊",
        "不出楼",
        "不出门",
        "不去户外",
        "不去室外",
        "不想出楼",
    ),
    "outdoor": ("户外", "室外", "操场", "校园小路", "公园", "出门散步", "草坪", "操场上"),
}
INDOOR = {"classroom", "library", "dorm"}
SOCIAL = {
    "solo": (
        "独自",
        "一个人",
        "自己",
        "单人",
        "独处",
        "独立完成",
        "不社交",
        "不想社交",
        "alone",
        "individual",
    ),
    "group": (
        "多人",
        "双人",
        "结伴",
        "同伴",
        "组队",
        "两个人",
        "搭档",
        "邀请",
        "一起",
        "partner",
        "pair",
    ),
}
INTENSITIES = {
    "low": ("低强度", "轻松", "轻度", "舒缓", "别太累", "轻柔", "轻缓", "慢走", "静坐", "light"),
    "medium": ("中等强度", "中强度", "快走", "慢跑", "moderate"),
    "high": ("高强度", "剧烈", "冲刺", "快跑", "跳绳", "hiit", "vigorous"),
}
GENTLE = {"photo", "music", "relax", "sketch", "reading", "writing", "stretch", "plan", "walk"}
MATERIALS = {
    "手机": ("手机", "phone"),
    "相机": ("相机", "camera"),
    "耳机": ("耳机", "headphones"),
    "纸": ("纸", "本子", "笔记本", "便签"),
    "笔": ("笔", "画笔", "铅笔"),
    "电脑": ("电脑", "平板"),
    "球": ("篮球", "足球", "排球"),
    "瑜伽垫": ("瑜伽垫",),
    "自行车": ("单车", "自行车"),
    "书": ("书本", "课本", "一本书"),
    "水杯": ("杯子", "水杯"),
}
