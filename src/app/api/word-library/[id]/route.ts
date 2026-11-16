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

// GET: library detail with its words.
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const userId = session.user.id;

  const { id } = await params;
  const lib = await prisma.wordLibrary.findUnique({
    where: { id },
    include: {
      words: {
        orderBy: { order: "asc" },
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
      },
    },
  });

  // 可见规则：系统级词库（userId 为空）对所有用户开放；自建词库仅所有者可见
  if (!lib || (lib.userId !== null && lib.userId !== userId)) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }

  // 当前用户的例句个人覆盖，展示时优先于共享的系统例句
  const wordIds = lib.words.map((w) => w.wordId);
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
    words: lib.words.map((w) => ({
      ...w.word,
      myExamples: overrideMap.get(w.wordId) ?? null,
      hasCustomExample: overrideMap.has(w.wordId),
    })),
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
