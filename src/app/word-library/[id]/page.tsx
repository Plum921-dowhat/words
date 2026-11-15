"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { speak } from "@/lib/tts";
import { WordFields } from "@/components/WordFields";
import { ROOT_LIBRARY_ID, loadWordRoots, toRootItems, splitRefs, type RootItem } from "@/lib/wordroot";
import { useDebounced, highlight } from "@/lib/useSearch";

interface Word {
  id: string;
  headword: string;
  phoneticUk?: string | null;
  phoneticUs?: string | null;
  pos?: string | null;
  definitionCn?: string | null;
  definitionEn?: string | null;
  difficulty?: number | null;
  examples?: string | null;
}

interface LibraryInfo {
  id: string;
  title: string;
  desc: string | null;
  level: string;
  isSystem?: boolean;
  canEdit?: boolean;
  canPurge?: boolean;
}

// 编辑弹窗的表单字段；pos / examples 以 JSON 文本编辑
interface EditForm {
  headword: string;
  phoneticUk: string;
  phoneticUs: string;
  definitionCn: string;
  definitionEn: string;
  difficulty: string;
  pos: string;
  examples: string;
}

const EMPTY_EDIT: EditForm = {
  headword: "",
  phoneticUk: "",
  phoneticUs: "",
  definitionCn: "",
  definitionEn: "",
  difficulty: "3",
  pos: "",
  examples: "",
};

const LEVEL_LABEL: Record<string, string> = {
  CET4: "四级", CET6: "六级", KY: "考研", COMMON: "通用",
  TEM4: "专四", TEM8: "专八", IELTS: "雅思", TOEFL: "托福",
};

