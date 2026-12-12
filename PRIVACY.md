# Privacy Policy

English | [简体中文](#隐私政策)

Last updated: 2026-11-30

Nightstand is a browser extension that runs entirely on your device. It has no account, no server, no analytics and makes no network requests. The developer receives no data from it, ever.

## What Nightstand handles, and where it stays

- **Your list**: the sites you protect, your bookmarks (URLs, titles and site icons) and the history of the protected sites (the URL, title and time of your last visit to each of their pages, kept for 90 days). It is encrypted with a key derived from your passphrase and stored in your browser's local extension storage. It is never synced or sent anywhere.
- **A match table** of salted SHA-256 hashes of the protected sites' host names and URLs, and of your title keywords (with each keyword's length), stored in the same local storage, so history can be cleaned while your list is locked.
- **Visits made while your list is locked.** When a tab settles on a page of a protected site (or a page whose title contains one of your title keywords), Nightstand encrypts its URL, title and time at once with a public key whose private half is inside your encrypted list, and sets it aside in local storage until you next unlock; then it is added to your list's history and removed. While locked, Nightstand can add to it but cannot read it; someone looking at your browser's extension storage can see how many visits are waiting, but not what they are. Incognito windows are never recorded.
- **Your browsing history and bookmarks.** Nightstand reads them only on your device, to find and delete the entries that belong to the sites you protect. When you start protecting a site, its entries from the last 90 days and its bookmarks are moved into your encrypted list first. Nothing is transmitted.
- **Your open tabs.** Nightstand reads the current tab's URL and title when you ask to add it, reads the URL and title of tabs showing a protected site to record the visit as described above, reads tab titles to check them against your title keywords, and finds the tabs of protected sites when you use the quick-close shortcut.
- **The address of each web page you open, if you turn covering on.** Covering saved sites is off by default. The first time you turn it on, Nightstand asks the browser for access to all websites; while covering is on, a small script runs in every http(s) page to check its address (and its title, for title keywords) against the match table, so a saved site can be covered and muted until you choose to show it. Turning covering off stops the script but keeps that access, so turning it back on doesn't ask again; you can remove it at any time on the extension's details page in your browser, which also turns covering off. Version 0.2.0 was given this access at install; if you update from it, the access stays granted the same way and can be removed the same way. It does not read the page's content (apart from its title, which it swaps for a neutral one while the page is covered and puts back afterwards), and it only tells Nightstand's background whether the page was shown or covered, together with the page's own address and title. Nothing is recorded or sent off your device.
- **Site icons** come from the browser's local icon cache, never from the network.
- **Quick Links** (the links shown while locked) and your settings, including whether to cover and mute saved sites, are stored in local extension storage.

Your passphrase and recovery code are not stored anywhere.

## What Nightstand doesn't do

- It doesn't send any data off your device, to the developer or to anyone else.
- It doesn't sell, share or transfer user data, and doesn't use it for any purpose other than the extension's single purpose described above.
- It doesn't use user data for advertising, or to determine creditworthiness or for lending purposes.

## Removing your data

Uninstalling Nightstand removes everything it stored. Backups you exported are files you control.

## Contact

Questions: open an issue at <https://github.com/lmk123/nightstand/issues>.

---

## 隐私政策

最后更新：2026-11-30

Nightstand 是一个完全在本机运行的浏览器扩展：没有账号、没有服务器、没有统计分析，也不发出任何网络请求。开发者不会从它那里收到任何数据。

### Nightstand 处理哪些数据，存在哪里

- **你的列表**：受保护的网站、你的书签（网址、标题和网站图标），以及受保护网站的历史记录（每个网页最后一次访问的网址、标题和时间，保留 90 天）。用由你的口令派生的密钥加密后，存在浏览器本地的扩展存储里，从不同步、从不上传。
- **匹配表**：受保护网站的主机名和网址，以及标题关键词（连同每个关键词的字数）加盐后的 SHA-256 哈希，存在同一个本地存储里，用于在列表锁定时照样清理浏览记录。
- **列表锁定时的访问记录**：标签页停在受保护网站的网页（或标题含你的标题关键词的网页）上时，Nightstand 立即用一把公钥加密它的网址、标题和时间（对应的私钥在你的加密列表里），暂存在本地存储里，下次解锁时并入列表的历史记录并删除暂存。锁定状态下 Nightstand 只能往里加、读不出来；翻看浏览器扩展存储的人能看到暂存了几条，看不到内容。无痕窗口不会记录。
- **浏览记录和书签**：只在本机读取，用来找出并删除属于受保护网站的条目。开始保护一个网站时，它最近 90 天的浏览记录和它的书签会先移进你的加密列表。不传输任何内容。
- **打开的标签页**：你要求添加当前页时读取它的网址和标题；读取停在受保护网站上的标签页的网址和标题，按上一条记录访问；读取标签页的标题，和你的标题关键词比对；使用快速收起快捷键时找出受保护网站的标签页。
- **你打开的每个网页的网址（仅在开启遮住时）**：遮住收藏的网站默认是关闭的。第一次开启时，Nightstand 会向浏览器申请访问所有网站的权限；开启期间，每个 http(s) 网页里都会运行一个小脚本，拿网址（以及标题，用于标题关键词）和匹配表比对，以便把收藏的网站先遮住、静音，等你选择显示。关闭遮住后脚本不再运行，但这项权限会保留，下次开启时不必再次确认；你可以随时在浏览器的扩展详情页撤销它，遮住也随之关闭。0.2.0 版本在安装时就获得了这项权限；从这个版本更新上来，这项权限同样保留，也可以同样撤销。它不读取网页内容（只有标题例外：遮住时换成中性标题，显示时还原），只告诉 Nightstand 的后台这个页面是已显示还是已遮住，连同网页自己的网址和标题。不记录，也不发出你的设备。
- **网站图标**：只读取浏览器本地的图标缓存，从不联网获取。
- **快捷链接**（锁定时显示的链接）和你的设置（包括是否遮住、静音收藏的网站）：存在本地扩展存储里。

你的口令和恢复码不保存在任何地方。

### Nightstand 不做什么

- 不把任何数据发出你的设备，无论是发给开发者还是其他任何人。
- 不出售、分享或转让用户数据，也不把它用于上述单一用途以外的任何目的。
- 不把用户数据用于广告，也不用于判断信用或借贷。

### 删除数据

卸载 Nightstand 会删除它存储的全部内容。你导出的备份文件由你自己保管。

### 联系方式

有问题请在 <https://github.com/lmk123/nightstand/issues> 提交 issue。
