import { useEffect, useMemo, useState, type RefObject } from 'react';
import type { DiffLine, DiffHunk, FilePatch, Side } from '../types';
import { useStore } from '../store';
import { hunkKeys, isSelectable, lineKey } from '../patch/build';
import type { Segment } from '../patch/wordWorker';
import { getWordMaps } from '../patch/wordDiffAsync';
import { diffLineHeightOf } from '../ui/appearance';
import { useLineWindow } from './useLineWindow';

export type DiffMode = 'split' | 'unified';

/**
 * 单文件 diff 渲染行数上限：超限时按 hunk 截断，点一下展开全部。
 * lockfile / minified 产物动辄上万行，全量渲染 DOM 会直接卡死。
 * 与 SmartGit 的 changes.maximumFileSize 策略一致（显示截断 + 允许强制查看）。
 */
const DIFF_LINE_CAP = 4000;

function sign(kind: string): string {
  if (kind === 'add') return '+';
  if (kind === 'del') return '-';
  if (kind === 'meta') return '\\';
  return '';
}

interface Cell {
  line: DiffLine;
  index: number;
}

interface SplitRow {
  left?: Cell;
  right?: Cell;
  meta?: Cell;
}

/**
 * 把 unified hunk 转成左右两栏：连续的 del/add 块按位对齐，
 * 与 SmartGit / Fork 的分栏行为一致。
 */
function toSplitRows(hunk: DiffHunk): SplitRow[] {
  const rows: SplitRow[] = [];
  const lines = hunk.lines;
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (line.kind === 'meta') {
      rows.push({ meta: { line, index: i } });
      i += 1;
      continue;
    }
    if (line.kind === 'ctx') {
      rows.push({ left: { line, index: i }, right: { line, index: i } });
      i += 1;
      continue;
    }

    const dels: Cell[] = [];
    const adds: Cell[] = [];
    while (i < lines.length && (lines[i].kind === 'del' || lines[i].kind === 'add')) {
      const c = { line: lines[i], index: i };
      if (lines[i].kind === 'del') dels.push(c);
      else adds.push(c);
      i += 1;
    }
    const n = Math.max(dels.length, adds.length);
    for (let k = 0; k < n; k++) rows.push({ left: dels[k], right: adds[k] });
  }
  return rows;
}

/** 两个 hunk 之间被折叠掉的行数（git 只给 ±3 行上下文，中间往往隔着几十行） */
function gapBefore(prev: DiffHunk | undefined, cur: DiffHunk): number {
  if (!prev) return 0;
  return cur.oldStart - (prev.oldStart + prev.oldLines);
}

/** 差异块头部的快捷按钮：只暂存这一块，不用先去选行 */
function HunkAction({ keys, side }: { keys: string[]; side: Side }) {
  const stageKeys = useStore((s) => s.stageKeys);
  const undo = side === 'staged';
  if (keys.length === 0) return null;
  return (
    <button
      className="hunk-act"
      title={undo ? '只取消暂存这一块的改动' : '只暂存这一块的改动 —— 文件里其它改动保留在工作区'}
      onClick={(e) => {
        e.stopPropagation();
        void stageKeys(keys, undo);
      }}
    >
      {undo ? '取消暂存此块' : '暂存此块'}
    </button>
  );
}

function GapRow({ lines }: { lines: number }) {
  if (lines <= 0) return null;
  return (
    <div className="hunk-gap">
      <span>⋯ {lines} 行未改动 ⋯</span>
    </div>
  );
}

/** 行内差异：只把变化的那几个片段加重 */
function Segments({ segs }: { segs: Segment[] }) {
  return (
    <>
      {segs.map((seg, i) =>
        seg.changed ? (
          <span className="wd" key={i}>
            {seg.text}
          </span>
        ) : (
          <span key={i}>{seg.text}</span>
        ),
      )}
    </>
  );
}

function cellClass(cell: Cell | undefined, selectable: boolean, isSel: boolean): string {
  if (!cell) return 'dsp-cell empty';
  const kind = cell.line.kind;
  return `dsp-cell ${kind}${selectable ? ' selectable' : ''}${isSel ? ' is-sel' : ''}`;
}

