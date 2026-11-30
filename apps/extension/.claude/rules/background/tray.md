---
paths:
  - "src/background/recorder.ts"
  - "src/background/index.ts"
  - "src/popup/session.ts"
  - "src/platform/storage.ts"
  - "src/platform/messages.ts"
---

**`tray` 只有后台写，popup 只读。** 后台用 `stamp` 里的公钥加密访问记录后追加，绝不解密，也拿不到私钥；popup 解锁时读出、合并进历史并提交，然后发 `drained` 消息让后台按 id 删掉，自己从不写 `tray`——`storage` 没有事务，两边都读改写就会丢掉后台刚追加的记录。`drained` 消息可能没送到，同一批记录下次解锁还在托盘里：解锁时经 `mergeTrayRecords` 合并，它用载荷里的 `trayMerged`（上次合并过的记录 id）跳过它们，否则用户在这期间删掉的历史会被加回来；`mergeVisits` 本身也要保持幂等。`stamp` 只能在私钥已经提交进加密载荷之后写，否则后台会用一把保险箱里没有的公钥加密。
