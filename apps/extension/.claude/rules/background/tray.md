---
paths:
  - "src/background/recorder.ts"
  - "src/background/index.ts"
  - "src/popup/session.ts"
  - "src/platform/storage.ts"
  - "src/platform/messages.ts"
---

**`tray` 只有后台写，popup 只读。** 后台用 `stamp` 里的公钥加密访问记录后追加，绝不解密，也拿不到私钥；popup 解锁时读出、合并进历史并提交，然后发 `drained` 消息让后台按 id 删掉，自己从不写 `tray`——`storage` 没有事务，两边都读改写就会丢掉后台刚追加的记录。`drained` 消息可能没送到，同一批记录下次解锁还在托盘里：解锁时经 `mergeTrayRecords` 合并，它用载荷里的 `trayMerged`（上次合并过的记录 id）跳过它们，否则用户在这期间删掉的历史会被加回来；`mergeVisits` 本身也要保持幂等。解锁期间也可能有新记录加进托盘：删除历史时，popup 用 `dropTrayVisits` 让后台删掉托盘里对应的记录；删除规则不用这样做，因为合并时会跳过没有规则覆盖的记录。`stamp` 只能在私钥已经提交进加密载荷之后写，否则后台会用一把保险箱里没有的公钥加密。托盘分页存（`tray` 是页号列表，每页在 `tray.<n>`，见 core `tray-pages.ts`），追加只写最后一页：`storage.onChanged` 会把新旧整份值发给每个标签页里的遮罩脚本，不要改回整个数组重写。`catchUpOnUnlock` 一旦提交，后面的步骤（`drained`、`stamp`、`syncIndex`）失败也要返回已提交的会话：退回提交前的会话，下一次编辑就会把保险箱写回不含已合并记录或不含私钥的版本。
