import { useEffect, useState } from 'react';

/**
 * busy 提示防闪：busy 短于 delayMs 时干脆不显示（比如 mutate 尾部那次
 * 「刷新…」通常只有几百毫秒，胶囊闪一下反而像 bug）。
 * 长操作（提交钩子/变基/网络）超过延迟后才出现，用户能感知。
 */
export function useDelayedBusy(busy: string | null, delayMs = 150): string | null {
  const [shown, setShown] = useState<string | null>(null);
  useEffect(() => {
    if (!busy) {
      setShown(null);
      return;
    }
    const t = window.setTimeout(() => setShown(busy), delayMs);
    return () => window.clearTimeout(t);
  }, [busy, delayMs]);
  return shown;
}
