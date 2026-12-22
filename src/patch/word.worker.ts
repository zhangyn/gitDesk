/// <reference lib="webworker" />
import { computeWordMaps, type WordMapRequest } from './wordWorker';

/** wordDiff Worker：把行内差异的 LCS 计算移出主线程（见 wordDiffAsync.ts） */
self.onmessage = (ev: MessageEvent<WordMapRequest>) => {
  const res = computeWordMaps(ev.data);
  self.postMessage(res);
};
