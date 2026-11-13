import { useMemo } from 'react';
import type { BlameLine } from '../git/ops/blame';

/** blame 行的作者配色（和提交图泳道同一套色板，视觉语言一致） */
const COLORS = [
  '#7ee787',
  '#58a6ff',
  '#d2a8ff',
  '#ffa657',
  '#f778ba',
  '#39c5cf',
  '#e3b341',
  '#ff7b72',
];

const DAY = 24 * 3600;

/** 紧凑相对日期：3d / 12d / 2mo / 1y（SmartGit 风格） */
function relDate(unixSec: number): string {
  const d = Math.floor((Date.now() / 1000 - unixSec) / DAY);
  if (d <= 0) return '今天';
  if (d < 30) return `${d}d`;
  if (d < 365) return `${Math.floor(d / 30)}mo`;
  return `${Math.floor(d / 365)}y`;
}

/**
 * Blame 视图：每行 = 短SHA | 作者 | 相对日期 | 行内容。
 * 相邻同提交的行只在首行显示元信息（分组），点击行打开对应提交。
 */
export function BlameView({
  lines,
  onOpenCommit,
}: {
  lines: BlameLine[];
  onOpenCommit: (sha: string) => void;
}) {
  // 按 sha 首次出现顺序着色（相邻同提交分组时色块稳定）
  const colorOf = useMemo(() => {
    const m = new Map<string, string>();
    for (const l of lines) {
      if (!m.has(l.sha)) {
        m.set(l.sha, COLORS[m.size % COLORS.length]);
      }
    }
    return m;
  }, [lines]);

  return (
    <div className="blame">
      {lines.map((l) => {
        const color = colorOf.get(l.sha) ?? COLORS[0];
        return (
          <div
            key={l.lineNo}
            className="blame-row"
            title={`${l.sha.slice(0, 7)} · ${l.authorName}\n点击打开这个提交`}
            onClick={() => onOpenCommit(l.sha)}
          >
            <span className="blame-no">{l.lineNo}</span>
            {l.isFirstOfGroup ? (
              <span className="blame-meta" style={{ color }}>
                <span className="mono">{l.sha.slice(0, 7)}</span>
                <span className="blame-author">{l.authorName}</span>
                <span className="blame-date">{relDate(l.authorTime)}</span>
              </span>
            ) : (
              <span className="blame-meta blame-meta-empty" style={{ color }}>
                {'\u00b7'}
              </span>
            )}
            <span className="blame-txt mono" title={l.text}>
              {l.text.length > 0 ? l.text : '\u00a0'}
            </span>
          </div>
        );
      })}
    </div>
  );
}
