# apps/extension

- 运行时用 `src/lib/browser.ts` 里的 `isChromiumLike` / `isFirefoxLike` 分支（判断 Chromium 时绝不用 `!isFirefoxLike`），Firefox 专有的 API 用 `firefoxBrowser()`。
- `scripts/` 和 `pages/` 是 Extension.js 的特殊目录（里面每个文件都会成为入口），所以 Node 辅助脚本放在 `tools/`。