function SplitView({
  patch,
  pi,
  interactive,
  side,
  maxHunks,
  wrap,
  hitLine,
}: {
  patch: FilePatch;
  pi: number;
  interactive: boolean;
  side: Side;
  maxHunks?: number;
  wrap: boolean;
  hitLine?: (hi: number, li: number) => 'hit' | 'cursor' | null;
}) {
  const selection = useStore((s) => s.selection);
  const toggleKeys = useStore((s) => s.toggleKeys);
  const wordMode = useStore((s) => s.wordDiff);
  const appearance = useStore((s) => s.appearance);

  const cell = (c: Cell | undefined, which: 'old' | 'new', hi: number) => {
    if (!c) return <div className="dsp-cell empty" />;
    const segs = wordMode ? wordMaps.get(hi)?.get(c.index) : undefined;
    const selectable = interactive && isSelectable(c.line.kind);
    const key = lineKey(pi, hi, c.index, side);
    const sel = selectable && selection.has(key);
    const no = which === 'old' ? c.line.oldNo : c.line.newNo;
    return (
      <div
        className={cellClass(c, selectable, sel)}
        onClick={() => {
          if (selectable) toggleKeys([key]);
        }}
      >
        <span className="ln">{no ?? ''}</span>
        <span className="sign">{sign(c.line.kind)}</span>
        <span className="txt" title={c.line.text}>
          {segs ? (
            segs.length > 0 ? (
              <Segments segs={segs} />
            ) : (
              '\u00a0'
            )
          ) : c.line.text.length > 0 ? (
            c.line.text
          ) : (
            '\u00a0'
          )}
        </span>
      </div>
    );
  };

  // wordDiff 计算移入 Web Worker：大文件不再冻结 UI；结果按 patch 引用缓存
  const [wordMaps, setWordMaps] = useState<Map<number, Map<number, Segment[]>>>(new Map());
  useEffect(() => {
    if (!wordMode) {
      setWordMaps(new Map());
      return;
    }
    let alive = true;
    const ready = getWordMaps(patch.hunks, (m) => {
      if (alive) setWordMaps(m);
    });
    if (ready) setWordMaps(ready);
    return () => {
      alive = false;
    };
  }, [patch, wordMode]);

  // 分栏行只在 patch 变化时算一次；否则点一行选中会重跑所有 hunk 的转换
  const splitRows = useMemo(() => patch.hunks.map((h) => toSplitRows(h)), [patch]);

  // slice(0, k) 保持原始索引，hunk 头和 gapBefore 都按原下标工作
  const shown = useMemo(
    () => patch.hunks.slice(0, maxHunks ?? patch.hunks.length),
    [patch, maxHunks],
  );

  /**
   * 与 UnifiedView 同款：头 + 分栏行混排的扁平序列，行级窗口化。
   * dsp-row 也是固定行高（--diff-lh），meta 行 = 行高 + 2。
   * 换行模式下 .dsp-cell 会折行、行高不固定，和 UnifiedView 一样退回全量渲染。
   */
  type SRow = { t: 'head'; hi: number; gap: number } | { t: 'row'; hi: number; ri: number };
  const flat = useMemo(() => {
    const rows: SRow[] = [];
    shown.forEach((h, hi) => {
      rows.push({ t: 'head', hi, gap: gapBefore(shown[hi - 1], h) });
      const sr = splitRows[hi] ?? [];
      for (let ri = 0; ri < sr.length; ri++) rows.push({ t: 'row', hi, ri });
    });
    return rows;
  }, [shown, splitRows]);

  // 行高和 CSS 的 --diff-lh 同源（appearance.diffLineHeightOf），改字号后两边一起变；
  // hunk 头 = 行高 + 6（上下 padding 4 + 边框 2），gap 行 = 行高 + 4，meta 行 = 行高 + 2
  const DSP_ROW_H = diffLineHeightOf(appearance);
  const HEAD_H = DSP_ROW_H + 6;
  const GAP_H = DSP_ROW_H + 4;
  const META_H = DSP_ROW_H + 2;
  const winEnabled = !wrap && flat.length > 800; // 换行模式下 .dsp-cell 折行，行高不固定
  const heights = useMemo(
    () =>
      flat.map((r) => {
        if (r.t === 'head') return HEAD_H + (r.gap > 0 ? GAP_H : 0);
        const row = (splitRows[r.hi] ?? [])[r.ri];
        return row?.meta ? META_H : DSP_ROW_H;
      }),
    [flat, splitRows, DSP_ROW_H, HEAD_H, GAP_H, META_H],
  );
  const win = useLineWindow(heights, winEnabled);
  const vis = flat.slice(win.start, win.end);

  return (
    <>
      <div ref={win.ref}>
        {win.padTop > 0 && <div style={{ height: win.padTop }} />}
        {vis.map((r, k) => {
          if (r.t === 'head') {
            const hunk = shown[r.hi];
            const keys = hunkKeys(pi, r.hi, hunk, side);
            const selCount = keys.filter((k2) => selection.has(k2)).length;
            const allSel = keys.length > 0 && selCount === keys.length;
            const someSel = selCount > 0 && !allSel;
            return (
              <div className="hunk" key={`h-${r.hi}-${k}`}>
                <GapRow lines={r.gap} />
                <div
                  className={`hunk-head${interactive && keys.length > 0 ? ' interactive' : ''}${
                    allSel ? ' is-sel' : someSel ? ' is-partial' : ''
                  }`}
                  onClick={() => {
                    if (interactive && keys.length > 0) toggleKeys(keys);
                  }}
                  title={interactive ? '点击选中/取消整块' : undefined}
                >
                  {interactive && keys.length > 0 && (
                    <span className="selbox">{allSel ? '◼' : someSel ? '◧' : '◻'}</span>
                  )}
                  <span className="hh mono">{hunk.header}</span>
                  {interactive && <span className="spacer" />}
                  {interactive && <HunkAction keys={keys} side={side} />}
                </div>
              </div>
            );
          }
          const row = (splitRows[r.hi] ?? [])[r.ri];
          if (!row) return null;
          if (row.meta) {
            return (
              <div className="dsp-meta" key={`m-${r.hi}-${r.ri}`}>
                \ {row.meta.line.text}
              </div>
            );
          }
          // 分栏行：左右任一 cell 命中即整行标记搜索高亮
          const lHit = row.left && hitLine?.(r.hi, row.left.index);
          const rHit = row.right && hitLine?.(r.hi, row.right.index);
          const hit =
            lHit === 'cursor' || rHit === 'cursor'
              ? 'cursor'
              : lHit === 'hit' || rHit === 'hit'
                ? 'hit'
                : null;
          return (
            <div
              className={`dsp-row${hit === 'hit' ? ' is-hit' : hit === 'cursor' ? ' is-hit-cursor' : ''}`}
              key={`r-${r.hi}-${r.ri}`}
            >
              {cell(row.left, 'old', r.hi)}
              <div className="dsp-divider" />
              {cell(row.right, 'new', r.hi)}
            </div>
          );
        })}
        {win.padBottom > 0 && <div style={{ height: win.padBottom }} />}
      </div>
    </>
  );
}

