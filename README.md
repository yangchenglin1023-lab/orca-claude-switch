# Unofficial Model Config Switch for Claude Code

在 Orca 里叫“模型配置切换（非官方）”。在 Orca 右侧边栏里，批量切换**本机**和**多台 SSH 服务器**上 Claude Code 的模型配置（`~/.claude/settings.json` 与 `~/.claude.json` 里的 Base URL、模型、API Key）：模板管理、并行切换、变更预览、自动备份、一键回滚。

> **非官方第三方工具。** 本插件与 Anthropic 无关，未获其认可或背书；Claude Code 是 Anthropic 的产品名称。
> Unofficial third-party tool; not affiliated with or endorsed by Anthropic.

这是独立版 ClaudeRemoteSwitch（一个 Windows 桌面程序）的 Orca 插件实现，两者互不影响；插件的配置和密钥由插件自己保管，可以从独立版一键导入。

## English

Switch the Claude Code model configuration (`~/.claude/settings.json` and `~/.claude.json`: Base URL, model, API key) on this computer and on many SSH servers at once, from a panel in Orca's right sidebar.

- **Templates**: name, Base URL, model, credential type, API key (kept in Orca's encrypted secret store) and the full settings JSON.
- **Switch**: tick the nodes, preview what changes on each, run in parallel, cancel any time. Every write is backed up first and can be rolled back.
- **Safe by default**: a node's own `hooks`, `statusLine` and `modelSettings` are never replaced unless you ask for it. API keys never appear in logs, in the UI or on a command line.
- **Shows what each node is on now**: the overview has a distribution bar (how the nodes split between templates) and a list grouped by template; after a switch the list is read again, and templates that differ only by their key (two accounts at one provider) are told apart by a digest of the key on the node. The key itself never leaves the node.
- **Quick switch**: from a group or a single node in the overview, pick a template and go straight to the preview.
- **Holding shelf**: a template that is not paid for this month is shelved with one click — kept with its key, offered nowhere a switch starts, and back in use with another click.
- **Says what Orca's chat will run**: Orca starts a chat with a name (Opus, Sonnet, Haiku) and the node's settings turn that into a model, so each template states its chat default (the Opus name), the editor warns when it is missing, and the node detail and the preview show what each name resolves to.
- **Optional check**: after a switch, ask each provider with one tiny request whether the key and the model are accepted.
- **Linked to Orca**: servers that have projects in Orca but are not nodes yet are offered as candidates.

**Requirements**: Orca 1.4.291 or newer, on Windows (the only platform it has been tested on); passwordless SSH to the servers (`~/.ssh/config`, default keys or an agent); `python3` or `python` on each server.

**Install**: `orca plugin install <owner>/<repo>`, and approve the access it lists. To try a local folder: `orca plugin dev load <dir>`. In Orca the plugin is called "Unofficial Model Config Switch for Claude Code" and its panel "模型配置切换（非官方）".

**Use**: open the panel from the status bar ("模型配置切换") or with `orca plugin open <plugin-key>`. Add nodes (or import them from the standalone app) under 节点 / 设置, create a template under 模板, then switch under 切换.

**What happens on a server**: the plugin pipes a small Python script over `ssh`; it backs up, merges and atomically writes the two files. Nothing is installed on the servers, and the plugin makes no other network connections.

The interface is in Chinese; the rest of this README is the Chinese documentation. License: MIT.

## 快速开始

1. **加载插件**（开发目录方式，已加载则跳过）：

   ```sh
   cd orca-claude-switch
   orca plugin dev load .            # 首次会打印需要的权限和 --approve 命令
   ```

   也可以在 Orca 的 设置 → 插件 → Development folders… 里添加本目录。

2. **打开面板**：点底部状态栏的 “模型配置切换”，或运行命令 `orca plugin open local.claude-switch`（发布版是 `<所有者>.claude-switch`）。

3. **导入现有配置**：设置 → 从 ClaudeRemoteSwitch 导入 → 检查现有配置 → 导入（可勾选“同时迁移 API Key”）。

4. **切换**：切换 → 选模板、勾节点 → 切换到 … → 看一遍变更预览 → 确认切换。进度和每台的结果显示在下方，状态栏同步显示进度。也可以在总览里点某一组或某一行的“切换 / ⚡”，选好模板后直接进入预览。

键盘快捷键：`1`–`6` 切换页签，`/` 搜索，`R` 刷新，`?` 显示全部快捷键。

## 六个页签

| 页签 | 内容 |
| --- | --- |
| 总览 | 顶部的“模型分布”一条分段条看出所有节点分别在哪个模板上（点图例或某一段只看那一类）；四块数字可以当筛选用；搜索框按节点、模型、模板过滤。下方节点按所在模板分组，读取失败和无配置的排在最前；点一行展开全部配置（模型、Opus / Sonnet / Haiku 三个档位各指向哪个模型、Base URL、凭据类型、密钥是否已批准……）；组头的“切换”和每行的 ⚡ 可以直接选模板并进入变更预览 |
| 切换 | 选模板（每张卡片写着这个账号的对话页默认模型）、勾节点（可“全选 / 清空 / 不在 X 上 / 在 X 上”，已在所选模板上的节点标“已在此”）、选择下面四个选项；确认时先显示每台会变什么；可取消；下方是最近切换记录。切换进行时，底部按钮变成进度条和“取消” |
| 节点 | 新增 / 编辑 / 删除节点，保存并测试；从 `~/.ssh/config` 或 Orca 自己的 SSH 主机批量添加 |
| 模板 | 新建、编辑、另存、删除模板；常用字段（Base URL、模型、对话页默认模型与 Sonnet / Haiku 档、密钥类型）与完整 settings JSON 双向同步；没填对话页默认模型时提醒；从节点导入；导出不含密钥的 JSON；不用的模板放进“暂存夹”，随时恢复使用 |
| 备份 | 列出某台节点的时间戳备份，选一份恢复（恢复前会再备份一次当前文件） |
| 设置 | 默认是否保留其他设置、并行数、单节点超时；从独立版导入 |

### 列表里显示的是什么

- 切换完成后，被切换的节点会自动重新读取，列表里就是它们现在的配置（行会亮一下）；顶部的“上次检测”也会跟着更新。切换页以外的其他页签，底部会停靠一条任务栏显示进度和结果。
- 节点名旁的标签是它正在使用的模板：Base URL、模型和密钥都对得上才算“在这个模板上”。只差模型或只差密钥时，标签会写明“（模型不同）”或“（密钥不同）”。
- 两个模板只有密钥不同时（同一个供应商的两个账号），节点会返回密钥的摘要（单向哈希，无法还原），插件用它区分；密钥本身不离开节点，摘要也不会传到界面。
- 显示的模型是实际生效的那个：配置里同时有 `ANTHROPIC_MODEL` 和 `model` 时，Claude Code 以前者为准。

### Orca 的对话页会用哪个模型

Orca 启动一个对话时，传给 Claude Code 的是一个**档位名**（本机的对话是 `--model=opus`，服务器上的项目多是 `--model=sonnet`），或者是你在 Orca 的模型选择里点过的**具体模型名**；从没选过时什么都不传。Claude Code 再按节点上的 `settings.json` 把它换成模型：

| 对话页拿到的是 | 用的是 settings.json 里的 |
| --- | --- |
| `opus` | `env.ANTHROPIC_DEFAULT_OPUS_MODEL`（**Opus 档**） |
| `sonnet` | `env.ANTHROPIC_DEFAULT_SONNET_MODEL`（**Sonnet 档**） |
| `haiku` | `env.ANTHROPIC_DEFAULT_HAIKU_MODEL`（**Haiku 档**） |
| 一个具体模型名 | 就是它，不再替换 |
| 什么都没有 | `env.ANTHROPIC_MODEL`，没有则顶层的 `model`；都没有时是 Claude Code 的内置默认，接了第三方账号就是 Opus 档 |

- Orca 的模型选择里标“默认”的是 **Opus 档**，因为 Claude Code 的“默认（推荐）”就是它。所以插件把每个账号的“对话页默认模型”定为 Opus 档。
- 切换账号后**重载对话页**：用 Opus / Sonnet 的对话会自动换成新账号里同名档位的模型。之前手动选过具体模型名（比如 `glm-5.4[1m]`）的对话会提示“模型不可用”，要在它的模型选择里重选一次；改选 Opus 或 Sonnet，以后切换账号就不用再选。
- 已经打开的对话会一直用启动时的模型名，切换后要重载 Orca 窗口或重开对话才会换。
- 插件因此把三个档位当作模板的一等字段：模板页能填“对话页默认模型（Opus 档）”和 Sonnet / Haiku 档，没填 Opus 档会提醒；节点详情、变更预览和切换完成后的提示都会写出每个档位指向哪个模型。

### 暂存夹

有些账号这个月不续了：这样的模板不必删。在“模板”页点一行右边的暂存图标，它就进了页面下方的“暂存夹”。

- 暂存的模板**不出现在切换页和快捷切换里**，也不能切换到它；配置和密钥都保留。
- 已经在它上面的节点不受影响，仍被认作在这个模板上。总览的分布条和图例会用虚线标出“暂存”，排在在用的模板前面，提醒这些节点还挂着一个不用的账号；这样的模板一行都没有时，图例里也不出现。
- “暂存夹”默认折叠，点标题展开；每一行点“恢复使用”就回到切换页。编辑或改名不会让它离开暂存夹，只有“恢复使用”会；“另存为新模板”存出的新模板直接是在用的。
- 展开暂存夹后点一行可以编辑它（比如续费后换一把新密钥），编辑框顶部也有“恢复使用”。

### 切换页的四个选项

- **保留节点上的其他设置**（默认开）：只替换模型、Base URL、凭据等受管字段；关闭则用模板完整覆盖 `settings.json`。
- **同时应用模板里的 hooks、statusLine、modelSettings**（默认关，模板里有这些时才出现）：默认不应用，节点保留自己的 hooks、状态栏和模型设置；勾选后模板里的这些会整块覆盖节点上的同名设置。变更预览里会写明"将覆盖"还是"不应用"。
- **切换后验证配置可用**（默认关）：每台切换成功后，向供应商发一次最小请求，确认密钥和模型可用（消耗极少的额度）。验证不通过不会撤销切换，只在结果里标出。
- **在 .claude.json 里批准新密钥、跳过引导**（默认关）：关闭时切换**不改写**节点的 `.claude.json`，Claude Code 第一次使用新密钥时按自己的流程询问；打开后切换会标记已完成引导，并把密钥末 20 位加入已批准列表，Claude Code 不再询问。变更预览里会写明 `.claude.json` 是"不修改"还是"将写入"。

## 和左侧项目栏的联动

插件会找出**Orca 里有项目、但还不是节点**的服务器，在面板顶部显示“发现 N 台新服务器”（可折叠），确认后才成为节点，“忽略”则以后不再提示。

- 左侧栏里那些远程项目放在配对的 Orca 服务器上，插件会逐台询问它们有哪些项目（`orca project setups --environment …`），所以新建的项目不需要在插件里再配置一遍。
- 插件在三种时候检查：面板打开时、Orca 新建工作区时、每 2 分钟一次。
- 服务器不在 `~/.ssh/config` 里时会有标记，按钮变成“填写地址”：点它不会建节点，而是打开节点表单（名称已填、主机留空，并提示填写实际地址），保存后才成为节点。
- 已经是节点的服务器不会提示：按地址匹配，所以用 IP 和用别名算同一台。

## 工作方式

- **远程节点**：用本机的 `ssh`（Windows 自带 OpenSSH），把 `src/remote.py` 从标准输入送到节点上的 `python3 -`（没有 `python3` 时改用 `python`）执行。脚本负责备份、合并和原子写入，返回一行 JSON 结果。
- **本机节点**：`src/local.ts` 在插件进程内完成同样的事，不需要 Python。
- **密钥**：存在 Orca 插件的加密密钥库（系统密钥库）里。切换时密钥只随脚本经 SSH 标准输入送到节点，不出现在命令行、日志或界面中；节点返回的结果、报错和插件日志都不含密钥。
- **SSH**：沿用 `~/.ssh/config`、默认密钥和 ssh-agent；端口填 0、用户和私钥留空即完全按 SSH 配置。首次连接记录主机密钥（`accept-new`），之后密钥变化会被拒绝。不支持密码登录。

### 写入规则

- 写入前在同目录生成 `settings.json.<时间戳>.bak`；只有打开“批准新密钥”选项、`.claude.json` 也会被写入时，才为它生成备份。
- “保留其他设置”开启时，只清理并替换受管的 env 字段（`ANTHROPIC_BASE_URL`、两种凭据、各 `ANTHROPIC_DEFAULT_*_MODEL`、`CLAUDE_CODE_*` 等）和顶层的 `model`、`effortLevel`，其余原样保留（`hooks`、`statusLine`、`modelSettings` 见上面的选项）。
- `.claude.json` 默认完全不动。只有打开“批准新密钥”选项时，才合并 `hasCompletedOnboarding`、`penguinModeOrgEnabled` 和 `customApiKeyResponses`（按 Claude Code 的标准记录密钥末 20 位），项目历史等全部保留。

### 相对独立版多做的那几件事

来自对社区插件做法的借鉴（见文末）：

- 写入前先 `fsync` 再原子替换；配置文件是符号链接时写穿链接而不是把链接替换掉。
- 切换前先读 `.claude.json`：它读不出来或格式不对时，`settings.json` 一个字都不会动；第二步写入失败时，把 `settings.json` 放回备份。
- 同一个节点同一时间只允许一个切换任务。
- 节点报错里内嵌的载荷（base64）会被抹掉，避免密钥随 Python traceback 回到界面或日志。

## 从独立版导入

设置 → 从 ClaudeRemoteSwitch 导入：

- 读取 `%APPDATA%\ClaudeRemoteSwitch\config.json` 的节点和模板（已有的同名项不覆盖）；
- “检查现有配置”只读 `config.json`，并看一眼密钥库文件是否存在，**不会解密它**。
- 只有勾选“同时迁移 API Key”并点“导入”时，才用 Windows DPAPI 解密独立版的 `secrets.dpapi`，把密钥转存到插件的密钥库。解密只在本机、当前用户下进行，密钥不会显示在界面里，也不会写进配置。

## 面板

面板是 HTML 面板（`src/panel/`），不是 Orca 的“组件面板”：组件面板由 Orca 自己绘制，不能自定义样式和动画。HTML 面板用 Orca 的主题变量（`--orca-*`）取色，所以深色、浅色和主题切换都跟着 Orca；动画只用 CSS，并在系统开启“减少动态效果”时全部关闭。

- 状态在 `src/panel/store.ts`，只通过 `src/protocol.ts` 的请求和事件与 worker 通信；
- 视图在 `src/panel/views/`，是纯函数：输入状态，输出 HTML；`src/panel/dom.ts` 只重画变化的部分，列表行按 key 保留，所以能播放进入、展开和状态变化的动画；
- 表单是“原生输入”：输入时不重画，保存时一次读取。

## 开发

没有构建步骤：Orca 直接运行 `src` 下的 TypeScript。

```sh
orca plugin validate .        # 校验清单
orca plugin test .            # 94 个测试：Node 与 Python 两套实现逐项对照、SSH 传输、任务、导入、worker、面板状态与格式化
npm run ui                    # 在无头 Edge 里点一遍所有页签并截图（.orca/shots/ui-*.png），用 tools/preview.mjs 的替身数据
npm run preview               # 浏览器里打开面板（替身数据），不依赖 Orca
orca plugin dev load .        # 加载为开发插件；之后保存文件即热重载
orca plugin dev request . cs.state --json     # 像面板那样调用 worker
orca plugin shot local.claude-switch          # 截一张 Orca 实际绘制的面板
orca plugin logs local.claude-switch          # 插件日志
orca plugin dev unload .      # 从 Orca 移除
npm install && npm run typecheck   # 可选：类型检查（需要 Node）
```

`npm install` 只装类型检查用的 TypeScript。**发布或 `orca plugin install <目录>` 之前请删掉 `node_modules`**，安装包会哈希目录里的每个文件。

### 目录

```text
orca-plugin.json          清单：面板、命令、状态栏、权限（storage / secrets / notifications / workspace:read）
src/worker.ts             worker：所有会碰节点、配置、密钥的逻辑
src/protocol.ts           面板 ↔ worker 的请求与事件契约
src/model.ts              数据模型与校验
src/jobs.ts               切换任务与状态读取（并发、取消、进度、验证）
src/candidates.ts         “有项目但还不是节点”的服务器
src/preview.ts            切换前的变更预览
src/ssh.ts                SSH 传输（参数、超时、取消、输出解析）
src/local.ts              本机节点的实现（Node）
src/remote.py             远程节点执行的脚本（基于独立版的脚本）
src/remote.ts             载荷封装与结果解析
src/store.ts              配置（插件存储）与密钥（插件密钥库）
src/import.ts             从独立版、SSH 配置、Orca 主机列表导入
src/panel/                HTML 面板：index.html、app.css、app.ts、store.ts、views/
tools/                    预览与界面自检脚本（开发用，插件运行时不加载）
assets/icon.png           插件图标
```

## 发布

1. 把本目录推到 GitHub 仓库（所有者就是发布者，例如 `yangchenglin1023-lab/orca-claude-switch`）。
2. 提交后打标签，版本号与清单里的一致，例如：`git tag v0.3.2 && git push origin v0.3.2`。已被收录的版本不能改，更新就发一个新标签。

名称要注意：以 “Orca” 开头或 id 以 `orca-` 开头会被直接拒绝（那是官方插件专用的）；名字里带别家产品名时，用 “某工具 for 某产品” 的写法（如 “Session Status for Claude Code”）可以自动通过，其他写法可能要等人工审核。收录状态可以在 https://orca.dev/plugins/<owner>/<repo> 查看，原因写在目录仓库的 `status.json` 里。
3. 给仓库加主题：`gh repo edit <owner>/<repo> --add-topic orca-plugin`。

之后插件会出现在 Orca 的社区目录里（自动检查，不是人工审核）。版本一旦收录就不能改，移动标签会被拒。只加仓库、不加主题的话，别人可以用 `orca plugin install <owner>/<repo>` 安装，不会上目录。

注意：发布后插件的 key 从 `local.claude-switch` 变成 `<owner>.claude-switch`，本机开发目录里的节点、模板和密钥不会自动带过去，需要从独立版重新导入一次。

## 已知限制

- 只支持免密 SSH；远端要有 `python3` 或 `python`。
- 只在 Windows 上测试过。代码里没有写死 Windows 的地方（DPAPI 导入密钥除外，它只在 Windows 可用），但 macOS 和 Linux 没有验证。
- 界面只有中文。
- 面板每次打开都会检测一遍所有节点。
- 面板关闭后，正在进行的切换由 worker 继续；面板每 2 秒向 worker 询问一次进度。如果 Orca 在此期间重启了 worker，任务会中断（已切换的节点不回滚，可从备份恢复）。
- 没有对 `settings.json` 加文件锁：插件写入的同时，节点上运行的 Claude Code 若也在改设置，可能互相覆盖（两边都会留备份）。
- 面板切到别的侧栏页签时会保持运行（`whenHidden: keep`），但 Orca 仍可能回收长时间隐藏的页面；未保存的表单内容会丢。

## 更新记录

### 0.4.1

- **暂存夹**：模板页每行多了一个暂存图标，不用的模板放进去后不再出现在切换页和快捷切换里，配置和密钥都保留；暂存夹默认折叠，点“恢复使用”就回来。还在它上面的节点照常识别，总览里用虚线标出“暂存”并排在前面。

- 每个账号有了明确的“对话页默认模型”：模板页新增“对话页默认模型（Opus 档）”与 Sonnet / Haiku 档三个字段，没填 Opus 档会提醒，可一键把默认模型设成“模型”。原因见“Orca 的对话页会用哪个模型”。
- 每台节点报告 Opus / Sonnet / Haiku 三个档位各指向哪个模型：节点详情里有这三行，变更预览里有“Opus 档 / Sonnet 档”两行，模板卡片和总览的分组标题写着默认模型。
- 切换前后的提示改准了：已经打开的对话会保留旧的模型名，要重载才会换；手动选过具体模型名的对话需要重选一次。
- 显示：模板卡片按数量决定列数（四个模板排成两行两列，不再剩一张单独一行），卡片里的默认模型换行显示而不是被截断；切换页的选项在默认状态下各占一行，离开默认值时才展开说明。
- 修正了“Claude Code 通常会自行重新读取配置”这句提示：实验表明运行中的会话会重新读取设置，但继续使用启动时的模型名。

### 0.4.0

按 Orca 社区插件目录的评审意见（issue #1）做了安全与列表策略的修改：

- **非官方标识**：插件名改为 “Unofficial Model Config Switch for Claude Code”，描述、面板标题、命令、状态栏和 README 都写明这是非官方第三方工具，与 Anthropic 无关。
- **SSH 参数注入**：主机和用户不允许以 `-` 开头，不允许含空格、控制字符或 `@`；`ssh` 命令在目标前加 `--`。保存节点和每次连接前都会检查。
- **不再在预览时解密密钥库**：“检查现有配置”只看独立版密钥库文件是否存在；只有勾选“同时迁移 API Key”并点“导入”时才用 DPAPI 解密。界面上写明了这一点。
- **不再默认绕过 Claude Code 的密钥批准**：切换默认不改写节点的 `.claude.json`，Claude Code 第一次使用新密钥时自己询问。新增开关“在 .claude.json 里批准新密钥、跳过引导”（默认关），变更预览里写明 `.claude.json` 是不修改还是将写入。

界面重做：

- 总览新增“模型分布”分段条与图例（点击筛选），节点按所在模板分组，读取失败与无配置的排在最前。
- 组头“切换”与行内 ⚡：选模板后直接进入变更预览；取消则不留勾选。
- 切换页：模板卡片两列；已在所选模板上的节点标“已在此”；任务开始后清空勾选；进行中底部按钮变为进度条与“取消”。
- 切换页以外的页签底部新增任务停靠条（进度 / 结果，可关闭）；切换后被重读的节点会亮一下。
- 提示消息不再遮住弹窗按钮；“发现的新服务器”可折叠；节点列表直接显示失败原因。
- 键盘快捷键：`1`–`6`、`/`、`R`、`?`；统计数字滚动、页签切换与分布条的过渡动画。

### 0.3.2

- 插件在目录里的名称改为 “Model Config Switch for Claude Code”，面板页签改为“模型配置切换”。Orca 的目录对带产品名的插件名要人工审核，改成“某工具 for 某产品”的写法才能自动通过；功能没有变化。

### 0.3.1

- 切换后，只有密钥不同的模板（例如同一供应商的两个账号）也能正确显示节点在哪个模板上；“在 X 上”的计数同样准确。
- 显示的模型改为实际生效的那个（`ANTHROPIC_MODEL` 优先于 `model`），不再把它们误标成“模型不同”。
- 顶部的检测时间如实反映切换后的重新读取，并每 30 秒更新一次“刚刚 / N 分钟前”。

### 0.3.0

- 首个发布版本。

## 借鉴与取舍

调研了 Orca 官方目录（46 个，全是主题、语法、图标、编辑器）和社区目录（1300 多个），**没有现成插件**能同时做到“多台远程服务器 + 本机、模板化、备份回滚”地切换 Claude Code 模型配置。最接近的几个：

| 插件 | 做了什么 | 没覆盖的部分 |
| --- | --- | --- |
| `pawelkiszczak.harness-switchboard` | 把本地推理引擎写进 18 种 harness 的 `settings.json` | 只改本机 |
| `senadaruc.grazr` | 多台主机之间轮换 Claude 账号 | 轮换的是登录凭据，不是 Base URL / 模型；没有模板 |
| `boluwei54-code.model-manager` | 切换 Claude / Codex 的 API 供应商 | 改的是 Orca 的启动命令，只支持 macOS |
| `erom.agent-profiles` | 用 `agent.launch.before` 钩子给新启动的 agent 注入模型和供应商 | 覆盖不到已恢复的会话和 SSH / WSL 上的工作区 |

采用的做法：原子写入 + `fsync`、符号链接写穿、失败回滚、密钥用插件密钥库且不回传面板、远端用 `ssh` + 标准输入送脚本（不部署任何东西）、主机列表从 `orca host list` 读取。没有采用的：文件锁（陈旧锁会挡住正常切换）、切换前写日志文件、启动钩子注入（覆盖不全，且只影响 Orca 启动的 agent）。
