---
paths:
  - "src/manifest.json"
  - "store/README.md"
---

- `tabs` 必需，不能换成 `activeTab` 或可选权限：快速关闭快捷键要读所有标签页的网址，而按快捷键时不能弹授权框。
- `bookmarks` 必需而非可选：保护新网站会把它的书签移进保险箱再删除，而 Chrome 的权限弹窗会在保存中途关掉 popup。
- manifest 里的 `chromium:permissions` 会在 Chromium 上替换掉普通列表，两份列表要保持同步（`favicon` 仅 Chromium）。
- `optional_host_permissions` 不能改成按站点申请：那样会把受保护的域名列在扩展详情页的“网站访问权限”里。
- 网页脚本不能写回 manifest 的 `content_scripts`：那样它的匹配范围会变成安装时就授予的必需权限。
- 给商店的英文说明在 `apps/extension/store/README.md`，改权限时两处一起改。
