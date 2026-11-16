"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSession } from "next-auth/react";
import { ROOT_LIBRARY_ID } from "@/lib/wordroot";
import { WordFields } from "@/components/WordFields";
import { WordEditDialog, type EditableWord } from "@/components/WordEditDialog";
import { speak } from "@/lib/tts";
import { useDebounced } from "@/lib/useSearch";

interface Library {
  id: string;
  title: string;
  desc: string | null;
  level: string;
  createdAt: string;
  isSystem?: boolean;
  _count: { words: number };
}

interface SearchLib {
  id: string;
  title: string;
  isSystem: boolean;
  canEdit: boolean;
  canPurge: boolean;
}

interface SearchWord {
  id: string;
  headword: string;
  phoneticUk?: string | null;
  phoneticUs?: string | null;
  pos?: string | null;
  definitionCn?: string | null;
  definitionEn?: string | null;
  difficulty?: number | null;
  examples?: string | null;       // 共享的系统例句
  myExamples?: string | null;     // 当前用户的个人覆盖例句（仅本人生效）
  hasCustomExample?: boolean;
  libraries: SearchLib[];
}

interface ImportForm {
  title: string;
  level: string;
  desc: string;
  content: string;
  asSystem: boolean;
}

const LEVEL_LABEL: Record<string, string> = {
  CET4: "四级", CET6: "六级", KY: "考研", COMMON: "通用",
  TEM4: "专四", TEM8: "专八", IELTS: "雅思", TOEFL: "托福",
};
const LEVELS = Object.keys(LEVEL_LABEL);

