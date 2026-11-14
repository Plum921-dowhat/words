import Link from "next/link";
import { LEVELS, WEEKS, WORDS_PER_LEVEL, type HeatCell, type HeatmapData } from "@/lib/heatmap";

// 热力等级 → 配色（与站点 brand 蓝色系一致）
const LEVEL_CLASSES = ["bg-slate-100", "bg-blue-200", "bg-blue-400", "bg-brand-500", "bg-brand-700"] as const;
// 行标签：只标注一/三/五/日，避免左侧过挤
const WEEKDAY_LABELS = ["一", "", "三", "", "五", "", "日"]; // 0=周一

const CELL = 15; // 格子边长 px
const GAP = 4; // 格子间距 px
const LABEL_ROW_HEIGHT = 16; // 月份标签行高 px
const GRID_WIDTH = WEEKS * (CELL + GAP) - GAP;

function cellTitle(c: HeatCell): string {
  const base = `${c.month}月${c.day}日`;
  return c.words > 0 ? `${base}：背诵 ${c.words} 词` : `${base}：未背诵`;
}

export default function RecallHeatmap({
  data,
  loginHref,
}: {
  data: HeatmapData;
  loginHref?: string;
}) {
  const { cells } = data;

  // 月份标签：取网格内出现过的全部月份（按时间去重），沿网格宽度均匀分布，
  // 保证间距一致、互不重叠，且整体不超出热力格子宽度
  const monthLabels: string[] = [];
  for (const c of cells) {
    const label = `${c.month}月`;
    if (monthLabels[monthLabels.length - 1] !== label) monthLabels.push(label);
  }

  return (
    <section className="card">
      <header className="flex items-baseline justify-between gap-2">
        <h3 className="font-semibold text-slate-800">背诵热力图</h3>
        <span className="text-xs text-slate-400">
          近 {WEEKS} 周 · 每 {WORDS_PER_LEVEL} 词 1 级热力
        </span>
      </header>

      <div className="mt-4 overflow-x-auto pb-1">
        <div className="flex min-w-max">
          {/* 左侧星期标签列 */}
          <div className="mr-1.5 shrink-0" style={{ width: 16 }}>
            <div style={{ height: LABEL_ROW_HEIGHT }} />
            <div className="flex flex-col" style={{ gap: GAP }}>
              {WEEKDAY_LABELS.map((label, i) => (
                <span
                  key={i}
                  className="flex items-center text-[11px] leading-none text-slate-400"
                  style={{ height: CELL }}
                >
                  {label}
                </span>
              ))}
            </div>
          </div>

          <div>
            {/* 月份标签行：与热力格子等宽，justify-between 均匀分布 */}
            <div className="relative mb-1" style={{ height: LABEL_ROW_HEIGHT, width: GRID_WIDTH }}>
              <div className="absolute inset-0 flex items-end justify-between">
                {monthLabels.map((label) => (
                  <span key={label} className="whitespace-nowrap text-[11px] leading-none text-slate-400">
                    {label}
                  </span>
                ))}
              </div>
            </div>

            {/* 热力格子：列=周，行=周一~周日 */}
            <div
              className="grid"
              style={{
                gridAutoFlow: "column",
                gridAutoColumns: `${CELL}px`,
                gridTemplateRows: `repeat(7, ${CELL}px)`,
                gap: GAP,
              }}
            >
              {cells.map((c) => (
                <div
                  key={c.key}
                  title={cellTitle(c)}
                  className={`rounded-[4px] ${c.future ? "bg-transparent" : LEVEL_CLASSES[c.level]}`}
                />
              ))}
            </div>
          </div>
        </div>
      </div>

      <footer className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className="text-xs text-slate-500">
          今日背诵 <b className="font-semibold text-slate-700">{data.todayWords}</b> 词 ·
          连续 <b className="font-semibold text-slate-700">{data.streakDays}</b> 天 ·
          累计背诵 <b className="font-semibold text-slate-700">{data.totalWords}</b> 词
        </p>
        <div className="flex items-center gap-1 text-[10px] text-slate-400">
          <span>少</span>
          {LEVEL_CLASSES.slice(0, LEVELS + 1).map((cls, i) => (
            <span key={i} className={`h-2.5 w-2.5 rounded-[2px] ${cls}`} />
          ))}
          <span>多</span>
        </div>
      </footer>

      {loginHref && (
        <p className="mt-2 text-xs text-slate-400">
          登录后开始记录你的背诵足迹，<Link href={loginHref} className="text-brand-600 hover:underline">立即登录 →</Link>
        </p>
      )}
    </section>
  );
}
