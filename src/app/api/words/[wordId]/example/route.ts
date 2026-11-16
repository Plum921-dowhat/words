import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { examplesPlainToStorage } from "@/lib/format";

// 单词例句的个人覆盖端点。普通用户保存的例句仅对本人可见（写入
// `UserWordExample` 覆盖行），不修改全局共享的 `Word.examples`；
// 管理员修改全局例句应走词库单词编辑端点（PATCH）。
// PUT: 保存覆盖（普通文本，每行一条 "英文 | 中文"，兼容 JSON 数组）；
//      例句为空视为清除覆盖，恢复系统默认。
// DELETE: 清除当前用户对该词的例句覆盖。

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ wordId: string }> }
) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const userId = session.user.id;

  const { wordId } = await params;
  const word = await prisma.word.findUnique({ where: { id: wordId }, select: { id: true } });
  if (!word) return NextResponse.json({ error: "词条不存在" }, { status: 404 });

  const body = await req.json().catch(() => null);
  const plain = typeof body?.examples === "string" ? body.examples : "";
  const storage = examplesPlainToStorage(plain);

  if (!storage) {
    // 空例句等价于清除覆盖，恢复系统默认展示
    await prisma.userWordExample.deleteMany({ where: { userId, wordId } });
    return NextResponse.json({ ok: true, examples: null, hasCustomExample: false });
  }

  const saved = await prisma.userWordExample.upsert({
    where: { userId_wordId: { userId, wordId } },
    create: { userId, wordId, examples: storage },
    update: { examples: storage },
  });

  return NextResponse.json({ ok: true, examples: saved.examples, hasCustomExample: true });
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ wordId: string }> }
) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const userId = session.user.id;

  const { wordId } = await params;
  await prisma.userWordExample.deleteMany({ where: { userId, wordId } });
  return NextResponse.json({ ok: true, hasCustomExample: false });
}
