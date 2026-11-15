import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isAdminEmail } from "@/lib/admin";

// 词条彻底删除端点（仅 ADMIN_EMAILS 成员可用）。DELETE 会物理删除 `Word`
// 行，其全部关联（词库收录、词书收录、用户生词本、复习记录、文章生词）
// 按外键级联规则一并移除且不可恢复；GET 返回删除前的使用统计，
// 供前端确认弹窗展示影响面。

async function requireAdmin() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return { error: "unauthorized", status: 401 as const };
  }
  if (!isAdminEmail(session.user.email ?? null)) {
    return { error: "仅管理员可执行该操作", status: 403 as const };
  }
  return { session };
}

// 汇总词条在各业务表中的引用数量
async function collectUsage(wordId: string) {
  const [libraries, wordbooks, userWordbook, reviewLogs, articleWords] =
    await Promise.all([
      prisma.wordLibraryWord.count({ where: { wordId } }),
      prisma.wordbookWord.count({ where: { wordId } }),
      prisma.userWordbook.count({ where: { wordId } }),
      prisma.reviewLog.count({ where: { wordId } }),
      prisma.articleWord.count({ where: { wordId } }),
    ]);
  return { libraries, wordbooks, userWordbook, reviewLogs, articleWords };
}

// GET: usage statistics for the purge confirmation dialog.
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ wordId: string }> }
) {
  const gate = await requireAdmin();
  if ("error" in gate) return NextResponse.json({ error: gate.error }, { status: gate.status });

  const { wordId } = await params;
  const word = await prisma.word.findUnique({
    where: { id: wordId },
    select: { id: true, headword: true },
  });
  if (!word) return NextResponse.json({ error: "词条不存在" }, { status: 404 });

  return NextResponse.json({ word: word.headword, usage: await collectUsage(wordId) });
}

// DELETE: permanently delete the dictionary entry and all of its relations.
// The database-level cascade removes join rows and per-user study records.
export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ wordId: string }> }
) {
  const gate = await requireAdmin();
  if ("error" in gate) return NextResponse.json({ error: gate.error }, { status: gate.status });

  const { wordId } = await params;
  const word = await prisma.word.findUnique({
    where: { id: wordId },
    select: { id: true, headword: true },
  });
  if (!word) return NextResponse.json({ error: "词条不存在" }, { status: 404 });

  const usage = await collectUsage(wordId);
  await prisma.word.delete({ where: { id: wordId } });

  return NextResponse.json({ ok: true, headword: word.headword, removed: usage });
}
