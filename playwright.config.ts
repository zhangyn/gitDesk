import { defineConfig } from '@playwright/test';

/**
 * 界面层端到端测试：真实界面 + 真实 git，只是把 Tauri 换成了桥接替身（e2e/bridge.ts）。
 *
 *   npm run e2e                      跑全部用例
 *   npx playwright test -g "大 diff"  只跑名字匹配的用例
 *
 * 第一次用要先装浏览器：npx playwright install chromium
 * （官方 CDN 连不上时走镜像：PLAYWRIGHT_DOWNLOAD_HOST=https://npmmirror.com/mirrors/playwright）
 *
 * 跑的是生产构建（npm run build + vite preview），和打包出去的一致。
 * 串行执行：桥接服务里的文件监听是「一个应用一份」，并行会互相串。
 */
export default defineConfig({
  testDir: './e2e',
  testMatch: /.*\.spec\.ts$/,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:4173',
    viewport: { width: 1400, height: 900 },
    locale: 'zh-CN',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'npm run build && npm run preview -- --port 4173 --strictPort',
    url: 'http://localhost:4173',
    reuseExistingServer: true,
    timeout: 180_000,
  },
});
