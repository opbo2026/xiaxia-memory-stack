# -*- coding: utf-8 -*-
"""发布材料数字自洽核查（2026-12-09）

用法: python publish/verify_numbers.py

判据:
  1. 任何文件不得含过期数字（STALE）
  2. 主文档必须含全套实测值；基金文案必须含核心三数；插件 README 必须含对比两数

数字来源（2026-12-09 实测）:
  26,123  官方 agent sqlite 的 memory_index_chunks 行数
  519,462  MySQL ai_memory.memories 行数
  415,001  MySQL ai_memory.tool_call_records 行数
  144,210  MySQL ai_memory.structured_memory 行数
  458,425  Qdrant l3_memories_recent points_count
  779      L2 sqlite experiences 行数
  257      L2 sqlite memory_atoms 行数
  413      lessons/*.md 文件数
"""
import io
import os

BASE = os.path.dirname(os.path.abspath(__file__))
MAIN = os.path.join(BASE, "memory-stack", "README.md")
ZH = os.path.join(BASE, "memory-stack", "README.zh-CN.md")
FUND = os.path.join(BASE, "memory-stack", "FUNDING_REQUEST.md")
PREP = os.path.join(BASE, "memory-stack-plugin", "README.md")
ALL = [MAIN, ZH, FUND, PREP]

STALE = [
    "26,077", "263,959", "219,657", "118,542",
    "264K", "10\u00d7 blind", "10 \u500d\u76f2\u533a",
]

MAIN_MUST = ["26,123", "519,462", "415,001", "144,210", "458,425", "779", "257", "413"]
FUND_MUST = ["26,123", "519,462", "458,425", "779"]
PREP_MUST = ["26,123", "519,462"]


def main():
    problems = []
    for path in ALL:
        if not os.path.exists(path):
            problems.append((os.path.basename(path), "FILE MISSING", path))
            continue
        text = io.open(path, encoding="utf-8").read()
        name = os.path.basename(path) + " @ " + os.path.basename(os.path.dirname(path))
        for stale in STALE:
            if stale in text:
                problems.append((name, stale, "STALE VALUE PRESENT"))

    for path, musts in ((MAIN, MAIN_MUST), (ZH, MAIN_MUST), (FUND, FUND_MUST), (PREP, PREP_MUST)):
        if not os.path.exists(path):
            continue
        text = io.open(path, encoding="utf-8").read()
        name = os.path.basename(path) + " @ " + os.path.basename(os.path.dirname(path))
        for must in musts:
            if must not in text:
                problems.append((name, must, "MISSING"))

    if problems:
        print("FAIL: %d problem(s)" % len(problems))
        for row in problems:
            print("   %-46s %-22s %s" % row)
        return 1
    print("PASS: 数字自洽（无旧值残留，关键值齐全）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
