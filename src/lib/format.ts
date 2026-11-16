// Helpers for rendering the Word.pos / Word.examples JSON-string columns.
// Both columns are stored as JSON strings in the DB (e.g. pos is
// [{"pos":"n.","def":"..."}] and examples is [{en, zh}]), but a user may also
// store a plain string such as "v." — these helpers tolerate both shapes.

export interface PosItem {
  pos?: string;
  def?: string;
}

export interface ExampleItem {
  en?: string;
  zh?: string;
}

export function parsePosJson(raw?: string | null): PosItem[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    if (Array.isArray(v)) {
      return v
        .filter((x) => x && (x.pos || x.def))
        .map((x) => ({ pos: x.pos, def: x.def }));
    }
    if (v && typeof v === "object" && (v.pos || v.def)) {
      return [{ pos: v.pos, def: v.def }];
    }
    if (typeof v === "string") return [{ pos: v }];
  } catch {
    // Not JSON — treat the whole string as a single part-of-speech label.
    return [{ pos: raw }];
  }
  return [];
}

export function parseExamplesJson(raw?: string | null): ExampleItem[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    if (Array.isArray(v)) {
      return v
        .filter((x) => x && (x.en || x.zh))
        .map((x) => ({ en: x.en, zh: x.zh }));
    }
    if (v && typeof v === "object" && (v.en || v.zh)) {
      return [{ en: v.en, zh: v.zh }];
    }
    if (typeof v === "string") return [{ en: v }];
  } catch {
    return [{ en: raw }];
  }
  return [];
}

// ---- 编辑弹窗的普通文本 <-> 存储格式转换 ----
// 例句普通格式：每行一条，"英文 | 中文"（中文可省略）
// 词性普通格式：每行一条，"n. 释义" 或纯 "释义"
// 两种字段均兼容直接粘贴 JSON 数组的写法；存储统一为 JSON 字符串。

const POS_PREFIX_RE = /^([a-z]{1,10}\.)\s+(.+)$/i;

export function posStorageToPlain(raw?: string | null): string {
  return parsePosJson(raw)
    .map((p) => [p.pos, p.def].filter(Boolean).join(" ").trim())
    .filter(Boolean)
    .join("\n");
}

export function posPlainToStorage(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("[")) {
    try {
      JSON.parse(trimmed);
      return trimmed; // 合法 JSON 数组按原样存储
    } catch {
      // 非法 JSON 落入普通格式解析
    }
  }
  const items = trimmed
    .split(/\r?\n/)
    .map((line) => {
      const m = line.trim().match(POS_PREFIX_RE);
      return m ? { pos: m[1], def: m[2].trim() } : { def: line.trim() };
    })
    .filter((x) => x.def);
  return items.length ? JSON.stringify(items) : null;
}

export function examplesStorageToPlain(raw?: string | null): string {
  return parseExamplesJson(raw)
    .map((e) => (e.zh ? `${e.en} | ${e.zh}` : e.en ?? ""))
    .filter(Boolean)
    .join("\n");
}

export function examplesPlainToStorage(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("[")) {
    try {
      JSON.parse(trimmed);
      return trimmed; // 合法 JSON 数组按原样存储
    } catch {
      // 非法 JSON 落入普通格式解析
    }
  }
  const items = trimmed
    .split(/\r?\n/)
    .map((line) => {
      const idx = line.indexOf("|");
      return idx >= 0
        ? { en: line.slice(0, idx).trim(), zh: line.slice(idx + 1).trim() }
        : { en: line.trim() };
    })
    .filter((x) => x.en);
  return items.length ? JSON.stringify(items) : null;
}
