"use client";

import { useState } from "react";
import {
  posStorageToPlain,
  posPlainToStorage,
  examplesStorageToPlain,
  examplesPlainToStorage,
} from "@/lib/format";

export interface EditableWord {
  id: string;
  headword: string;
  phoneticUk?: string | null;
  phoneticUs?: string | null;
  pos?: string | null;
  definitionCn?: string | null;
  definitionEn?: string | null;
  difficulty?: number | null;
  examples?: string | null;       // 生效例句（个人覆盖优先于系统例句），用于展示
  systemExamples?: string | null; // 共享的系统例句，"恢复默认"时回退展示
  myExamples?: string | null;     // 个人覆盖例句的存储格式（保存成功后回传给调用方）
  hasCustomExample?: boolean;     // 当前用户是否已自定义例句
}

// 词库内单词的编辑弹窗（词库详情页与跨词库搜索结果共用）。
// pos / examples 以无格式普通文本编辑：词性每行一条（"n. 释义"），
// 例句每行一条（"英文 | 中文"）；直接粘贴 JSON 数组同样兼容。
// 权限分两档：
// - canEdit=true（管理员 / 个人词库所有者）：修改作用于全局共享的 Word 行；
// - canEdit=false（普通用户）：仅例句可编辑，保存为个人覆盖（UserWordExample），
//   仅对本人生效，其他用户看到的仍是系统例句。
export function WordEditDialog({
  word,
  libId,
  canEdit,
  canPurge,
  onSaved,
  onPurged,
  onClose,
}: {
  word: EditableWord;
  libId: string;
  canEdit: boolean;
  canPurge: boolean;
  onSaved?: (w: Partial<EditableWord>) => void;
  onPurged?: () => void;
  onClose: () => void;
}) {
  const [form, setForm] = useState({
    headword: word.headword ?? "",
    phoneticUk: word.phoneticUk ?? "",
    phoneticUs: word.phoneticUs ?? "",
    definitionCn: word.definitionCn ?? "",
    definitionEn: word.definitionEn ?? "",
    difficulty: String(word.difficulty ?? 3),
    pos: posStorageToPlain(word.pos),
    examples: examplesStorageToPlain(word.examples),
  });
  const [hasCustom, setHasCustom] = useState(Boolean(word.hasCustomExample));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      if (canEdit) {
        const res = await fetch(`/api/word-library/${libId}/words/${word.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            headword: form.headword,
            phoneticUk: form.phoneticUk,
            phoneticUs: form.phoneticUs,
            definitionCn: form.definitionCn,
            definitionEn: form.definitionEn,
            difficulty: Number(form.difficulty),
            pos: posPlainToStorage(form.pos),
            examples: examplesPlainToStorage(form.examples),
          }),
        });
        const d = await res.json();
        if (res.ok) {
          onSaved?.(d.word);
          onClose();
        } else {
          setError(d.error ?? "保存失败");
        }
      } else {
        // 普通用户：仅保存个人例句覆盖
        const res = await fetch(`/api/words/${word.id}/example`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ examples: form.examples }),
        });
        const d = await res.json();
        if (res.ok) {
          setHasCustom(Boolean(d.hasCustomExample));
          onSaved?.({ myExamples: d.examples, hasCustomExample: Boolean(d.hasCustomExample) });
          onClose();
        } else {
          setError(d.error ?? "保存失败");
        }
      }
    } finally {
      setSaving(false);
    }
  }

  // 清除个人例句覆盖，恢复展示共享的系统例句
  async function resetExamples() {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/words/${word.id}/example`, { method: "DELETE" });
      if (res.ok) {
        setHasCustom(false);
        setForm({ ...form, examples: examplesStorageToPlain(word.systemExamples) });
        onSaved?.({ myExamples: null, hasCustomExample: false });
        onClose();
      } else {
        const d = await res.json().catch(() => null);
        setError(d?.error ?? "恢复默认失败");
      }
    } finally {
      setSaving(false);
    }
  }

  // 彻底删除词条：物理删除 Word 行，所有词库收录与学习记录级联消失。
  // 先拉取使用统计展示影响面，确认后执行。
  async function purge() {
    setError(null);
    try {
      const res = await fetch(`/api/words/${word.id}/purge`);
      if (!res.ok) {
        const d = await res.json().catch(() => null);
        setError(d?.error ?? "获取词条信息失败");
        return;
      }
      const { word: headword, usage } = await res.json();
      const lines = [
        `被 ${usage.libraries} 个词库收录`,
        `被 ${usage.wordbooks} 本词书收录`,
        `${usage.userWordbook} 名用户的生词本中存在`,
        `共 ${usage.reviewLogs} 条复习记录`,
      ];
      const ok = confirm(
        `⚠️ 彻底删除「${headword}」将把该词条从词典中物理删除且不可恢复：\n\n` +
          lines.map((s) => `· ${s}`).join("\n") +
          `\n\n所有关联数据将一并删除。确定继续？`
      );
      if (!ok) return;
      const del = await fetch(`/api/words/${word.id}/purge`, { method: "DELETE" });
      if (del.ok) {
        onPurged?.();
        onClose();
      } else {
        const d = await del.json().catch(() => null);
        setError(d?.error ?? "删除失败");
      }
    } finally {
      // 无持久 loading 状态需要复位
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="card max-h-[90vh] w-full max-w-lg overflow-y-auto">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-lg font-semibold text-slate-800">
            {canEdit ? "编辑单词" : "自定义例句"}
          </h2>
          <button onClick={onClose} className="btn-ghost px-2 py-1 text-slate-400">✕</button>
        </div>
        <div className="space-y-3">
          <div className="grid grid-cols-3 gap-2">
            <div className="col-span-1">
              <label className="mb-1 block text-xs text-slate-500">单词</label>
              <input
                value={form.headword}
                onChange={(e) => setForm({ ...form, headword: e.target.value })}
                disabled={!canEdit}
                className="input w-full"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-slate-500">英式音标</label>
              <input
                value={form.phoneticUk}
                onChange={(e) => setForm({ ...form, phoneticUk: e.target.value })}
                disabled={!canEdit}
                className="input w-full"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-slate-500">美式音标</label>
              <input
                value={form.phoneticUs}
                onChange={(e) => setForm({ ...form, phoneticUs: e.target.value })}
                disabled={!canEdit}
                className="input w-full"
              />
            </div>
          </div>
          <div>
            <label className="mb-1 block text-xs text-slate-500">中文释义</label>
            <input
              value={form.definitionCn}
              onChange={(e) => setForm({ ...form, definitionCn: e.target.value })}
              disabled={!canEdit}
              className="input w-full"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-slate-500">英文释义（可选）</label>
            <input
              value={form.definitionEn}
              onChange={(e) => setForm({ ...form, definitionEn: e.target.value })}
              disabled={!canEdit}
              className="input w-full"
            />
          </div>
          <div className="grid grid-cols-[1fr_6rem] gap-2">
            <div>
              <label className="mb-1 block text-xs text-slate-500">
                词性释义（每行一条，如 <code>n. 苹果</code>；词性前缀可省略）
              </label>
              <textarea
                value={form.pos}
                onChange={(e) => setForm({ ...form, pos: e.target.value })}
                rows={3}
                disabled={!canEdit}
                className="input w-full text-sm"
                placeholder={"n. 苹果\nv. 种植"}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-slate-500">难度 (1~5)</label>
              <input
                type="number"
                min={1}
                max={5}
                value={form.difficulty}
                onChange={(e) => setForm({ ...form, difficulty: e.target.value })}
                disabled={!canEdit}
                className="input w-full"
              />
            </div>
          </div>
          <div>
            <div className="flex items-center justify-between">
              <label className="mb-1 block text-xs text-slate-500">
                例句（每行一条，<code>英文 | 中文翻译</code>；中文可省略）
              </label>
              {hasCustom && (
                <span className="mb-1 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-700">
                  已自定义（仅本人可见）
                </span>
              )}
            </div>
            <textarea
              value={form.examples}
              onChange={(e) => setForm({ ...form, examples: e.target.value })}
              rows={4}
              className="input w-full text-sm"
              placeholder={"An apple a day keeps the doctor away. | 一天一苹果，医生远离我。\nThis is a plain sentence without translation."}
            />
          </div>
          {canEdit ? (
            <p className="text-xs text-amber-600">
              注意：单词数据为全局词典内容，修改会影响所有引用该词的词库与词书。
            </p>
          ) : (
            <p className="text-xs text-slate-500">
              仅例句可修改，且只对本人生效；其他用户仍看到系统例句。清空例句保存即恢复系统默认。
            </p>
          )}
          {error && <p className="text-sm text-red-600">{error}</p>}
          {canPurge && (
            <div className="rounded border border-red-200 bg-red-50 p-3">
              <p className="text-xs text-red-600">危险操作：从词典中彻底删除该词条，所有词库收录与用户学习记录将级联删除且不可恢复。</p>
              <button onClick={purge} className="btn-ghost mt-2 text-red-600 hover:bg-red-100">
                🗑 彻底删除词条
              </button>
            </div>
          )}
          <div className="flex justify-end gap-2 pt-1">
            {hasCustom && !canEdit && (
              <button onClick={resetExamples} disabled={saving} className="btn-ghost mr-auto">
                恢复系统默认
              </button>
            )}
            <button onClick={onClose} className="btn-ghost">取消</button>
            <button onClick={save} disabled={saving} className="btn-primary">
              {saving ? "保存中…" : "保存"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
