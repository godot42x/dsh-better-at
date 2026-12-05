# dsh-better-at

给 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 用的更好 `@` 文件补全。

DSH 自带的 `@file` 提供方会把任何含点号前缀段的路径（`.agent/skills/...`、`.github/...`、`.dsh/...`）从裸查询候选项里整条丢掉，且完全不认 `.gitignore`。本 bundle **照搬原版排名规则**，只换掉候选来源：

- 用 DSH 自带的 ripgrep 在 hidden / ignore / 排除开关下枚举工作区，**dot 目录可参与候选项，`.gitignore` 负责控噪**；
- 枚举出的路径用从 `dsh-file-reference-local` 原样搬来的 `WorkspaceFileSearch.rankCandidates` 排序（精确/前缀/子串/子序列打分、目录加成、确定性 tiebreak），所以 `@agents.md` 会先给当前目录的文件，再给其他目录，顺序与官方一致；
- 目录 drill、目录尾斜杠、排除规则、`maxResults` 截断和原版文件引用提示词段都不变；
- 两个开关都有配置界面。

例如开启隐藏路径后，`@visual-` 的首条候选是 `.agent/skills/visual-verification/`。

## 安装

```sh
dsh plugin --profile web add github:godot42x/dsh-better-at
```

bundle 的 patch 会按 id 禁用 `file-reference-local` 行并插入自己的行，不需要手改配置。如果装完是禁用状态，去 **Plugins** 启用。在 **Plugins → Better @ file completion → Configure** 里可以开关「包含 dot 文件与目录」和「遵循 .gitignore」，两者都即时生效、无需重启 Host。

要求 DSH `>=0.2.2-rc.5 <0.3.0-0`（patch 针对该版本的 `file-reference-local` 行布局），仅支持 web 平台。

## 行为

| 查询形态 | 数据来源 | 排名 |
| --- | --- | --- |
| 裸查询 `@query` | ripgrep 枚举（`--files`、`--hidden`、`--no-ignore`、`--glob=!...`）加推导出的祖先目录 | 原版 `rankCandidates` |
| 空 `@` 与目录范围 `@a/b/` | `ctx.workspaceFiles.list` 实时目录状态 | 原版 `rankCandidates` |

每个 agent 缓存一次有界枚举，`tool/result` 事件把它标记为陈旧（与原版索引一致）。会话首个裸查询承担枚举成本（5k 文件工作区约 0.5 s），之后按键在缓存集合上打分，只有几十毫秒。

## 配置

| 字段 | 默认 | 含义 |
| --- | --- | --- |
| `includeHiddenPaths` | `true` | 给 ripgrep 传 `--hidden` |
| `respectGitignore` | `true` | 应用 `.gitignore`、`.ignore`、`.git/info/exclude`、全局排除 |
| `maxResults` | `40` | 单次查询排序候选上限 |
| `maxEntries` | `50000` | 枚举路径与推导目录上限 |
| `excludedPaths` | 官方默认清单 | 作为 `--glob=!...` 传入的名字或根相对路径 |

关闭 `respectGitignore` 会把被忽略路径（含本地未跟踪产物）放回候选集；关闭 `includeHiddenPaths` 恢复原版"隐藏点号段"行为，排名不变。

非 git 且没有 `.gitignore` 的工作区，rg 仍会遵循 `.ignore` / `.rgignore`。想排掉 `temp_refs/` 这类草稿树，加一个 `.ignore` 即可，不必改插件配置。

## 验证

在独立 profile、DSH `0.2.2-rc.5` 下做过：

- 与官方提供方 19 条 query 差分：空/目录/drill/排除类完全一致；`@vsl` 子序列、`@.agent` 路径包含仍可用；`visual` 结果是官方的超集且无丢失；
- 4.1 万文件的非 git 工作区：`@agents.md` 先给根目录文件，再给其他目录的 `AGENTS.md`；
- 用含被忽略 `Derived/`、`Temp/` 根的工作区验证 gitignore：开关开启时无忽略路径泄漏；
- 两个开关分别经 `settings/mutate` 和 Plugins 界面验证即时生效，切换时枚举缓存会冷启动。

## 已知边界

- 依赖 Host 的 `subprocess` 提供方与打包 ripgrep；缺失时服务记 warning 并返回空候选（客户端只看到空菜单），原版内存索引没有这个依赖。
- 安装版自带包（`@deepseek-ai/schemastery`、`@deepseek-ai/dsh-util-ripgrep`）从安装锚点加载：优先 `$DSH_INSTALL_DIR`，否则 `process.argv[1]`（dsh CLI 入口）。`$DSH_INSTALL_DIR` 是 DSH 给子进程设的，启动 web 的进程不一定有。
- 会话首个裸查询承担 ripgrep 枚举成本，之后按键走缓存；`maxEntries` 限定枚举规模。

## 许可

MIT
