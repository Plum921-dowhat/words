import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isAdminEmail } from "@/lib/admin";

// 词库内单词的管理端点。编辑权限：系统级词库仅 ADMIN_EMAILS 成员，
// 个人词库仅所有者。`Word` 行是全局共享的词典数据（被词书、生词本、
// 其他词库共同引用），本端点的修改会作用于所有引用处；删除仅解除
// 单词与词库的关联，不删除 `Word` 行本身。

type EditableFields = {
  headword?: string;
  phoneticUk?: string | null;
  phoneticUs?: string | null;
  definitionCn?: string | null;
  definitionEn?: string | null;
  difficulty?: number;
  pos?: string | unknown[] | null;
  examples?: string | unknown[] | null;
};

// pos / examples 在数据库中以 JSON 字符串存储；前端可传数组（服务端序列化）
// 或 JSON 字符串（校验合法性后透传），空值归一为 null。
function normalizeJsonField(value: string | unknown[] | null | undefined): string | null | Error {
  if (value === undefined || value === null) return null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
      try {
        JSON.parse(trimmed);
      } catch {
        return new Error("字段内容不是合法的 JSON");
      }
    }
    return trimmed;
  }
  return JSON.stringify(value);
}

async function resolveContext(req: { id: string }, userId: string, email?: string | null) {
  const lib = await prisma.wordLibrary.findUnique({
    where: { id: req.id },
    select: { userId: true },
  });
  if (!lib || (lib.userId !== null && lib.userId !== userId)) {
    return { error: "not found", status: 404 as const };
  }
  const canEdit = lib.userId === null ? isAdminEmail(email) : lib.userId === userId;
  if (!canEdit) {
    return { error: "没有编辑该词库的权限", status: 403 as const };
  }
  return { lib };
}

// PATCH: edit a word belonging to this library. The change applies to the
// shared `Word` row, i.e. every library, wordbook and study record referencing
// the word reflects the new content.
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; wordId: string }> }
) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id, wordId } = await params;

  const ctx = await resolveContext({ id }, session.user.id, session.user.email ?? null);
  if ("error" in ctx) return NextResponse.json({ error: ctx.error }, { status: ctx.status });

  // 仅允许编辑已加入该词库的单词
  const joined = await prisma.wordLibraryWord.findUnique({
    where: { libraryId_wordId: { libraryId: id, wordId } },
    select: { wordId: true },
  });
  if (!joined) {
    return NextResponse.json({ error: "该单词不属于此词库" }, { status: 404 });
  }

  const b = (await req.json()) as EditableFields;
  const data: Record<string, unknown> = {};

  if (b.headword !== undefined) {
    const headword = b.headword.trim().toLowerCase();
    if (!headword) {
      return NextResponse.json({ error: "单词拼写不能为空" }, { status: 400 });
    }
    const current = await prisma.word.findUnique({
      where: { id: wordId },
      select: { headword: true },
    });
    if (current && headword !== current.headword) {
      const dup = await prisma.word.findUnique({ where: { headword }, select: { id: true } });
      if (dup) {
        return NextResponse.json({ error: "词典中已存在该单词，不能重复创建" }, { status: 409 });
      }
      data.headword = headword;
    }
  }

  for (const key of ["phoneticUk", "phoneticUs", "definitionCn", "definitionEn"] as const) {
    const v = b[key];
    if (v !== undefined) data[key] = typeof v === "string" && !v.trim() ? null : v;
  }

  if (b.difficulty !== undefined) {
    const d = Number(b.difficulty);
    if (!Number.isInteger(d) || d < 1 || d > 5) {
      return NextResponse.json({ error: "难度须为 1~5 的整数" }, { status: 400 });
    }
    data.difficulty = d;
  }

  for (const key of ["pos", "examples"] as const) {
    if (b[key] === undefined) continue;
    const normalized = normalizeJsonField(b[key]);
    if (normalized instanceof Error) {
      return NextResponse.json({ error: `${key === "pos" ? "词性释义" : "例句"}${normalized.message}` }, { status: 400 });
    }
    data[key] = normalized;
  }

  if (Object.keys(data).length === 0) {
    return NextResponse.json({ error: "没有需要更新的字段" }, { status: 400 });
  }

  const word = await prisma.word.update({
    where: { id: wordId },
    data: data as any,
    select: {
      id: true,
      headword: true,
      phoneticUk: true,
      phoneticUs: true,
      pos: true,
      definitionCn: true,
      definitionEn: true,
      difficulty: true,
      examples: true,
    },
  });
  return NextResponse.json({ ok: true, word });
}

// DELETE: remove the word from this library only. The `Word` row and any
// wordbook / study records stay intact; the word remains available to other
// libraries that reference it.
export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string; wordId: string }> }
) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id, wordId } = await params;

  const ctx = await resolveContext({ id }, session.user.id, session.user.email ?? null);
  if ("error" in ctx) return NextResponse.json({ error: ctx.error }, { status: ctx.status });

  const joined = await prisma.wordLibraryWord.findUnique({
    where: { libraryId_wordId: { libraryId: id, wordId } },
    select: { wordId: true },
  });
  if (!joined) {
    return NextResponse.json({ error: "该单词不属于此词库" }, { status: 404 });
  }

  await prisma.wordLibraryWord.delete({
    where: { libraryId_wordId: { libraryId: id, wordId } },
  });
  return NextResponse.json({ ok: true });
}
