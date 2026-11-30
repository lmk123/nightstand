---
paths:
  - "src/background/recorder.ts"
  - "src/background/index.ts"
  - "src/popup/session.ts"
  - "src/platform/storage.ts"
  - "src/platform/messages.ts"
---

**`tray` 只有后台写，popup 只读。** 后台用 `stamp` 里的公钥加密访问记录后追加，绝不解密，也拿不到私钥；popup 解锁时读出、合并进历史并提交，然后发 `drained` 消息让后台按 id 删掉，自己从不写 `tray`——`storage` 没有事务，两边都读改写就会丢掉后台刚追加的记录。合并（`mergeVisits`）必须保持幂等：`drained` 消息可能没送到，同一批记录下次解锁会再合并一次。`stamp` 只能在私钥已经提交进加密载荷之后写，否则后台会用一把保险箱里没有的公钥加密。
