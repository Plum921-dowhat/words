# 数据维护记录

## 2026-11-16 恢复 listing 与 COCA 词库的关联（精确恢复）

### 事故背景

本轮词库分页改造的删除测试中，单词 `listing` 的 `WordLibraryWord` 关联记录被删除且未事先记录 `order` 值。`Word` 行本身（词义、释义、音标）完整保留，未受影响。

### 恢复途径

利用生产服务器数据库未同步本轮改造、未执行过任何删除测试的条件，在生产库（服务器 `evilwords-postgres`，库 `evilwords`）中读取到原始关联记录：

- Word ID：`8e1d86f0-2c7d-43b3-9cf3-1db55d102947`
- library_id：`8d1e9e4f-cb5e-4e48-b2f3-ddbcba89a951`（COCA语料库）
- **原始 order：347**（精确值，非近似推算）

生产库仅为只读查询，未做任何修改。

### 恢复操作

1. 恢复前对本地全库做了 `pg_dump` 备份：`backups/evilwords-pre-listing-restore-20261116.sql`
2. 在本地库（容器 `evilwords-postgres`，库 `evilwords`）以事务执行插入：
   ```sql
   BEGIN;
   INSERT INTO "WordLibraryWord" (library_id, word_id, "order")
   VALUES ('8d1e9e4f-cb5e-4e48-b2f3-ddbcba89a951',
           '8e1d86f0-2c7d-43b3-9cf3-1db55d102947', 347);
   COMMIT;
   ```

### 恢复后验证（全部通过）

| 验证项 | 结果 |
| --- | --- |
| COCA 中 listing 恰好出现一次 | 1 条，order=347 |
| COCA 总数 | 5792，与生产一致 |
| 其他词库总数 | 六级 2163 / 四级 4531 / 托福 1520 / 考研 5528，均无变化 |
| `WordLibraryWord` 全表逐行校验和 | 本地与生产完全一致（无其他关联被误删） |
| listing 的 `Word` 行校验和 | 本地与生产一致（词义、释义未变化） |
| listing 相关学习记录 | 生词本/文章生词/复习日志/个人例句均为 0（与事故前一致，无记录丢失） |
| order=347 唯一性 | 该 order 在 COCA 中仅 1 行 |

### 结论

本次为**精确恢复**：order=347 来自生产库原始记录，不存在任何近似或推算成分。本地数据与生产数据在关联层面逐行一致。

### 遗留规约

- 执行任何删除测试前，必须先记录被删关联的 `order` 值（或对涉及的表做备份），避免同类事故。
- 恢复后 COCA 首屏序列（order 0-4：others / oh / according / true / republican）与原始顺序一致。
