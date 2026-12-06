#!/usr/bin/env python3
"""将新例句批次合并进词库 JSON，并执行去重与完整性校验。

批次文件格式（JSON 数组）:
    [{"i": 61, "hw": "authorize", "en": "...", "zh": "..."}, ...]
其中 i 为目标文件中该词条的下标，hw 为该词条的 headword（可选，用于防止下标错位）。

校验项:
  1. 下标必须落在目标文件词条范围内，且 hw 与目标文件同下标的 headword 一致；
  2. 新英文例句不得与该词条在源文件中的任何例句相同（忽略大小写与首尾标点）；
  3. 新英文例句不得在全部已写入例句中重复出现；
  4. 中文释义不得为空。

任一校验失败则整批拒绝写入，并逐条列出问题条目。

用法:
    python apply_new_examples.py BATCH.json --target TARGET.json --source SOURCE.json
    python apply_new_examples.py --status --target TARGET.json --source SOURCE.json

可选参数:
    --work DIR   备份与进度文件的存放目录，默认为 TARGET 所在目录下的 work/
"""

import argparse
import json
import os
import re
import shutil
import sys
from datetime import datetime


def norm(text):
    """归一化用于查重的英文例句文本。"""
    return re.sub(r"\s+", " ", text.strip().lower().rstrip(".?!"))


def load(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def dump(path, data):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    os.replace(tmp, path)


def resolve_work_dir(target, work_arg):
    if work_arg:
        return work_arg
    default = os.path.join(os.path.dirname(os.path.abspath(target)), "work")
    return default if os.path.isdir(default) else os.path.dirname(os.path.abspath(target))


def print_status(target, source):
    target_words = load(target)["words"]
    source_words = load(source)["words"]
    done = [i for i, (t, s) in enumerate(zip(target_words, source_words))
            if t.get("examples") != s.get("examples")]
    print(json.dumps({
        "total_words": len(target_words),
        "rewritten_words": len(done),
        "last_done_index": max(done) if done else -1,
        "words_without_examples": sum(1 for w in target_words if not w.get("examples")),
        "next_index": (max(done) + 1) if done else 0,
    }, ensure_ascii=False, indent=2))


def apply_batch(batch_path, target, source, work_dir):
    batch = load(batch_path)
    target_data = load(target)
    source_data = load(source)
    words = target_data["words"]
    source_words = source_data["words"]

    existing = {}
    for w in words:
        for ex in w.get("examples", []):
            existing.setdefault(norm(ex["en"]), w["headword"])

    errors = []
    for item in batch:
        i = item["i"]
        if not (0 <= i < len(words)):
            errors.append(f"索引越界: {i}")
            continue
        headword = words[i]["headword"]
        if "hw" in item and item["hw"] != headword:
            errors.append(f"索引 {i} 词条不匹配: 期望 {headword}, 实际 {item['hw']}")
            continue
        key = norm(item["en"])
        if any(norm(old["en"]) == key for old in source_words[i].get("examples", [])):
            errors.append(f"[{headword}] 与源例句重复: {item['en']}")
            continue
        owner = existing.get(key)
        if owner and owner != headword:
            errors.append(f"[{headword}] 与其他词条例句重复({owner}): {item['en']}")
            continue
        if not item.get("zh", "").strip():
            errors.append(f"[{headword}] 缺少中文释义")

    if errors:
        print("校验失败，未写入：")
        for err in errors:
            print("  -", err)
        return 2

    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    os.makedirs(work_dir, exist_ok=True)
    backup = os.path.join(work_dir, f"backup-{os.path.basename(target)}-{stamp}.json")
    shutil.copy2(target, backup)

    for item in batch:
        words[item["i"]]["examples"] = [{"en": item["en"].strip(), "zh": item["zh"].strip()}]

    dump(target, target_data)
    dump(os.path.join(work_dir, "progress.json"), {
        "next_index": max(x["i"] for x in batch) + 1,
        "updated_at": stamp,
        "last_batch": os.path.basename(batch_path),
        "applied": len(batch),
    })

    print(f"已写入 {len(batch)} 条，索引范围 {min(x['i'] for x in batch)}-{max(x['i'] for x in batch)}")
    print(f"备份: {backup}")
    print_status(target, source)
    return 0


def main():
    parser = argparse.ArgumentParser(description="合并例句批次并校验")
    parser.add_argument("batch", nargs="?", help="批次 JSON 文件路径")
    parser.add_argument("--target", required=True, help="目标词库 JSON 文件")
    parser.add_argument("--source", required=True, help="源例句 JSON 文件，仅用于查重")
    parser.add_argument("--work", help="备份与进度文件目录")
    parser.add_argument("--status", action="store_true", help="仅输出当前进度")
    args = parser.parse_args()

    if not os.path.isfile(args.target):
        parser.error(f"目标文件不存在: {args.target}")
    if not os.path.isfile(args.source):
        parser.error(f"源文件不存在: {args.source}")

    if args.status:
        print_status(args.target, args.source)
        return 0

    if not args.batch:
        parser.error("未指定批次文件；如需查看进度请加 --status")
    if not os.path.isfile(args.batch):
        parser.error(f"批次文件不存在: {args.batch}")

    work_dir = resolve_work_dir(args.target, args.work)
    return apply_batch(args.batch, args.target, args.source, work_dir)


if __name__ == "__main__":
    sys.exit(main())
