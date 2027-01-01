import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { HistoryApp } from './app/HistoryApp';
import { windowKind } from './app/windows';
import { applyAppearance, loadAppearance } from './ui/appearance';
import './styles.css';
import './styles/workbench.css';
import './styles/history.css';

// 首帧之前就把字号/行高写进 CSS 变量，避免打开时先闪一下默认大小
applyAppearance(loadAppearance());

// 同一份代码服务两个窗口：主窗口（工作区）和历史窗口，按窗口标签分流
const el = document.getElementById('root');
if (!el) throw new Error('#root not found');

createRoot(el).render(
  <React.StrictMode>{windowKind() === 'history' ? <HistoryApp /> : <App />}</React.StrictMode>,
);
