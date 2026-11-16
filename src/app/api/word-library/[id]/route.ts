import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isAdminEmail } from "@/lib/admin";

// 编辑权限：系统级词库仅 ADMIN_EMAILS 成员可编辑，个人词库仅所有者可编辑
function resolveEditPermission(
  libUserId: string | null,
  userId: string,
  email?: string | null
): boolean {
  return libUserId === null ? isAdminEmail(email) : libUserId === userId;
}

// GET: library detail with its words, server-side paginated.
// Query params:
//   page     — 1-based page number (default 1)
//   pageSize — words per page (default 100, capped at 200)
//   q        — optional in-library filter on headword / definitionCn
//             (case-insensitive substring match, evaluated in the database)
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const userId = session.user.id;

  const { id } = await params;
  const lib = await prisma.wordLibrary.findUnique({ where: { id } });

  // 可见规则：系统级词库（userId 为空）对所有用户开放；自建词库仅所有者可见
  if (!lib || (lib.userId !== null && lib.userId !== userId)) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }

  // 分页与库内搜索参数解析：非法输入回退默认值，页大小设上限防止全量拉取
  const sp = req.nextUrl.searchParams;
  // page 必须为正安全整数：非法输入（非数字 / 小于 1 / 超出安全整数范围）回退 1，
  // 合法超大值钳制到上限，避免不安全大数进入 Prisma skip；超出 totalPages 时
  // 由 skip 越界自然返回空列表（列表与总数保持一致）。
  const MAX_PAGE = 1_000_000;
  const rawPage = Number.parseInt(sp.get("page") ?? "1", 10);
  const page =
    Number.isSafeInteger(rawPage) && rawPage >= 1 ? Math.min(rawPage, MAX_PAGE) : 1;
  const pageSize = Math.min(200, Math.max(1, Number.parseInt(sp.get("pageSize") ?? "100", 10) || 100));
  const q = (sp.get("q") ?? "").trim();
  const wordWhere = q
    ? {
        OR: [
          { headword: { contains: q, mode: "insensitive" as const } },
          { definitionCn: { contains: q, mode: "insensitive" as const } },
        ],
      }
    : undefined;
  const rowsWhere = { libraryId: id, ...(wordWhere ? { word: wordWhere } : {}) };

  const total = await prisma.wordLibraryWord.count({ where: rowsWhere });
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  const rows = await prisma.wordLibraryWord.findMany({
    where: rowsWhere,
    // order 在库内唯一（导入时按索引写入），附加 wordId 保证排序绝对稳定
    orderBy: [{ order: "asc" }, { wordId: "asc" }],
    skip: (page - 1) * pageSize,
    take: pageSize,
    include: {
      word: {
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
      },
    },
  });

  // 当前页的例句个人覆盖，展示时优先于共享的系统例句
  const wordIds = rows.map((w) => w.wordId);
  const myOverrides = wordIds.length
    ? await prisma.userWordExample.findMany({
        where: { userId, wordId: { in: wordIds } },
        select: { wordId: true, examples: true },
      })
    : [];
  const overrideMap = new Map(myOverrides.map((o) => [o.wordId, o.examples]));

  return NextResponse.json({
    library: {
      id: lib.id,
      title: lib.title,
      desc: lib.desc,
      level: lib.level,
      createdAt: lib.createdAt,
      isSystem: lib.userId === null,
      canEdit: resolveEditPermission(lib.userId, userId, session.user.email ?? null),
    },
    words: rows.map((w) => ({
      ...w.word,
      myExamples: overrideMap.get(w.wordId) ?? null,
      hasCustomExample: overrideMap.has(w.wordId),
    })),
    total,
    page,
    pageSize,
    totalPages,
    // 彻底删除词条为管理员专属能力，前端据此显隐"彻底删除"入口
    canPurge: isAdminEmail(session.user.email ?? null),
  });
}

// POST: add every word in this library to the current user's wordbook (skip existing).
export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const userId = session.user.id;

  const { id } = await params;
  const lib = await prisma.wordLibrary.findUnique({
    where: { id },
    include: { words: { select: { wordId: true } } },
  });
  if (!lib || (lib.userId !== null && lib.userId !== userId)) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }

  const existing = await prisma.userWordbook.findMany({
    where: { userId },
    select: { wordId: true },
  });
  const existingIds = new Set(existing.map((e) => e.wordId));
  const toAdd = lib.words.map((w) => w.wordId).filter((id) => !existingIds.has(id));

  if (toAdd.length) {
    await prisma.userWordbook.createMany({
      data: toAdd.map((wordId) => ({ userId, wordId })),
    });
  }

  return NextResponse.json({ ok: true, added: toAdd.length });
}

// DELETE: remove the library. Only the owner may delete a personal library;
// system-level libraries (userId is null) are backend resources and cannot be
// deleted through this endpoint. The `WordLibraryWord` join rows are removed
// by the cascade rule, but the underlying `Word` rows and any wordbook study
// records are kept intact.
export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const { id } = await params;
  const lib = await prisma.wordLibrary.findUnique({ where: { id } });
  if (!lib) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
  if (lib.userId === null) {
    return NextResponse.json({ error: "系统级词库不可删除" }, { status: 403 });
  }
  if (lib.userId !== session.user.id) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
  await prisma.wordLibrary.delete({ where: { id } });
  return NextResponse.json({ ok: true });
}