function UnifiedView({
  patch,
  pi,
  interactive,
  side,
  maxHunks,
  wrap,
  hitLine,
}: {
  patch: FilePatch;
  pi: number;
  interactive: boolean;
  side: Side;
  maxHunks?: number;
  wrap: boolean;
  hitLine?: (hi: number, li: number) => 'hit' | 'cursor' | null;
}) {
  const selection = useStore((s) => s.selection);
  const toggleKeys = useStore((s) => s.toggleKeys);
  const wordMode = useStore((s) => s.wordDiff);
  const appearance = useStore((s) => s.appearance);

  // wordDiff 计算移入 Web Worker（与 SplitView 同款）
  const [wordMaps, setWordMaps] = useState<Map<number, Map<number, Segment[]>>>(new Map());
  useEffect(() => {
    if (!wordMode) {
      setWordMaps(new Map());
      return;
    }
    let alive = true;
    const ready = getWordMaps(patch.hunks, (m) => {
      if (alive) setWordMaps(m);
    });
    if (ready) setWordMaps(ready);
    return () => {
      alive = false;
    };
  }, [patch, wordMode]);

  const shown = useMemo(
    () => patch.hunks.slice(0, maxHunks ?? patch.hunks.length),
    [patch, maxHunks],
  );

  /**
   * 扁平序列模型：hunk 头（head）与 diff 行（line）混排、统一编号，
   * 行级窗口化按这个序列裁剪——hunk 头和 GapRow 都不会丢。
   * 高度模型：head = diff 行高 + 6，diff 行 = --diff-lh（和 CSS 同源）。
   */
  type Row = { t: 'head'; hi: number; gap: number } | { t: 'line'; hi: number; li: number };
  const flat = useMemo(() => {
    const rows: Row[] = [];
    shown.forEach((h, hi) => {
      rows.push({ t: 'head', hi, gap: gapBefore(shown[hi - 1], h) });
      for (let li = 0; li < h.lines.length; li++) rows.push({ t: 'line', hi, li });
    });
    return rows;
  }, [shown]);

  // 行高和 CSS 的 --diff-lh 同源（appearance.diffLineHeightOf），改字号后两边一起变；
  // hunk 头 = 行高 + 6（上下 padding 4 + 边框 2），gap 行 = 行高 + 4
  const DIFF_LINE_H = diffLineHeightOf(appearance);
  const HEAD_H = DIFF_LINE_H + 6;
  const GAP_H = DIFF_LINE_H + 4;
  // 自动换行时行高不固定，退回全量渲染
  const winEnabled = !wrap && flat.length > 800;
  const heights = useMemo(
    () => flat.map((r) => (r.t === 'head' ? HEAD_H + (r.gap > 0 ? GAP_H : 0) : DIFF_LINE_H)),
    [flat, DIFF_LINE_H, HEAD_H, GAP_H],
  );
  const win = useLineWindow(heights, winEnabled);
  const vis = flat.slice(win.start, win.end);

  return (
    <>
      <div ref={win.ref}>
        {win.padTop > 0 && <div style={{ height: win.padTop }} />}
        {vis.map((r, k) => {
          if (r.t === 'head') {
            const hunk = shown[r.hi];
            const keys = hunkKeys(pi, r.hi, hunk, side);
            const selCount = keys.filter((k2) => selection.has(k2)).length;
            const allSel = keys.length > 0 && selCount === keys.length;
            const someSel = selCount > 0 && !allSel;
            return (
              <div className="hunk" key={`h-${r.hi}-${k}`}>
                <GapRow lines={r.gap} />
                <div
                  className={`hunk-head${interactive && keys.length > 0 ? ' interactive' : ''}${
                    allSel ? ' is-sel' : someSel ? ' is-partial' : ''
                  }`}
                  onClick={() => {
                    if (interactive && keys.length > 0) toggleKeys(keys);
                  }}
                  title={interactive ? '点击选中/取消整块' : undefined}
                >
                  {interactive && keys.length > 0 && (
                    <span className="selbox">{allSel ? '◼' : someSel ? '◧' : '◻'}</span>
                  )}
                  <span className="hh mono">{hunk.header}</span>
                  {interactive && <span className="spacer" />}
                  {interactive && <HunkAction keys={keys} side={side} />}
                </div>
              </div>
            );
          }
          const hunk = shown[r.hi];
          const line = hunk.lines[r.li];
          const selectable = interactive && isSelectable(line.kind);
          const key = lineKey(pi, r.hi, r.li, side);
          const sel = selection.has(key);
          const hit = hitLine?.(r.hi, r.li) ?? null;
          return (
            <div
              key={`${r.hi}-${r.li}`}
              data-dl-key={`${pi}:${r.hi}:${r.li}`}
              className={`dl ${line.kind}${sel ? ' is-sel' : ''}${selectable ? ' selectable' : ''}${
                hit === 'hit' ? ' is-hit' : hit === 'cursor' ? ' is-hit-cursor' : ''
              }`}
              onClick={() => {
                if (selectable) toggleKeys([key]);
              }}
            >
              {interactive && <span className="selbox">{sel ? '▪' : ''}</span>}
              <span className="ln">{line.oldNo ?? ''}</span>
              <span className="ln">{line.newNo ?? ''}</span>
              <span className="sign">{sign(line.kind)}</span>
              <span className="txt">
                {(() => {
                  const segs = wordMaps.get(r.hi)?.get(r.li);
                  if (!segs) return line.text.length > 0 ? line.text : '\u00a0';
                  return segs.length > 0 ? <Segments segs={segs} /> : '\u00a0';
                })()}
              </span>
            </div>
          );
        })}
        {win.padBottom > 0 && <div style={{ height: win.padBottom }} />}
      </div>
    </>
  );
}