export default function WordLibraryPage() {
  const { status } = useSession();
  const [libs, setLibs] = useState<Library[]>([]);
  const [loading, setLoading] = useState(true);

  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<ImportForm>({ title: "", level: "COMMON", desc: "", content: "", asSystem: false });
  const [submitting, setSubmitting] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [query, setQuery] = useState("");
  const [wordQuery, setWordQuery] = useState("");
  const [wordResults, setWordResults] = useState<SearchWord[] | null>(null);
  const [wordSearching, setWordSearching] = useState(false);
  const debouncedWordQuery = useDebounced(wordQuery, 250);

  // 搜索结果卡片的操作状态：加入生词本 / 编辑 / 从词库移除
  const [addedIds, setAddedIds] = useState<Set<string>>(new Set());
  const [addingId, setAddingId] = useState<string | null>(null);
  const [editing, setEditing] = useState<{
    word: SearchWord; libId: string; canEdit: boolean; canPurge: boolean;
  } | null>(null);
  const [removing, setRemoving] = useState<{ wordId: string; libId: string } | null>(null);

  // 跨词库全局搜索：输入单词或释义片段，返回该词在全部可见词库中的收录情况
  useEffect(() => {
    const q = debouncedWordQuery.trim();
    if (!q) {
      setWordResults(null);
      setWordSearching(false);
      return;
    }
    let cancelled = false;
    setWordSearching(true);
    fetch(`/api/word-library/search?q=${encodeURIComponent(q)}`)
      .then((r) => (r.ok ? r.json() : { results: [] }))
      .then((d) => {
        if (!cancelled) setWordResults(d.results ?? []);
      })
      .catch(() => {
        if (!cancelled) setWordResults([]);
      })
      .finally(() => {
        if (!cancelled) setWordSearching(false);
      });
    return () => {
      cancelled = true;
    };
  }, [debouncedWordQuery]);

  async function load() {
    const res = await fetch("/api/word-library");
    if (res.ok) {
      const d = await res.json();
      setLibs(d.libraries ?? []);
    }
  }

  async function remove(id: string) {
    if (!confirm("确定删除该词库？仅删除词库与单词的关联，不影响生词本中的学习记录。")) return;
    const res = await fetch(`/api/word-library/${id}`, { method: "DELETE" });
    if (res.ok) {
      setMsg({ ok: true, text: "已删除词库" });
      await load();
    } else {
      const d = await res.json().catch(() => null);
      setMsg({ ok: false, text: d?.error ?? "删除失败" });
    }
  }

  // ---- 搜索结果卡片的单词操作 ----

  async function addOneToWordbook(w: SearchWord) {
    setAddingId(w.id);
    setMsg(null);
    try {
      const res = await fetch("/api/words/add", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ headword: w.headword }),
      });
      const d = await res.json();
      if (res.ok) {
        setAddedIds((prev) => new Set(prev).add(w.id));
        setMsg({ ok: true, text: d.alreadyExisted ? "该词已在生词本中" : `已加入「${w.headword}」到生词本` });
      } else {
        setMsg({ ok: false, text: d.error ?? "操作失败" });
      }
    } finally {
      setAddingId(null);
    }
  }

  function openEditWord(w: SearchWord) {
    // 全局编辑权（管理员 / 个人词库所有者）走 PATCH；普通用户仅自定义例句。
    // libId 仅全局编辑时用于鉴权，无词库收录时普通用户仍可自定义例句。
    const editableLib = w.libraries.find((l) => l.canEdit);
    const lib = editableLib ?? w.libraries[0] ?? null;
    setEditing({
      word: w,
      libId: lib?.id ?? "",
      canEdit: Boolean(editableLib),
      canPurge: Boolean(editableLib?.canPurge),
    });
    setMsg(null);
  }

  async function removeFromLibrary(w: SearchWord, lib: SearchLib) {
    if (!confirm(`确定将「${w.headword}」从「${lib.title}」移除？单词本身保留在词典中，不影响生词本学习记录。`)) return;
    setRemoving({ wordId: w.id, libId: lib.id });
    setMsg(null);
    try {
      const res = await fetch(`/api/word-library/${lib.id}/words/${w.id}`, { method: "DELETE" });
      if (res.ok) {
        setWordResults((prev) =>
          prev?.map((x) =>
            x.id === w.id ? { ...x, libraries: x.libraries.filter((l) => l.id !== lib.id) } : x
          ) ?? prev
        );
        setMsg({ ok: true, text: `已将「${w.headword}」移出「${lib.title}」` });
      } else {
        const d = await res.json().catch(() => null);
        setMsg({ ok: false, text: d?.error ?? "移除失败" });
      }
    } finally {
      setRemoving(null);
    }
  }

  // 编辑保存后同步更新搜索结果中的词条内容：
  // 全局编辑返回完整词条；个人例句覆盖仅更新 myExamples / hasCustomExample。
  function onEditSaved(updated: Partial<EditableWord>) {
    if (!editing) return;
    setWordResults((prev) =>
      prev?.map((x) => (x.id === editing.word.id ? { ...x, ...updated } : x)) ?? prev
    );
    setMsg({
      ok: true,
      text: editing.canEdit
        ? `已更新「${editing.word.headword}」`
        : `已保存「${editing.word.headword}」的个人例句`,
    });
  }

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return libs;
    return libs.filter((l) => {
      const label = LEVEL_LABEL[l.level] ?? l.level;
      return (
        l.title.toLowerCase().includes(q) ||
        (l.desc ?? "").toLowerCase().includes(q) ||
        label.toLowerCase().includes(q)
      );
    });
  }, [libs, query]);

  useEffect(() => {
    if (status !== "authenticated") { setLoading(false); return; }
    load().finally(() => setLoading(false));
  }, [status]);

  function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result ?? "").trim();
      if (!text) return;

      // Detect JSON import: prefill metadata and put the raw text into content.
      const patch: Partial<ImportForm> = { content: text };
      try {
        const js = JSON.parse(text);
        if (js && typeof js === "object" && !Array.isArray(js)) {
          if (js.title && !form.title) patch.title = String(js.title);
          if (js.desc != null && !form.desc) patch.desc = String(js.desc);
          if (js.level && LEVELS.includes(js.level)) patch.level = js.level;
        }
      } catch {
        // Not JSON — keep it as plain-text line content (append if needed).
        patch.content = form.content ? form.content + "\n" + text : text;
      }
      setForm((f) => ({ ...f, ...patch }));
    };
    reader.readAsText(file);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setMsg(null);
    try {
      const res = await fetch("/api/word-library", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const data = await res.json();
      if (res.ok) {
        setMsg({ ok: true, text: `导入成功，共 ${data.count} 个单词${data.isSystem ? "（系统级，所有用户可见）" : ""}` });
        setForm({ title: "", level: "COMMON", desc: "", content: "", asSystem: false });
        setShowForm(false);
        await load();
      } else {
        setMsg({ ok: false, text: data.error ?? "导入失败，请重试" });
      }
    } finally {
      setSubmitting(false);
    }
  }

  if (status === "unauthenticated") {
    return <div className="card mt-10 text-center">请先 <Link href="/login" className="text-brand-600">登录</Link> 查看单词库。</div>;
  }
  if (loading) return <p className="mt-10 text-center text-slate-400">加载中…</p>;

  return (
    <div>
      <div className="mb-4 flex items-center justify-between">
        <h1 className="text-2xl font-bold text-slate-800">单词库（{libs.length}）</h1>
        <button onClick={() => setShowForm((s) => !s)} className="btn-primary">
          {showForm ? "收起" : "＋ 导入词库"}
        </button>
      </div>

      <input
        value={wordQuery}
        onChange={(e) => setWordQuery(e.target.value)}
        placeholder="🔍 跨词库搜索单词 / 释义（在全部词库中查找）…"
        className="input mb-2 w-full"
      />

      {wordResults !== null && (
        <div className="mb-6">
          <p className="mb-2 text-xs text-slate-400">
            {wordSearching
              ? "搜索中…"
              : `找到 ${wordResults.length} 个匹配词条（精确匹配优先，最多显示 30 条）`}
          </p>
          {!wordSearching && wordResults.length === 0 && (
            <div className="card text-center text-sm text-slate-500">
              未找到匹配「{wordQuery.trim()}」的词条。
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            {wordResults.map((w) => {
              const editableLib = w.libraries.find((l) => l.canEdit);
              const effectiveExamples = w.myExamples ?? w.examples;
              return (
                <div key={w.id} className="card card-flow">
                  <div className="flex items-start justify-between">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-lg font-semibold">{w.headword}</span>
                        {w.phoneticUs && <span className="text-sm text-slate-400">/{w.phoneticUs}/</span>}
                      </div>
                      {w.definitionCn && <p className="mt-1 text-sm text-slate-600">{w.definitionCn}</p>}
                      <WordFields pos={w.pos} examples={effectiveExamples} />
                      {w.hasCustomExample && (
                        <p className="mt-1 text-[11px] text-amber-600">已显示你的自定义例句</p>
                      )}
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-2">
                      <button onClick={() => speak(w.headword)} className="btn-ghost px-2 py-1" title="发音">🔊</button>
                      <button
                        onClick={() => addOneToWordbook(w)}
                        disabled={addingId === w.id || addedIds.has(w.id)}
                        className={`btn-ghost px-2 py-1 ${addedIds.has(w.id) ? "text-emerald-600" : "text-brand-600"}`}
                        title="加入生词本"
                      >
                        {addedIds.has(w.id) ? "✓ 已加入" : addingId === w.id ? "加入中…" : "＋ 生词本"}
                      </button>
                      <button
                        onClick={() => openEditWord(w)}
                        className="btn-ghost px-2 py-1 text-slate-500"
                        title={editableLib ? "编辑单词" : "自定义例句"}
                      >
                        ✏️ {editableLib ? "编辑" : "例句"}
                      </button>
                    </div>
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-1">
                    <span className="text-xs text-slate-400">收录于：</span>
                    {w.libraries.length === 0 && (
                      <span className="text-xs text-slate-400">未收录于任何可见词库</span>
                    )}
                    {w.libraries.map((l) => (
                      <span
                        key={l.id}
                        className="inline-flex items-center gap-0.5 rounded bg-brand-50 text-xs text-brand-700"
                      >
                        <Link href={`/word-library/${l.id}`} className="px-2 py-0.5 hover:bg-brand-100 rounded">
                          {l.title}
                          {l.isSystem ? "" : "（个人）"}
                        </Link>
                        {l.canEdit && (
                          <button
                            onClick={() => removeFromLibrary(w, l)}
                            disabled={removing?.wordId === w.id && removing.libId === l.id}
                            title={`从「${l.title}」移除`}
                            className="px-1 py-0.5 text-brand-400 hover:text-red-600"
                          >
                            ✕
                          </button>
                        )}
                      </span>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {editing && (
        <WordEditDialog
          word={{
            ...editing.word,
            examples: editing.word.myExamples ?? editing.word.examples,
            systemExamples: editing.word.examples,
            hasCustomExample: editing.word.hasCustomExample,
          }}
          libId={editing.libId}
          canEdit={editing.canEdit}
          canPurge={editing.canPurge}
          onSaved={onEditSaved}
          onPurged={() => {
            setWordResults((prev) => prev?.filter((x) => x.id !== editing.word.id) ?? prev);
            setMsg({ ok: true, text: `已彻底删除词条「${editing.word.headword}」` });
          }}
          onClose={() => setEditing(null)}
        />
      )}

      <input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="搜索词库名称 / 难度（如 六级、考研）…"
        className="input mb-4 w-full"
      />

      {showForm && (
        <form onSubmit={submit} className="card mb-6 space-y-3">
          <div>
            <label className="mb-1 block text-sm text-slate-500">词库名称（必填）</label>
            <input
              value={form.title}
              onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
              placeholder="如 考研核心词"
              className="input w-full"
              required
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-sm text-slate-500">难度</label>
              <select
                value={form.level}
                onChange={(e) => setForm((f) => ({ ...f, level: e.target.value }))}
                className="input w-full"
              >
                {LEVELS.map((l) => (
                  <option key={l} value={l}>{LEVEL_LABEL[l]}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-sm text-slate-500">简介（可选）</label>
              <input
                value={form.desc}
                onChange={(e) => setForm((f) => ({ ...f, desc: e.target.value }))}
                placeholder="一句话描述"
                className="input w-full"
              />
            </div>
          </div>
          <div>
            <label className="mb-1 block text-sm text-slate-500">单词清单（支持三种格式，每行一个）</label>
            <textarea
              value={form.content}
              onChange={(e) => setForm((f) => ({ ...f, content: e.target.value }))}
              placeholder={'abandon [əˈbændən] v. 1. 抛弃，放弃 2. 离弃\nabnormal [æbˈnɔːməl] adj. 不正常的\n\n或：apple | 苹果\nbook | 书\n\n或 JSON：\n{"title":"考研核心词","words":[{"headword":"apple","definitionCn":"苹果"}]}'}
              rows={8}
              className="input w-full font-mono text-sm"
              required
            />
          </div>
          <div>
            <label className="mb-1 block text-sm text-slate-500">或从文件导入（.txt / .csv / .json）</label>
            <input type="file" accept=".txt,.csv,.json" onChange={onFile} className="block text-sm" />
            <p className="mt-1 text-xs text-slate-400">JSON 文件将自动识别并预填名称/难度/简介，支持 <code>{"{title, level, desc, words:[...]}"}</code> 或纯单词数组。</p>
          </div>
          <label className="flex items-center gap-2 text-sm text-slate-600">
            <input
              type="checkbox"
              checked={form.asSystem}
              onChange={(e) => setForm((f) => ({ ...f, asSystem: e.target.checked }))}
            />
            设为系统级词库（对所有用户可见，不归属个人账号；需管理员权限）
          </label>
          <div className="flex items-center gap-3">
            <button type="submit" disabled={submitting} className="btn-primary">
              {submitting ? "导入中…" : "导入词库"}
            </button>
            {msg && (
              <span className={msg.ok ? "text-sm text-emerald-600" : "text-sm text-red-600"}>{msg.text}</span>
            )}
          </div>
        </form>
      )}

      {libs.length === 0 && (
        <div className="card mt-4 text-center text-slate-500">
          还没有可见的词库。点击右上角「＋ 导入词库」，粘贴单词清单或上传 .txt / .csv / .json 文件。
        </div>
      )}
      {libs.length > 0 && filtered.length === 0 && (
        <div className="card mt-4 text-center text-slate-500">
          未找到匹配「{query}」的词库。
        </div>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        {filtered.map((l) => (
          <div key={l.id} className="card hover:border-brand-300 hover:shadow relative flex items-center justify-between gap-3">
            <Link href={`/word-library/${l.id}`} className="min-w-0 flex-1">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1">
                  <span className="rounded bg-brand-50 px-2 py-0.5 text-xs text-brand-700">
                    {LEVEL_LABEL[l.level] ?? l.level}
                  </span>
                  {l.isSystem && (
                    <span className="rounded bg-slate-200 px-2 py-0.5 text-xs text-slate-600">系统级</span>
                  )}
                </span>
                <span className="text-xs text-slate-400">{l._count.words} 词</span>
              </div>
              <h3 className="mt-2 font-semibold text-slate-800">{l.title}</h3>
              {l.desc && <p className="mt-1 text-xs text-slate-400">{l.desc}</p>}
            </Link>
            {!l.isSystem && (
              <button
                onClick={(e) => { e.preventDefault(); e.stopPropagation(); remove(l.id); }}
                title="删除词库"
                className="btn-ghost shrink-0 px-2 py-1 text-slate-400 hover:text-red-600"
              >🗑</button>
            )}
          </div>
        ))}
        <Link key="roots" href={`/word-library/${ROOT_LIBRARY_ID}`} className="card hover:border-brand-300 hover:shadow">
          <div className="flex items-center justify-between">
            <span className="rounded bg-brand-50 px-2 py-0.5 text-xs text-brand-700">词根</span>
            <span className="text-xs text-slate-400">词根词缀</span>
          </div>
          <h3 className="mt-2 font-semibold text-slate-800">词根词缀库</h3>
          <p className="mt-1 text-xs text-slate-400">英文词根 / 词缀速查</p>
        </Link>
      </div>
    </div>
  );
}
