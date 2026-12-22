import { useStore, type CenterLayout, type Theme } from '../store';
import { THEME_LABEL } from '../ui/theme';
import {
  APPEARANCE_DEFAULT,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  ROW_GAP_MAX,
  ROW_GAP_MIN,
  rowHeightOf,
} from '../ui/appearance';

/**
 * 设置弹窗：主题 / 外观（字号行距）/ 中区布局 / diff 展示 / 环境信息，
 * 加底部快捷键速查。改动即时生效。
 */
export function SettingsDialog() {
  const open = useStore((s) => s.settingsOpen);
  const setOpen = useStore((s) => s.setSettingsOpen);
  const theme = useStore((s) => s.theme);
  const setTheme = useStore((s) => s.setTheme);
  const centerLayout = useStore((s) => s.centerLayout);
  const setCenterLayout = useStore((s) => s.setCenterLayout);
  const diffFlags = useStore((s) => s.diffFlags);
  const setDiffFlag = useStore((s) => s.setDiffFlag);
  const wordDiff = useStore((s) => s.wordDiff);
  const toggleWordDiff = useStore((s) => s.toggleWordDiff);
  const git = useStore((s) => s.git);
  const appearance = useStore((s) => s.appearance);
  const setAppearance = useStore((s) => s.setAppearance);
  const resetAppearance = useStore((s) => s.resetAppearance);

  if (!open) return null;
  const close = () => setOpen(false);
  const rowH = rowHeightOf(appearance);

  const setFlag = (key: keyof typeof diffFlags, value: boolean) => void setDiffFlag(key, value);

  return (
    <div className="modal-mask" onMouseDown={close}>
      <div className="modal settings-dialog" onMouseDown={(e) => e.stopPropagation()}>
        <div className="cd-head">
          <span className="modal-title">设置</span>
          <span className="spacer" />
          <button className="icon-btn" title="关闭（Esc / Ctrl+,）" onClick={close}>
            ✕
          </button>
        </div>

        <div className="set-group">
          <div className="set-title">主题</div>
          <div className="set-row">
            {(['system', 'light', 'dark'] as Theme[]).map((t) => (
              <button
                key={t}
                className={`btn small${theme === t ? ' primary' : ''}`}
                onClick={() => setTheme(t)}
              >
                {THEME_LABEL[t]}
              </button>
            ))}
          </div>
        </div>

        <div className="set-group">
          <div className="set-title">外观（字号 / 行间距）</div>
          <div className="set-row set-col">
            <div className="set-row">
              <label className="set-label" htmlFor="set-font">
                字号
              </label>
              <input
                id="set-font"
                className="set-range"
                type="range"
                min={FONT_SIZE_MIN}
                max={FONT_SIZE_MAX}
                step={1}
                value={appearance.fontSize}
                onChange={(e) => setAppearance({ fontSize: Number(e.target.value) })}
              />
              <span className="set-value">{appearance.fontSize}px</span>
            </div>
            <div className="set-row">
              <label className="set-label" htmlFor="set-gap">
                行间距
              </label>
              <input
                id="set-gap"
                className="set-range"
                type="range"
                min={ROW_GAP_MIN}
                max={ROW_GAP_MAX}
                step={1}
                value={appearance.rowGap}
                onChange={(e) => setAppearance({ rowGap: Number(e.target.value) })}
              />
              <span className="set-value">{appearance.rowGap}px</span>
            </div>
            <div className="set-note">
              预览：行高 {rowH}px —— <span className="badge ref-branch">feat/checkout</span>{' '}
              feat(pay): 收银台支持分期
            </div>
          </div>
          <div className="set-row" style={{ marginTop: 8 }}>
            <button
              className="btn small"
              onClick={() => resetAppearance()}
              disabled={
                appearance.fontSize === APPEARANCE_DEFAULT.fontSize &&
                appearance.rowGap === APPEARANCE_DEFAULT.rowGap
              }
            >
              恢复默认
            </button>
          </div>
        </div>

        <div className="set-group">
          <div className="set-title">中区面板布局</div>
          <div className="set-row set-col">
            {(
              [
                ['graph-top', '提交图在上（图 + 文件｜差异）'],
                ['graph-bottom', '提交图在下（文件｜差异 + 图）'],
                ['stacked', '经典三行（文件 / 差异 / 图）'],
              ] as Array<[CenterLayout, string]>
            ).map(([k, label]) => (
              <label key={k} className="chk">
                <input
                  type="radio"
                  name="centerLayout"
                  checked={centerLayout === k}
                  onChange={() => setCenterLayout(k)}
                />
                {label}
              </label>
            ))}
          </div>
        </div>

        <div className="set-group">
          <div className="set-title">diff 展示</div>
          <div className="set-row set-col">
            <label className="chk">
              <input
                type="checkbox"
                checked={diffFlags.wordWrap}
                onChange={(e) => setFlag('wordWrap', e.target.checked)}
              />
              自动换行（超长行折行显示）
            </label>
            <label className="chk" title="git diff --ignore-all-space">
              <input
                type="checkbox"
                checked={diffFlags.ignoreWhitespace}
                onChange={(e) => setFlag('ignoreWhitespace', e.target.checked)}
              />
              忽略空白差异
            </label>
            <label className="chk" title="--ignore-cr-at-eol">
              <input
                type="checkbox"
                checked={diffFlags.ignoreEol}
                onChange={(e) => setFlag('ignoreEol', e.target.checked)}
              />
              忽略换行符差异（CRLF/LF）
            </label>
            <label className="chk">
              <input type="checkbox" checked={wordDiff} onChange={() => toggleWordDiff()} />
              行内差异高亮（词级加重）
            </label>
          </div>
        </div>

        <div className="set-group">
          <div className="set-title">环境</div>
          <div className="set-row set-env mono" title={git?.path}>
            {git?.found ? `${git.version}（${git.source}）` : '未找到 git'}
          </div>
        </div>

        <div className="set-hint">
          快捷键：Ctrl+P 快速切换 · Ctrl+K 提交 · Ctrl+O 打开仓库 · Ctrl+F diff 内搜索 · F5 刷新 ·
          F6/Shift+F6 差异块跳转 · Ctrl+Shift+L 深浅切换 · Ctrl+, 设置
        </div>
      </div>
    </div>
  );
}
