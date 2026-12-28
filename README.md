# 关系记忆插件 · dsh-workspace-memory

> 给 DSH 加一层记在会话外面的关系记忆：一条一事，归到你自己填的跟随对象名下，按工作区隔离。
> **记得越多，窗口一点不涨。**

DSH 的 append-only 日志本来就存着每一句话，缺的不是仓库，是**够得着**——上下文窗口有限，一压缩，细节就被摘要换走。

这个插件不碰日志、不改 surface，只在旁边加一层独立的可编辑表格：正在聊的模型当场决定什么值得记，用户事后在设置页翻、改、归档。表格数据本身不进上下文，常驻的只有一个几百 token 的「书架」，挂在每轮请求的末尾。

## 适配

在 DSH 0.2.x（0.2.0-rc.2）真内核上验证过。依赖 `@deepseek-ai/dsh-workspace`、`dsh-session`、`dsh-tools`、`dsh-llm` 与 Cordis，版本见 `package.json` 的 `peerDependencies`。

## 安装

**纯文件安装（整合包 / rc.2）**

1. 把本仓库放进 `<profile>/node_modules/dsh-workspace-memory/`（profile 位于 `<DSH_HOME>/profiles/<profile名>/`）。
2. 在该 profile 的 `cordis.patch.yml` 的 `- insert` 段加：

```yaml
- insert:
    - id: workspace-memory
      name: dsh-workspace-memory
      config:
        enabled: true
        shelfEnabled: true
        shelfMaxItems: 40
```

3. 重启 DSH。启动日志出现 `[workspace-memory] 已注册 4 工具 + 书架 + 压缩锚`，设置页出现管理卡片；启动自检写在 `<DSH_HOME>/workspace-memory/boot.json`，可用来区分「配置层有」和「插件真加载了」。

**官方插件命令（0.2.1-rc.3 桌面端）**

```
dsh plugin --profile <profile名> add <本地目录或 github:用户/仓库>
```

插件自带 `cordis.patch.yml`，`package.json` 的 `dsh.bundle.patch` 指向它。

## 怎么用

打开设置页卡片：先选**工作区**，再新增或切换**跟随对象**（名字由你手填，一个工作区可有多个）。切一个对象，书架、检索、工具、条目一览整套换掉，别的对象一律不可见。

| 工具 | 作用 |
|---|---|
| `memory_query` | 按关键词 / 日期 / 类别 / 状态检索，返回 top N 的标题 + 关联词 + 片段 + 来源序号，**不返回全文** |
| `memory_write` | 记一条，一条一事；标题十几个字说清谁 / 什么事 / 什么状态 |
| `memory_edit` | 改一条，旧值进 `history` |
| `memory_archive` | 销账：悬着 → 已归档 |

**没有删除工具。** 归档即状态流转，条目不删、可翻、可恢复。类别固定 `称呼 / 约定 / 未了结`。

三层粒度：**书架常驻**（头部显式写 `工作区 › 跟随对象`，下接日期｜标题｜状态一行流）→ `query` 拿 top N → 按 id / seq 取全文。当前会话切换时，作用域自动对齐到新会话所属工作区，避免把新会话的内容写进旧区。书架由 `agent/pre-step` 往 `decision.messages` 末尾追加，空书架不注入；写一条只让热尾块失效，前面几十万 token 的历史前缀照旧命中 prompt cache。

`/compact` 时，`compaction/summary` 的 `shadowedSeqs` 会增量并入一份工作区级只读索引，作为「记「事」」的压缩锚；不 append 任何事件。

## 设计边界

- 不碰 append-only 会话日志、不改 surface、不改原始事件
- 不做自动提取、不做消化会、不做事前弹窗
- **不记情绪、不给人下人设判断**；只记可核验的事和话
- 归属、日期、来源序号、条目 id 全由插件生成，模型传参不采信；角色卡不承担「这是谁的记忆」
- 不做跨会话 / 跨工作区范围档、不做「共享」开关、不做按角色过滤
- 设置页可切到注册表里任意工作区，四工具与书架**跟随当前选中的工作区**；`sessionWorkspace` 只作「当前会话本来属于哪」的参考显示

## 数据在哪

```
<DSH_HOME>/workspace-memory/workspaces/<sha256(workspaceId)[:16]>/
  ├─ meta.json      targets[] / activeTargetId
  └─ entries.json   entries[]（带 targetId）/ shadowIndex[]
```

`temp + rename` 原子写，不混进官方日志、surface 或其他插件数据。对象用稳定 id，改名不动条目；旧版数据自动归到 `default` 对象，升级不丢。条目的 `date` 按**宿主本地时区**生成 `YYYY-MM-DD`（不是 UTC 日，避免东八区 00:00–08:00 写入被记成前一天）；已落盘的历史条目不迁移。

设置页 API 前缀 `/api/workspace-memory`，自带 loopback 与 Host / Origin / Referer 校验；客户端可传 `workspaceId`，但只认 `workspaceRegistry.list()` 里已存在的 id，且只在管理面生效。

## 开发

```
npm test
```

四层测试：`test-store.mjs`（隔离 / 一条一事 / 多对象 / 归档 / 书架 / 压缩锚）、`test-api.mjs`（fence / 越权 / 工作区切换 / 表格）、`test-runtime.mjs`（临时放进 0.2.0-rc.2 安装层真 import + apply，验挂点与工具）、`test-client.mjs`（bundle stub 渲染）。

| 文件 | 职责 |
|---|---|
| `store.js` | 纯 Node 存储层：对象、条目、查询、编辑、归档、书架、压缩锚 |
| `index.js` | Cordis 插件：四工具、书架注入、压缩锚、工作区解析、启动自检 |
| `settings.js` | 设置页 host API + trust fence + 双作用域 |
| `client.js` | 设置页 `settings.section` 卡片（ModuleLoader bundle，无构建） |

## 从旧版升级

无需重装、不用动 profile 的 `cordis.patch.yml`、工作区登记或已有记忆，替换文件后重启 DSH 即可。

- **从 0.3.1 升 0.3.2**：替换 `index.js`、`settings.js`、`client.js`、`store.js`、`package.json`、`README.md`（`test-runtime.mjs` 一并同步）。
- **从 0.3.0 升 0.3.2**：同样替换上面这些；`store.js` 另含 `date` 时区修复（改为宿主本地日期，历史条目不迁移，关键词与全文检索不受影响）。
- 最省事：直接用本目录整体覆盖 `<profile>/node_modules/dsh-workspace-memory/`。
