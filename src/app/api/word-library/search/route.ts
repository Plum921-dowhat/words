import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

// 跨词库全局搜索单词：在词典（Word 表）中按词形或中文释义模糊匹配，
// 并统计每个词被当前用户可见词库（系统级 + 自有）收录的情况。
// 返回结果按"精确匹配优先"排序，最多 30 条。

const MAX_RESULTS = 30;

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const userId = session.user.id;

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

  const libMap = new Map<string, { id: string; title: string; isSystem: boolean }[]>();
  for (const m of memberships) {
    const list = libMap.get(m.wordId) ?? [];
    list.push({
      id: m.library.id,
      title: m.library.title,
      isSystem: m.library.userId === null,
    });
    libMap.set(m.wordId, list);
  }

  return NextResponse.json({
    results: words.map((w) => ({ ...w, libraries: libMap.get(w.id) ?? [] })),
  });
}
