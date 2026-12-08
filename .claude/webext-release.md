# 扩展发布配置

`/webext:release` 按这里的信息发布。路径都相对仓库根目录。

## 仓库

- 版本号所在文件：`apps/extension/src/manifest.json`、`apps/extension/package.json`、`packages/core/package.json`（`git grep` 还会列出 `packages/core/test/fixtures/` 里备份格式的 version 字段，值是 1，不改）
- 发版提交：直接推到 `main`（`origin`），不开 PR
- 提交信息：`chore: release X.Y.Z`；tag：`vX.Y.Z`，tag 说明：`Nightstand X.Y.Z`
- 检查命令：`pnpm lint && pnpm type-check && pnpm test`；要放后台跑的：`pnpm test:e2e`（约 2 分钟）
- 打包命令：`pnpm run store`（构建、打 zip，再驱动本机 Chrome 生成商店截图和宣传图）
  - 给 Chrome 的 zip：`apps/extension/dist/nightstand-X.Y.Z-chromium.zip`
  - 商店图片输出目录：`apps/extension/dist/store`（每次打包前先删掉）
  - 截图张数由 `apps/extension/store/copy.ts` 的 `shots` 决定，要保持在 5 张以内
- 其他浏览器的包（只作为 release 附件）：`pnpm --filter @nightstand/extension run build:firefox --zip` → `apps/extension/dist/nightstand-X.Y.Z-firefox.zip`
- GitHub release：标题 `Nightstand X.Y.Z`；建 release 时附 chromium zip 和 firefox zip，商店签名的 crx 在提交审核、下载后再附上
  - 说明的格式：英文在前、中文在后，用 `---` 分隔；英文分 New / Fixes / Install，中文分 新功能 / 修复 / 安装；格式和措辞参考 v0.5.1
  - 每次都写一句更新会不会请求新权限（“Updating from <上一个版本> asks for no new permission.” / “从 <上一个版本> 更新不会请求新权限。”，写的是上一个版本号，例如 0.5.1 里写 0.5.0）；请求新权限的，说明为什么需要，参考 v0.2.0
  - 安装一节除了商店链接，还写从源码构建：英文链到 README 的 Development 一节，中文链到 `README.zh-CN.md` 的「开发」一节
- 商店签名的 crx：`apps/extension/dist/nightstand-X.Y.Z-chromewebstore.crx`
- chrome-devtools MCP 的 `filePath`（snapshot、下载 crx 用的临时 json）：写在 `apps/extension/dist/` 下，用完删掉

## Chrome 网上应用店

- Chrome profile 目录：`$HOME/.cache/nightstand-cws-chrome`
- 发布者 ID：`e3868466-425c-4e08-bba0-3f6e023f56d9`
- 商品 ID：`eecdbcolgdacjpmmbcdankdmeihmfbhd`
- 审核通过后：自动发布（后台默认）

### 商品详情

| 语言（后台下拉框里的名称） | 说明文件 | 截图目录 |
| --- | --- | --- |
| 英语 – en（截图放全球通用） | `apps/extension/store/description.en.txt` | `apps/extension/dist/store/en/` |
| 中文（中国） – zh-CN | `apps/extension/store/description.zh_CN.txt` | `apps/extension/dist/store/zh_CN/` |
| 中文（台湾） – zh-TW | `apps/extension/store/description.zh_TW.txt` | `apps/extension/dist/store/zh_TW/` |
| 日语 – ja | `apps/extension/store/description.ja.txt` | `apps/extension/dist/store/ja/` |

- 截图目录里只按编号上传 `screenshot-<n>-<名称>.png`；同目录的 `promo-*.png` 是宣传图块，不是截图
- 宣传图块：`apps/extension/dist/store/en/promo-small-440x280.png`、`apps/extension/dist/store/en/promo-marquee-1400x560.png`；只有图上的文案或伪装界面变了才需要换

### 隐私权

- 答案在：`apps/extension/store/README.md` 的「隐私权（Privacy practices）」一节，用英文填写
- 主机权限理由：主机权限是可选的（`optional_host_permissions`），后台目前没有这一栏，没有就跳过
- 深入审核：manifest 的 `optional_host_permissions` 里有所有网站（`http://*/*`、`https://*/*`），用户开启遮罩时才申请。遮罩功能本来就需要这个权限，弹出深入审核的提示是预期的，直接提请审核
