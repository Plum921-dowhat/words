// 背诵热力图的数据构建（GitHub contributions 风格）：
// - 以「天」为一个格子，统计当天背诵的单词数（按 wordId 去重，一天内复习同一词只算 1 个）
// - 每 WORDS_PER_LEVEL 个单词为 1 级热力（向上取整，封顶 LEVELS 级）
// - 网格展示最近 WEEKS 周，列为周（周一起始），行为周一~周日

export const WORDS_PER_LEVEL = 15;
export const LEVELS = 4;
export const WEEKS = 16;

export type HeatCell = {
  key: string; // YYYY-MM-DD（本地时区）
  month: number; // 1-12
  day: number;
  weekday: number; // 0=周一 ... 6=周日
  words: number;
  level: number; // 0=无背诵，1..LEVELS
  future: boolean; // 今天之后的格子（渲染为透明占位）
};

export type HeatmapData = {
  cells: HeatCell[]; // 长度 = WEEKS * 7，按列（周）优先排列
  todayWords: number;
  streakDays: number; // 连续背诵天数（今天未背则从昨天起算）
  periodWords: number; // 近 WEEKS 周每天去重单词数之和
  totalWords: number; // 全部历史去重单词数
};

function dateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function heatLevel(words: number): number {
  if (words <= 0) return 0;
  return Math.min(LEVELS, Math.ceil(words / WORDS_PER_LEVEL));
}

// 网格左上角日期：本周一再往前推 WEEKS-1 周（供数据库查询起点用）
export function heatmapStart(now: Date = new Date()): Date {
  const mondayOffset = (now.getDay() + 6) % 7; // 周一=0
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - mondayOffset - (WEEKS - 1) * 7);
  return start;
}

export function buildHeatmap(
  logs: { createdAt: Date; wordId: string }[],
  totalWords: number,
  now: Date = new Date(),
): HeatmapData {
  // 当天去重单词数
  const byDay = new Map<string, Set<string>>();
  for (const log of logs) {
    const key = dateKey(log.createdAt);
    let set = byDay.get(key);
    if (!set) byDay.set(key, (set = new Set()));
    set.add(log.wordId);
  }

  const todayKey = dateKey(now);
  const cells: HeatCell[] = [];
  const cursor = heatmapStart(now);
  for (let i = 0; i < WEEKS * 7; i++) {
    const key = dateKey(cursor);
    const words = byDay.get(key)?.size ?? 0;
    cells.push({
      key,
      month: cursor.getMonth() + 1,
      day: cursor.getDate(),
      weekday: (cursor.getDay() + 6) % 7,
      words,
      level: heatLevel(words),
      future: key > todayKey,
    });
    cursor.setDate(cursor.getDate() + 1);
  }

  // 连续天数：今天已背则从今天起算，否则从昨天起算
  let streakDays = 0;
  const probe = new Date(now);
  if ((byDay.get(todayKey)?.size ?? 0) === 0) probe.setDate(probe.getDate() - 1);
  while ((byDay.get(dateKey(probe))?.size ?? 0) > 0) {
    streakDays++;
    probe.setDate(probe.getDate() - 1);
  }

  return {
    cells,
    todayWords: byDay.get(todayKey)?.size ?? 0,
    streakDays,
    periodWords: cells.reduce((sum, c) => sum + c.words, 0),
    totalWords,
  };
}
