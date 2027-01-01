import { useEffect, useState } from 'react';
import { useStore } from '../store';

/**
 * 提交历史的搜索框（历史窗口工具栏里）：按说明或按改动过的文件路径找提交。
 * 输入防抖 350ms，停下才真正打 git。
 */
export function LogSearch() {
  const logQuery = useStore((s) => s.logQuery);
  const setLogQuery = useStore((s) => s.setLogQuery);
  const clearLogQuery = useStore((s) => s.clearLogQuery);
  const [searchMode, setSearchMode] = useState<'message' | 'path'>('message');
  const [searchText, setSearchText] = useState('');

  useEffect(() => {
    const current = logQuery && logQuery.mode === searchMode ? logQuery.text : '';
    if (searchText.trim() === current) return;
    const t = setTimeout(() => setLogQuery(searchMode, searchText), 350);
    return () => clearTimeout(t);
  }, [searchText, searchMode, logQuery, setLogQuery]);

  const active = !!(searchText || logQuery);

  return (
    <div className="log-search">
      <select
        className="mini-select"
        value={searchMode}
        onChange={(e) => setSearchMode(e.target.value as 'message' | 'path')}
        title="搜索目标：提交说明，还是改动过的文件路径"
      >
        <option value="message">说明</option>
        <option value="path">文件</option>
      </select>
      <input
        value={searchText}
        onChange={(e) => setSearchText(e.target.value)}
        placeholder={searchMode === 'message' ? '搜提交说明…' : '搜文件路径…'}
        title="搜索提交（Ctrl+F 把光标放到这里）"
        spellCheck={false}
      />
      {active && (
        <button
          className="icon-btn"
          title="清除搜索"
          onClick={() => {
            setSearchText('');
            clearLogQuery();
          }}
        >
          ✕
        </button>
      )}
    </div>
  );
}
