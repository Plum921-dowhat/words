"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { speak } from "@/lib/tts";
import { WordFields } from "@/components/WordFields";
import { WordEditDialog } from "@/components/WordEditDialog";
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
  examples?: string | null;       // 共享的系统例句
  myExamples?: string | null;     // 当前用户的个人覆盖例句（仅本人生效）
  hasCustomExample?: boolean;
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
  const [removingId, setRemovingId] = useState<string | null>(null);
  // 服务端分页状态：total 为当前过滤条件下的总数，words 仅保留已加载页的数据
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loadingWords, setLoadingWords] = useState(false);
  // 词条请求失败状态：与"空结果"严格区分，避免把失败渲染成"暂无单词"
  const [loadError, setLoadError] = useState<string | null>(null);

  const isRoot = id === ROOT_LIBRARY_ID;
  const canEditWords = !!lib?.canEdit && !isRoot;
  const debouncedRoot = useDebounced(rootQuery, 150);
  const debouncedWord = useDebounced(wordQuery, 150);

  const MAX_ROOT_RESULTS = 100;
  const WORD_PAGE = 100;

  const abortRef = useRef<AbortController | null>(null);
  // 请求序号守卫：即使请求未被成功中止，过期响应也不会覆盖最新状态
  const reqSeqRef = useRef(0);

  // 从服务端按页拉取词条；append=true 时追加（加载更多），否则整体替换（换页/换搜索词）。
  // 每次请求前中止上一个未完成请求；响应必须通过序号校验才会修改状态。
  // 错误处理区分三类：请求中止（静默）、HTTP 非 2xx（通用提示，不暴露服务器细节）、
  // 网络异常 / JSON 解析失败（同样走通用提示）；替换模式失败清空列表，追加模式失败保留已加载数据。
  async function fetchWords(p: number, q: string, append = false) {
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    const seq = ++reqSeqRef.current;
    setLoadingWords(true);
    setLoadError(null);
    try {
      const res = await fetch(
        `/api/word-library/${id}?page=${p}&pageSize=${WORD_PAGE}&q=${encodeURIComponent(q)}`,
        { signal: ac.signal }
      );
      const d = await res.json();
      if (seq !== reqSeqRef.current) return; // 已有更新的请求，丢弃本响应
      if (!res.ok) {
        setLoadError("加载失败，请重试。");
        if (!append) {
          setWords([]);
          setTotal(0);
          setPage(1);
        }
        return;
      }
      if (!append) setLib(d.library);
      setWords((prev) => (append ? [...prev, ...d.words] : d.words));
      setTotal(d.total ?? 0);
      setPage(d.page ?? 1);
    } catch {
      if (ac.signal.aborted) return; // 请求被下一个请求或组件卸载中止，静默处理
      if (seq === reqSeqRef.current) {
        // 网络错误或响应体不是合法 JSON，均归为网络异常提示
        setLoadError("网络异常，请检查连接后重试。");
        setWords([]);
        setTotal(0);
        setPage(1);
      }
    } finally {
      if (seq === reqSeqRef.current) {
        setLoadingWords(false);
        setLoading(false);
      }
    }
  }

  // 删除词条（移除 / 彻底删除）后按已加载页范围重新拉取：
  // OFFSET 分页在结果集位移后会漏词，因此刷新第 1..pagesLoaded 页再整体替换。
  async function refetchLoadedPages(pagesLoaded: number, q: string) {
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    const seq = ++reqSeqRef.current;
    setLoadingWords(true);
    setLoadError(null);
    try {
      const pages = await Promise.all(
        Array.from({ length: pagesLoaded }, (_, i) =>
          fetch(
            `/api/word-library/${id}?page=${i + 1}&pageSize=${WORD_PAGE}&q=${encodeURIComponent(q)}`,
            { signal: ac.signal }
          ).then(async (res) => {
            const d = await res.json();
            return res.ok ? d : null;
          })
        )
      );
      if (seq !== reqSeqRef.current) return;
      if (pages.some((d) => d === null || !Array.isArray(d.words))) {
        // 任一页失败则不半更新：保留现有数据并提示重试（重试走删除入口外的重新拉取）
        setLoadError("刷新失败，请重试。");
        return;
      }
      setLib(pages[0].library);
      setWords(pages.flatMap((d) => d.words));
      setTotal(pages[0].total ?? 0);
      setPage(pagesLoaded);
    } catch {
      if (ac.signal.aborted) return;
      if (seq === reqSeqRef.current) setLoadError("网络异常，请检查连接后重试。");
    } finally {
      if (seq === reqSeqRef.current) setLoadingWords(false);
    }
  }

  // 词根库数据加载：与 fetchWords 共用 abortRef / reqSeqRef 生命周期，
  // 路由切换、登录态变化或组件卸载时旧请求失效，过期响应不修改任何状态。
  async function loadRoots() {
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    const seq = ++reqSeqRef.current;
    try {
      const dict = await loadWordRoots(ac.signal);
      if (seq !== reqSeqRef.current) return;
      setLib({ id: ROOT_LIBRARY_ID, title: "词根词缀库", desc: "英文词根 / 词缀速查", level: "COMMON" });
      setRootItems(toRootItems(dict));
    } catch {
      if (!ac.signal.aborted && seq === reqSeqRef.current) {
        setMsg({ ok: false, text: "词根数据加载失败，请刷新重试。" });
      }
    } finally {
      if (seq === reqSeqRef.current) setLoading(false);
    }
  }

  // 词条列表由服务端分页返回：登录后或搜索词变化时重新拉取第一页。
  // 清理函数中止未完成请求并递增序号，保证路由切换 / 登录态变化 / 组件卸载后旧响应全部失效。
  useEffect(() => {
    if (status === "loading") return;
    if (status !== "authenticated") {
      abortRef.current?.abort();
      reqSeqRef.current += 1;
      setLoading(false);
      return;
    }
    if (isRoot) loadRoots();
    else fetchWords(1, debouncedWord.trim());
    return () => {
      abortRef.current?.abort();
      reqSeqRef.current += 1;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, status, debouncedWord]);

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

  // 从词库移除单词：仅解除关联，Word 行保留在词典中，生词本学习记录不受影响。
  // 移除会使后续 OFFSET 分页的基点前移，因此成功后按已加载页范围重新拉取，避免漏词。
  async function removeWord(w: Word) {
    if (!confirm(`确定将「${w.headword}」从词库移除？单词本身保留在词典中，不影响生词本学习记录。`)) return;
    setRemovingId(w.id);
    setMsg(null);
    try {
      const res = await fetch(`/api/word-library/${id}/words/${w.id}`, { method: "DELETE" });
      if (res.ok) {
        const pagesLoaded = Math.ceil(words.length / WORD_PAGE);
        await refetchLoadedPages(pagesLoaded, debouncedWord.trim());
        setMsg({ ok: true, text: `已移除「${w.headword}」` });
      } else {
        const d = await res.json().catch(() => null);
        setMsg({ ok: false, text: d?.error ?? "移除失败" });
      }
    } finally {
      setRemovingId(null);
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
            {lib ? LEVEL_LABEL[lib.level] ?? lib.level : ""} · {isRoot ? `${rootItems.length} 词根词缀` : `${total} 词`}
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
          {loadError && (
            <div className="card mb-3 text-center text-sm text-red-600">
              {loadError}
              <button
                onClick={() => fetchWords(1, debouncedWord.trim())}
                disabled={loadingWords}
                className="btn-ghost ml-2"
              >
                重试
              </button>
            </div>
          )}
          {words.length === 0 && !loadingWords && !loadError ? (
            <div className="card text-center text-slate-500">
              {debouncedWord.trim() ? "未找到匹配单词。" : "该词库暂无单词。"}
            </div>
          ) : (
            <>
              <p className="mb-2 text-xs text-slate-400">
                已显示 {words.length} / {total} 个单词
                {loadingWords && <span className="ml-2">加载中…</span>}
              </p>
              <div className="grid gap-3 sm:grid-cols-2">
                {words.map((w) => (
                          <div key={w.id} className="card card-flow">
                            <div className="flex items-start justify-between">
                              <div className="min-w-0">
                                <div className="flex items-center gap-2">
                                  <span className="text-lg font-semibold">{highlight(w.headword, debouncedWord)}</span>
                                  {w.phoneticUs && <span className="text-sm text-slate-400">/{w.phoneticUs}/</span>}
                                </div>
                                {w.definitionCn && <p className="mt-1 text-sm text-slate-600">{highlight(w.definitionCn, debouncedWord)}</p>}
                                <WordFields pos={w.pos} examples={w.myExamples ?? w.examples} />
                                {w.hasCustomExample && (
                                  <p className="mt-1 text-[11px] text-amber-600">已显示你的自定义例句</p>
                                )}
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
                                <button
                                  onClick={() => setEditing(w)}
                                  className="btn-ghost px-2 py-1 text-slate-500"
                                  title={canEditWords ? "编辑单词" : "自定义例句"}
                                >
                                  ✏️ {canEditWords ? "编辑" : "例句"}
                                </button>
                                {canEditWords && (
                                  <button
                                    onClick={() => removeWord(w)}
                                    disabled={removingId === w.id}
                                    className="btn-ghost px-2 py-1 text-red-500"
                                    title="从词库移除"
                                  >
                                    {removingId === w.id ? "移除中…" : "🗑 移除"}
                                  </button>
                                )}
                              </div>
                            </div>
                          </div>
                        ))}
              </div>
              {words.length < total && (
                <div className="mt-4 text-center">
                  <button
                    onClick={() => fetchWords(page + 1, debouncedWord.trim(), true)}
                    disabled={loadingWords}
                    className="btn-ghost"
                  >
                    {loadingWords ? "加载中…" : `加载更多（还剩 ${total - words.length} 个）`}
                  </button>
                </div>
              )}
            </>
          )}
        </>
      )}

      {editing && (
        <WordEditDialog
          word={{
            ...editing,
            examples: editing.myExamples ?? editing.examples,
            systemExamples: editing.examples,
            hasCustomExample: editing.hasCustomExample,
          }}
          libId={id}
          canEdit={canEditWords}
          canPurge={!!lib?.canPurge}
          onSaved={(updated) => {
            setWords((prev) =>
              prev.map((x) => (x.id === editing.id ? { ...x, ...updated } : x))
            );
            setMsg({
              ok: true,
              text: updated.headword
                ? `已更新「${updated.headword}」`
                : `已保存「${editing.headword}」的个人例句`,
            });
          }}
          onPurged={async () => {
            // 彻底删除同样使结果集位移，需按已加载页范围重新拉取
            const pagesLoaded = Math.ceil(words.length / WORD_PAGE);
            setMsg({ ok: true, text: `已彻底删除词条「${editing.headword}」` });
            setEditing(null);
            await refetchLoadedPages(pagesLoaded, debouncedWord.trim());
          }}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}
