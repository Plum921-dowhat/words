import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isAdminEmail } from "@/lib/admin";

// 跨词库全局搜索单词：在词典（Word 表）中按词形或中文释义模糊匹配，
// 并统计每个词被当前用户可见词库（系统级 + 自有）收录的情况。
// 每个词库附 canEdit / canPurge 权限标记供前端直接展示编辑入口。
// 例句展示支持个人覆盖：myExamples 为当前用户的自定义例句（覆盖行），
// 为空时前端回退展示共享的 examples 字段；hasCustomExample 标记是否已自定义。
// 返回结果按"精确匹配优先"排序，最多 30 条。

const MAX_RESULTS = 30;

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const userId = session.user.id;
  const isAdmin = isAdminEmail(session.user.email ?? null);

  const q = (req.nextUrl.searchParams.get("q") ?? "").trim().toLowerCase();
  if (!q) return NextResponse.json({ results: [] });

  const words = await prisma.word.findMany({
    where: {
      OR: [
        { headword: { contains: q } },
        { definitionCn: { contains: q } },
      ],
    },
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
    take: MAX_RESULTS,
    orderBy: { headword: "asc" },
  });

  // 精确匹配的词形排在最前
  words.sort((a, b) => {
    const ae = a.headword === q ? 0 : 1;
    const be = b.headword === q ? 0 : 1;
    return ae - be;
  });

  const ids = words.map((w) => w.id);
  const memberships = ids.length
    ? await prisma.wordLibraryWord.findMany({
        where: {
          wordId: { in: ids },
          library: { OR: [{ userId: null }, { userId }] },
        },
        select: {
          wordId: true,
          library: { select: { id: true, title: true, userId: true } },
        },
      })
    : [];

  // 当前用户的例句个人覆盖，展示时优先于共享的系统例句
  const myOverrides = ids.length
    ? await prisma.userWordExample.findMany({
        where: { userId, wordId: { in: ids } },
        select: { wordId: true, examples: true },
      })
    : [];
  const overrideMap = new Map(myOverrides.map((o) => [o.wordId, o.examples]));

  interface LibRef {
    id: string;
    title: string;
    isSystem: boolean;
    canEdit: boolean;
    canPurge: boolean;
  }
  const libMap = new Map<string, LibRef[]>();
  for (const m of memberships) {
    const isSystem = m.library.userId === null;
    const canEdit = isSystem ? isAdmin : m.library.userId === userId;
    const list = libMap.get(m.wordId) ?? [];
    list.push({
      id: m.library.id,
      title: m.library.title,
      isSystem,
      canEdit,
      canPurge: isSystem && isAdmin,
    });
    libMap.set(m.wordId, list);
  }

  return NextResponse.json({
    results: words.map((w) => {
      const myExamples = overrideMap.get(w.id) ?? null;
      return {
        ...w,
        myExamples,
        hasCustomExample: myExamples !== null,
        libraries: libMap.get(w.id) ?? [],
      };
    }),
  });
}
