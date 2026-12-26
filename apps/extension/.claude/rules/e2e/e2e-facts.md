---
paths:
  - "e2e/**"
  - "vitest.e2e.config.ts"
  - "_locales/zh_CN/messages.json"
---

- 界面操作按 zh_CN 文案找按钮（`clickText`）：改了 zh_CN 文案，e2e 要一起改。
- Firefox 驱动不了 popup，popup 里的 Firefox 分支（粘贴式备份导入）要用 `pnpm dev:firefox` 手动过。
- 模拟扩展更新用 `browser.installExtension(同一目录)`（先改目录里 manifest 的 `version`）：`onInstalled` 收到 `update`。别用 `chrome.runtime.reload()`，puppeteer 加载的扩展这样会被卸掉、不再加载。
