---
paths:
  - "src/manifest.json"
  - "store/README.md"
  - "src/background/page-script.ts"
  - "src/platform/page-access.ts"
---

权限：`storage`、`history`、`tabs`（必需，不能换成 `activeTab` 或可选权限：快速关闭快捷键要读所有标签页的网址才能找出受保护网站的标签页，而按快捷键时不能弹授权框；后台记历史也要读受保护标签页的网址和标题）、`alarms`、`bookmarks`（必需而非可选：保护新网站会把它的书签移进保险箱再删除，而 Chrome 的权限弹窗会在保存中途关掉 popup）、`scripting`（注册网页脚本；开启遮罩时和遮罩开着时更新扩展后，也用它把同一个脚本注入已打开的标签页，标签页从往返缓存回到受保护网页时也补注入），以及仅 Chromium 的 `favicon`（manifest 里的 `chromium:permissions` 会在那边替换掉普通列表，所以两份列表要保持同步）。

遮罩的网页脚本匹配所有 `http://*/*`、`https://*/*`，这两项是 `optional_host_permissions`，用户第一次打开遮罩（增强模式）时整块申请，之后关掉也不撤销（常开常关不该每次弹框）；不能改成按站点申请：事先不知道用户收藏哪些网站，而按站点申请会把受保护的域名列在扩展详情页的“网站访问权限”里。网页脚本也不能写回 manifest 的 `content_scripts`（那样它的匹配范围会变成安装时就授予的必需权限），由后台动态注册（`src/background/page-script.ts`）。给商店的英文说明在 `apps/extension/store/README.md`，改权限时两处一起改。