export default function LibraryDetailPage() {
  const { id } = useParams() as { id: string };
  const router = useRouter();
  const { status } = useSession();
  const [lib, setLib] = useState<LibraryInfo | null>(null);
  const [words, setWords] = useState<Word[]>([]);
  const [rootItems, setRootItems] = useState<RootItem[]>([]);
  const [rootQuery, setRootQuery] = useState("");
  const [rootField, setRootField] = useState<"all" | "key" | "meaning" | "example">("all");
  const [wordQuery, setWordQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [addingId, setAddingId] = useState<string | null>(null);
  const [addedIds, setAddedIds] = useState<Set<string>>(new Set());
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [editing, setEditing] = useState<Word | null>(null);
  const [editForm, setEditForm] = useState<EditForm>(EMPTY_EDIT);
  const [saving, setSaving] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);

  const isRoot = id === ROOT_LIBRARY_ID;
  const canEditWords = !!lib?.canEdit && !isRoot;
  const debouncedRoot = useDebounced(rootQuery, 150);
  const debouncedWord = useDebounced(wordQuery, 150);

  const MAX_ROOT_RESULTS = 100;
  const WORD_PAGE = 100;
  const [visibleWords, setVisibleWords] = useState(WORD_PAGE);

  const wordFiltered = useMemo(() => {
    const q = debouncedWord.trim().toLowerCase();
    return q
      ? words.filter(
          (w) =>
            (w.headword ?? "").toLowerCase().includes(q) ||
            (w.definitionCn ?? "").toLowerCase().includes(q)
        )
      : words;
  }, [words, debouncedWord]);

  useEffect(() => {
    setVisibleWords(WORD_PAGE);
  }, [debouncedWord, words]);
  const rootFiltered = useMemo(() => {
    const q = debouncedRoot.trim().toLowerCase();
    if (q.length < 2) return rootItems; // 单字符不搜索，避免命中全量导致过载
    return rootItems.filter((it) => {
      const fields =
        rootField === "key"
          ? [it.key]
          : rootField === "meaning"
          ? [it.entry.meaning ?? ""]
          : rootField === "example"
          ? (it.entry.example ?? [])
          : [it.key, it.entry.meaning ?? "", ...(it.entry.example ?? [])];
      return fields.some((f) => (f ?? "").toLowerCase().includes(q));
    });
  }, [rootItems, debouncedRoot, rootField]);

  const rootShown = rootFiltered.slice(0, MAX_ROOT_RESULTS);
  const rootTruncated = rootFiltered.length > rootShown.length;
  // 仅当用户输入了 1 个字符时才提示（空查询正常展示全量）
  const rootIsTooShort = debouncedRoot.trim().length === 1;
  // 单字符时不高亮，避免全量卡片被高亮成海量节点
  const rootHL = rootIsTooShort ? "" : debouncedRoot;

  async function load() {
    try {
      if (isRoot) {
        const dict = await loadWordRoots();
        setLib({ id: ROOT_LIBRARY_ID, title: "词根词缀库", desc: "英文词根 / 词缀速查", level: "COMMON" });
        setRootItems(toRootItems(dict));
      } else {
        const res = await fetch(`/api/word-library/${id}`);
        if (res.ok) {
          const d = await res.json();
          setLib(d.library);
          setWords(d.words ?? []);
        }
      }
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (status === "authenticated") load();
    else setLoading(false);
  }, [id, status]);

  async function addAll() {
    setAdding(true);
    setMsg(null);
    try {
      const res = await fetch(`/api/word-library/${id}`, { method: "POST" });
      const d = await res.json();
      if (res.ok) setMsg({ ok: true, text: d.added > 0 ? `已加入 ${d.added} 个单词到生词本` : "生词本中已包含这些单词" });
      else setMsg({ ok: false, text: d.error ?? "操作失败" });
    } finally {
      setAdding(false);
    }
  }

  async function addOne(word: Word) {
    setAddingId(word.id);
    setMsg(null);
    try {
      const res = await fetch("/api/words/add", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ headword: word.headword }),
      });
      const d = await res.json();
      if (res.ok) {
        setAddedIds((prev) => new Set(prev).add(word.id));
        setMsg({ ok: true, text: d.alreadyExisted ? "该词已在生词本中" : `已加入「${word.headword}」到生词本` });
      } else {
        setMsg({ ok: false, text: d.error ?? "操作失败" });
      }
    } finally {
      setAddingId(null);
    }
  }

  async function removeLib() {
    if (!confirm("确定删除该词库？仅删除词库与单词的关联，不影响生词本中的学习记录。")) return;
    const res = await fetch(`/api/word-library/${id}`, { method: "DELETE" });
    if (res.ok) {
      router.push("/word-library");
    } else {
      const d = await res.json().catch(() => null);
      setMsg({ ok: false, text: d?.error ?? "删除失败" });
    }
  }

  // 打开编辑弹窗，用当前单词内容预填表单
  function openEdit(w: Word) {
    setEditing(w);
    setEditForm({
      headword: w.headword ?? "",
      phoneticUk: w.phoneticUk ?? "",
      phoneticUs: w.phoneticUs ?? "",
      definitionCn: w.definitionCn ?? "",
      definitionEn: w.definitionEn ?? "",
      difficulty: String(w.difficulty ?? 3),
      pos: w.pos ?? "",
      examples: w.examples ?? "",
    });
    setMsg(null);
  }

  async function saveEdit() {
    if (!editing) return;
    setSaving(true);
    setMsg(null);
    try {
      const res = await fetch(`/api/word-library/${id}/words/${editing.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          headword: editForm.headword,
          phoneticUk: editForm.phoneticUk,
          phoneticUs: editForm.phoneticUs,
          definitionCn: editForm.definitionCn,
          definitionEn: editForm.definitionEn,
          difficulty: Number(editForm.difficulty),
          pos: editForm.pos,
          examples: editForm.examples,
        }),
      });
      const d = await res.json();
      if (res.ok) {
        setMsg({ ok: true, text: `已更新「${d.word.headword}」` });
        setEditing(null);
        await load();
      } else {
        setMsg({ ok: false, text: d.error ?? "保存失败" });
      }
    } finally {
      setSaving(false);
    }
  }

  // 从词库移除单词：仅解除关联，Word 行保留在词典中，生词本学习记录不受影响
  async function removeWord(w: Word) {
    if (!confirm(`确定将「${w.headword}」从词库移除？单词本身保留在词典中，不影响生词本学习记录。`)) return;
    setRemovingId(w.id);
    setMsg(null);
    try {
      const res = await fetch(`/api/word-library/${id}/words/${w.id}`, { method: "DELETE" });
      if (res.ok) {
        setWords((prev) => prev.filter((x) => x.id !== w.id));
        setMsg({ ok: true, text: `已移除「${w.headword}」` });
      } else {
        const d = await res.json().catch(() => null);
        setMsg({ ok: false, text: d?.error ?? "移除失败" });
      }
    } finally {
      setRemovingId(null);
    }
  }

  // 彻底删除词条：物理删除 Word 行，所有词库收录与学习记录级联消失。
  // 先拉取使用统计展示影响面，确认后执行。
  async function purgeWord() {
    if (!editing) return;
    setMsg(null);
    try {
      const res = await fetch(`/api/words/${editing.id}/purge`);
      if (!res.ok) {
        const d = await res.json().catch(() => null);
        setMsg({ ok: false, text: d?.error ?? "获取词条信息失败" });
        return;
      }
      const { word, usage } = await res.json();
      const lines = [
        `被 ${usage.libraries} 个词库收录`,
        `被 ${usage.wordbooks} 本词书收录`,
        `${usage.userWordbook} 名用户的生词本中存在`,
        `共 ${usage.reviewLogs} 条复习记录`,
      ];
      const ok = confirm(
        `⚠️ 彻底删除「${word}」将把该词条从词典中物理删除且不可恢复：\n\n` +
          lines.map((s) => `· ${s}`).join("\n") +
          `\n\n所有关联数据将一并删除。确定继续？`
      );
      if (!ok) return;
      const del = await fetch(`/api/words/${editing.id}/purge`, { method: "DELETE" });
      if (del.ok) {
        setMsg({ ok: true, text: `已彻底删除词条「${word}」` });
        setEditing(null);
        await load();
      } else {
        const d = await del.json().catch(() => null);
        setMsg({ ok: false, text: d?.error ?? "删除失败" });
      }
    } finally {
      // 无持久 loading 状态需要复位
    }
  }

  if (status === "unauthenticated") {
    return <div className="card mt-10 text-center">请先 <Link href="/login" className="text-brand-600">登录</Link> 查看单词库。</div>;
  }
  if (loading) return <p className="mt-10 text-center text-slate-400">加载中…</p>;

  return (
    <div>
      <Link href="/word-library" className="text-sm text-brand-600">← 返回单词库</Link>
      <div className="mb-4 mt-2 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-slate-800">
            {lib?.title}
            {lib?.isSystem && (
              <span className="ml-2 rounded bg-slate-200 px-2 py-0.5 text-xs font-normal text-slate-600">系统级</span>
            )}
          </h1>
          <p className="mt-1 text-xs text-slate-400">
            {lib ? LEVEL_LABEL[lib.level] ?? lib.level : ""} · {isRoot ? `${rootItems.length} 词根词缀` : `${words.length} 词`}
            {lib?.desc ? ` · ${lib.desc}` : ""}
          </p>
        </div>
        {!isRoot && !lib?.isSystem && (
          <div className="flex items-center gap-2">
            <button onClick={addAll} disabled={adding} className="btn-primary">
              {adding ? "加入中…" : "全部加入生词本"}
            </button>
            <button onClick={removeLib} className="btn-ghost text-red-600 hover:bg-red-50">
              🗑 删除词库
            </button>
          </div>
        )}
      </div>

      {msg && (
        <p className={msg.ok ? "mb-3 text-sm text-emerald-600" : "mb-3 text-sm text-red-600"}>{msg.text}</p>
      )}

      {isRoot ? (
        <>
          <div className="mb-3 space-y-2">
            <input
              value={rootQuery}
              onChange={(e) => setRootQuery(e.target.value)}
              placeholder="搜索词根 / 含义 / 例词…"
              className="input w-full"
            />
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {(["all", "key", "meaning", "example"] as const).map((f) => (
                <button
                  key={f}
                  onClick={() => setRootField(f)}
                  className={`rounded-full px-3 py-1 ${
                    rootField === f ? "bg-brand-600 text-white" : "bg-slate-100 text-slate-600"
                  }`}
                >
                  {f === "all" ? "全部" : f === "key" ? "词根" : f === "meaning" ? "含义" : "例词"}
                </button>
              ))}
            </div>
          </div>
          <p className="mb-2 text-xs text-slate-400">找到 {rootFiltered.length} / {rootItems.length} 条</p>
          {rootIsTooShort && (
            <div className="card mb-3 text-center text-sm text-amber-600">
              请输入至少 2 个字符以搜索（单字符匹配量过大）。
            </div>
          )}
          {!rootIsTooShort && rootFiltered.length === 0 ? (
            <div className="card text-center text-slate-500">未找到匹配的词根 / 词缀。</div>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              {rootShown.map((it) => {
                const syns = splitRefs(it.entry.synonyms);
                const ants = splitRefs(it.entry.antonyms);
                return (
                  <div key={it.key} className="card card-flow">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-lg font-semibold">{highlight(it.key, rootHL)}</span>
                      {it.entry.class && (
                        <span className="rounded bg-brand-50 px-2 py-0.5 text-xs text-brand-700">
                          {it.entry.class}
                        </span>
                      )}
                      {it.entry.origin && (
                        <span className="text-xs text-slate-400">{it.entry.origin}</span>
                      )}
                    </div>
                    {it.entry.meaning && (
                      <p className="mt-1 text-sm text-slate-600">{highlight(it.entry.meaning, rootHL)}</p>
                    )}
                    {it.entry.example && it.entry.example.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1">
                        {it.entry.example.map((ex) => (
                          <span
                            key={ex}
                            className="rounded bg-slate-100 px-2 py-0.5 text-xs text-slate-600"
                          >
                            {highlight(ex, rootHL)}
                          </span>
                        ))}
                      </div>
                    )}
                    {(syns.length > 0 || ants.length > 0) && (
                      <div className="mt-2 space-y-1 text-xs">
                        {syns.length > 0 && (
                          <div>
                            <span className="text-slate-400">同义：</span>
                            {syns.map((r) => (
                              <button
                                key={r}
                                onClick={() => setRootQuery(r)}
                                className="ml-1 text-brand-600 underline"
                              >
                                {r}
                              </button>
                            ))}
                          </div>
                        )}
                        {ants.length > 0 && (
                          <div>
                            <span className="text-slate-400">反义：</span>
                            {ants.map((r) => (
                              <button
                                key={r}
                                onClick={() => setRootQuery(r)}
                                className="ml-1 text-brand-600 underline"
                              >
                                {r}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          {rootTruncated && (
            <p className="mt-3 text-xs text-slate-400">
              已显示前 {rootShown.length} 条，共 {rootFiltered.length} 条匹配，请输入更精确的查询词。
            </p>
          )}
        </>
      ) : (
        <>
          <input
            value={wordQuery}
            onChange={(e) => setWordQuery(e.target.value)}
            placeholder="搜索单词 / 释义…"
            className="input mb-4 w-full"
          />
          {words.length === 0 ? (
            <div className="card text-center text-slate-500">该词库暂无单词。</div>
          ) : (
            (() => {
              const sliced = wordFiltered.slice(0, visibleWords);
              return (
                <>
                  <p className="mb-2 text-xs text-slate-400">
                    已显示 {Math.min(visibleWords, wordFiltered.length)} / {wordFiltered.length} 个单词
                  </p>
                  {wordFiltered.length === 0 ? (
                    <div className="card text-center text-slate-500">未找到匹配单词。</div>
                  ) : (
                    <>
                      <div className="grid gap-3 sm:grid-cols-2">
                        {sliced.map((w) => (
                          <div key={w.id} className="card card-flow">
                            <div className="flex items-start justify-between">
                              <div className="min-w-0">
                                <div className="flex items-center gap-2">
                                  <span className="text-lg font-semibold">{highlight(w.headword, debouncedWord)}</span>
                                  {w.phoneticUs && <span className="text-sm text-slate-400">/{w.phoneticUs}/</span>}
                                </div>
                                {w.definitionCn && <p className="mt-1 text-sm text-slate-600">{highlight(w.definitionCn, debouncedWord)}</p>}
                                <WordFields pos={w.pos} examples={w.examples} />
                              </div>
                              <div className="flex shrink-0 flex-col items-end gap-2">
                                <button onClick={() => speak(w.headword)} className="btn-ghost px-2 py-1">🔊</button>
                                <button
                                  onClick={() => addOne(w)}
                                  disabled={addingId === w.id || addedIds.has(w.id)}
                                  className={`btn-ghost px-2 py-1 ${addedIds.has(w.id) ? "text-emerald-600" : "text-brand-600"}`}
                                >
                                  {addedIds.has(w.id) ? "✓ 已加入" : addingId === w.id ? "加入中…" : "＋ 生词本"}
                                </button>
                                {canEditWords && (
                                  <>
                                    <button onClick={() => openEdit(w)} className="btn-ghost px-2 py-1 text-slate-500" title="编辑单词">
                                      ✏️ 编辑
                                    </button>
                                    <button
                                      onClick={() => removeWord(w)}
                                      disabled={removingId === w.id}
                                      className="btn-ghost px-2 py-1 text-red-500"
                                      title="从词库移除"
                                    >
                                      {removingId === w.id ? "移除中…" : "🗑 移除"}
                                    </button>
                                  </>
                                )}
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                      {visibleWords < wordFiltered.length && (
                        <div className="mt-4 text-center">
                          <button
                            onClick={() => setVisibleWords((v) => v + WORD_PAGE)}
                            className="btn-ghost"
                          >
                            加载更多（还剩 {wordFiltered.length - visibleWords} 个）
                          </button>
                        </div>
                      )}
                    </>
                  )}
                </>
              );
            })()
          )}
        </>
      )}

      {editing && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="card max-h-[90vh] w-full max-w-lg overflow-y-auto">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-lg font-semibold text-slate-800">编辑单词</h2>
              <button onClick={() => setEditing(null)} className="btn-ghost px-2 py-1 text-slate-400">✕</button>
            </div>
            <div className="space-y-3">
              <div className="grid grid-cols-3 gap-2">
                <div className="col-span-1">
                  <label className="mb-1 block text-xs text-slate-500">单词</label>
                  <input
                    value={editForm.headword}
                    onChange={(e) => setEditForm({ ...editForm, headword: e.target.value })}
                    className="input w-full"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-slate-500">英式音标</label>
                  <input
                    value={editForm.phoneticUk}
                    onChange={(e) => setEditForm({ ...editForm, phoneticUk: e.target.value })}
                    className="input w-full"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-slate-500">美式音标</label>
                  <input
                    value={editForm.phoneticUs}
                    onChange={(e) => setEditForm({ ...editForm, phoneticUs: e.target.value })}
                    className="input w-full"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-500">中文释义</label>
                <input
                  value={editForm.definitionCn}
                  onChange={(e) => setEditForm({ ...editForm, definitionCn: e.target.value })}
                  className="input w-full"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-500">英文释义（可选）</label>
                <input
                  value={editForm.definitionEn}
                  onChange={(e) => setEditForm({ ...editForm, definitionEn: e.target.value })}
                  className="input w-full"
                />
              </div>
              <div className="grid grid-cols-[1fr_6rem] gap-2">
                <div>
                  <label className="mb-1 block text-xs text-slate-500">
                    {`词性释义（JSON 数组，每项形如 {"pos": "n.", "def": "释义"}）`}
                  </label>
                  <textarea
                    value={editForm.pos}
                    onChange={(e) => setEditForm({ ...editForm, pos: e.target.value })}
                    rows={3}
                    className="input w-full font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-slate-500">难度 (1~5)</label>
                  <input
                    type="number"
                    min={1}
                    max={5}
                    value={editForm.difficulty}
                    onChange={(e) => setEditForm({ ...editForm, difficulty: e.target.value })}
                    className="input w-full"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-500">
                  {`例句（JSON 数组，每项形如 {"en": "…", "zh": "…"}）`}
                </label>
                <textarea
                  value={editForm.examples}
                  onChange={(e) => setEditForm({ ...editForm, examples: e.target.value })}
                  rows={4}
                  className="input w-full font-mono text-xs"
                />
              </div>
              <p className="text-xs text-amber-600">
                注意：单词数据为全局词典内容，修改会影响所有引用该词的词库与词书。
              </p>
              {lib?.canPurge && (
                <div className="rounded border border-red-200 bg-red-50 p-3">
                  <p className="text-xs text-red-600">危险操作：从词典中彻底删除该词条，所有词库收录与用户学习记录将级联删除且不可恢复。</p>
                  <button onClick={purgeWord} className="btn-ghost mt-2 text-red-600 hover:bg-red-100">
                    🗑 彻底删除词条
                  </button>
                </div>
              )}
              <div className="flex justify-end gap-2 pt-1">
                <button onClick={() => setEditing(null)} className="btn-ghost">取消</button>
                <button onClick={saveEdit} disabled={saving} className="btn-primary">
                  {saving ? "保存中…" : "保存"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
