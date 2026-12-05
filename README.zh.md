# dsh-better-at

给 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 用的更好 `@` 文件补全。

DSH 自带的 `@file` 提供方会把任何含点号前缀段的路径（`.agent/skills/...`、`.github/...`、`.dsh/...`）从裸查询候选项里整条丢掉，完全不认 `.gitignore`，排名也只是简单子序列打分。本 bundle 替换它的 `ctx.fileReferences` 服务：

- 用 DSH 自带的 ripgrep 在 hidden / ignore / 排除开关下枚举工作区，**dot 目录可参与候选项，`.gitignore` 负责控噪**；
- 用改进版 **fzf-v2 / nucleo** Smith-Waterman 打分（仿射 gap、词边界、camelCase、连续块、首字符加权）对全量路径排序，保留子序列与路径包含的模糊发现能力；
- 保留目录 drill、目录尾斜杠、排除规则、`maxResults` 截断和原版文件引用提示词段；
- 两个开关都有配置界面。

例如开启隐藏路径后，`@visual-` 的首条候选是 `.agent/skills/visual-verification/`。

## 安装

```sh
dsh plugin --profile web add github:godot42x/dsh-better-at
```

bundle 的 patch 会按 id 禁用 `file-reference-local` 行并插入自己的行，不需要手改配置。如果装完是禁用状态，去 **Plugins** 启用。在 **Plugins → Better @ file completion → Configure** 里可以开关「包含 dot 文件与目录」和「遵循 .gitignore」，两者都即时生效、无需重启 Host。

要求 DSH `>=0.2.2-rc.5 <0.3.0-0`（patch 针对该版本的 `file-reference-local` 行布局），仅支持 web 平台。

## 行为

| 查询形态 | 数据来源 |
| --- | --- |
| 裸查询 `@query` | ripgrep 枚举（`--files`、`--hidden`、`--no-ignore`、`--glob=!...`）加推导出的祖先目录，再跑 fzf 式打分 |
| 空 `@` 与目录范围 `@a/b/` | `ctx.workspaceFiles.list` 实时目录状态，沿用原版隐藏项与排除规则 |

每个 agent 缓存一次有界枚举，`tool/result` 事件把它标记为陈旧（与原版索引一致）。会话首个裸查询承担枚举成本（5k 文件工作区约 0.5 s），之后按键在缓存集合上打分，只有几十毫秒。

## 配置

| 字段 | 默认 | 含义 |
| --- | --- | --- |
| `includeHiddenPaths` | `true` | 给 ripgrep 传 `--hidden` |
| `respectGitignore` | `true` | 应用 `.gitignore`、`.ignore`、`.git/info/exclude`、全局排除 |
| `maxResults` | `40` | 单次查询排序候选上限 |
| `maxEntries` | `50000` | 枚举路径与推导目录上限 |
| `excludedPaths` | 官方默认清单 | 作为 `--glob=!...` 传入的名字或根相对路径 |

## 验证

在独立 profile、DSH `0.2.2-rc.5` 下做过：

- 与官方提供方 19 条 query 差分：空/目录/drill/排除类完全一致；`@vsl`（子序列）与 `@.agent`（路径包含）候选集合与官方索引一致；`visual` 结果是官方的超集且无丢失；
- 用含被忽略 `Derived/`、`Temp/` 根的工作区验证 gitignore：开关开启时无忽略路径泄漏；
- 两个开关分别经 `settings/mutate` 和 Plugins 界面验证即时生效，切换时枚举缓存会冷启动。

## 已知边界

- 依赖 Host 的 `subprocess` 提供方与打包 ripgrep；缺失时服务记 warning 并返回空候选（客户端只看到空菜单），原版内存索引没有这个依赖。
- 安装版自带包（`@deepseek-ai/schemastery`、`@deepseek-ai/dsh-util-ripgrep`）从安装锚点加载：优先 `$DSH_INSTALL_DIR`，否则 `process.argv[1]`（dsh CLI 入口）。`$DSH_INSTALL_DIR` 是 DSH 给子进程设的，启动 web 的进程不一定有。
- 打分按 fzf 的 `path` scheme 作用于完整工作区相对路径，另加 basename 精确/前缀加权与目录小加成。结果是官方可见候选的超集，顺序不完全相同。

## 许可

MIT