/** 单文件的 diff 块：行数超限时按 hunk 截断，点「展开全部」再看完整内容 */
function FileDiff({
  patch,
  pi,
  interactive,
  side,
  mode,
  showHead,
  wrap,
  hitLine,
}: {
  patch: FilePatch;
  pi: number;
  interactive: boolean;
  side: Side;
  mode: DiffMode;
  /** 多文件时每个文件前显示路径头；单文件时路径已在面板标题里，不重复 */
  showHead: boolean;
  /** 自动换行：传给 UnifiedView（换行时行高不固定，退回全量渲染） */
  wrap: boolean;
  /** diff 内搜索的命中标记 */
  hitLine?: (fi: number, hi: number, li: number) => 'hit' | 'cursor' | null;
}) {
  const [expanded, setExpanded] = useState(false);
  const totalLines = useMemo(() => patch.hunks.reduce((n, h) => n + h.lines.length, 0), [patch]);
  // patch 换了就回到截断状态
  useEffect(() => {
    setExpanded(false);
  }, [patch]);

  let maxHunks: number | undefined;
  let shownLines = totalLines;
  if (!expanded && totalLines > DIFF_LINE_CAP) {
    shownLines = 0;
    maxHunks = 0;
    for (let hi = 0; hi < patch.hunks.length; hi++) {
      const n = patch.hunks[hi].lines.length;
      // 至少显示一个 hunk，保证用户能看到开头
      if (shownLines > 0 && shownLines + n > DIFF_LINE_CAP) break;
      shownLines += n;
      maxHunks = hi + 1;
    }
  }
  const truncated = maxHunks !== undefined;

  return (
    <div className="diff-file">
      {showHead && (
        <div className="diff-file-head">
          <span className="mono path">{patch.newPath}</span>
          {patch.isNew && <span className="badge badge-add">新增</span>}
          {patch.isDeleted && <span className="badge badge-del">删除</span>}
          {patch.isBinary && <span className="badge">二进制</span>}
          {patch.synthetic && <span className="badge">未跟踪</span>}
        </div>
      )}
      {patch.isBinary && patch.hunks.length === 0 && (
        <div className="diff-empty small">二进制文件不展示内容</div>
      )}

      {mode === 'split' ? (
        <SplitView
          patch={patch}
          pi={pi}
          interactive={interactive}
          side={side}
          maxHunks={maxHunks}
          wrap={wrap}
          hitLine={hitLine ? (hi, li) => hitLine(pi, hi, li) : undefined}
        />
      ) : (
        <UnifiedView
          patch={patch}
          pi={pi}
          interactive={interactive}
          side={side}
          maxHunks={maxHunks}
          wrap={wrap}
          hitLine={hitLine ? (hi, li) => hitLine(pi, hi, li) : undefined}
        />
      )}

      {truncated && (
        <div className="diff-truncated">
          <span>
            共 {totalLines} 行，已显示前 {shownLines} 行
          </span>
          <button className="btn small" onClick={() => setExpanded(true)}>
            展开全部
          </button>
        </div>
      )}
    </div>
  );
}

export function DiffView({
  patches,
  loading,
  hasTarget,
  interactive,
  side,
  mode,
  emptyText,
  containerRef,
  wrap = false,
  hitLine,
}: {
  patches: FilePatch[];
  loading: boolean;
  hasTarget: boolean;
  interactive: boolean;
  side: Side;
  mode: DiffMode;
  emptyText?: string;
  containerRef?: RefObject<HTMLDivElement>;
  /** 自动换行：超长行折行显示而不是省略号截断 */
  wrap?: boolean;
  /** diff 内搜索的命中标记（null=未命中） */
  hitLine?: (fi: number, hi: number, li: number) => 'hit' | 'cursor' | null;
}) {
  if (loading) return <div className="diff-empty">加载中…</div>;
  if (!hasTarget) return <div className="diff-empty">选择左侧的提交或文件查看差异</div>;
  if (patches.length === 0)
    return <div className="diff-empty">{emptyText ?? '没有可显示的差异'}</div>;

  return (
    <div
      className={`diff${mode === 'split' ? ' is-split' : ''}${wrap ? ' is-wrap' : ''}`}
      data-select-region="diff"
      ref={containerRef}
    >
      {patches.map((p, pi) => (
        <FileDiff
          key={`${p.newPath}-${pi}`}
          patch={p}
          pi={pi}
          interactive={interactive}
          side={side}
          mode={mode}
          showHead={patches.length > 1}
          wrap={wrap}
          hitLine={hitLine}
        />
      ))}
    </div>
  );
}
