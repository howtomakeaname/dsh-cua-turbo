# 安装与排查

[首页](../README.md) · [操作示例](usage.md) · [指针与高级配置](configuration.md) · [语音面板](voice.md)

## 选择版本

使用 Windows 11 x64 时请先读 [Windows 本地版指南](windows.md)。该适配随本分支源码和本地打包文件提供。下面的 npm 安装步骤适用于上游 macOS 版本。

[`dsh-cua-turbo`](https://www.npmjs.com/package/dsh-cua-turbo) 在插件列表中显示为 **DSH CUA Turbo**。首次安装可直接看[命令行安装](#命令行安装)。旧包不会自动升级，请先看[从旧包迁移](#从旧包迁移)。

新包保留 `cua_flow` 接口，增加了逐步高风险审批、PTC 宿主模型流和窗口读取诊断。模型规划可能自动补充目标窗口截图，敏感窗口请设置 `vision: false` 并省略 `screenOnly`。详见[选择窗口信息](reference.md#选择窗口信息)。

已验证的环境为 macOS arm64、DeepSeek Harness 0.3.0-rc.2、Node.js 22。插件通过 DSH 内置的电脑操作服务工作，无额外 npm 运行依赖。先确认系统已允许 DSH 使用辅助功能。只有需要截图时才需要屏幕录制权限。

| 旧包功能 | npm 0.2.0 | npm 0.3.0 |
| --- | --- | --- |
| 读取窗口、固定计划、流式规划 | 支持 | 支持 |
| `apply` 表单、开关和逐行文档替换 | 支持 | 支持 |
| 可选 macOS 语音面板 | 支持 | 支持 |
| `task` 规划轮次 | 默认 1，最多 6，多轮需要 `until` | 默认 3，最多 12，`until` 可选 |
| 批量菜单 `items`、表格计算 `table`、整篇替换 | 未包含 | 支持 |
| `status.pointerOverlay` 注册信息 | 未包含 | 标准预设支持 |

从 0.2.0 升级时，若要保留单轮规划，请在 `task` 中显式设置 `"rounds": 1`。默认仍为预览模式。

虚拟指针由 DSH 绘制。旧版插件即便没有 `pointerOverlay` 字段，宿主也可能已开启动画。

## 从旧包迁移

旧包（包括 `dsh-skydive@0.3.0`）在电脑操作不可用时可能允许模型继续调用其他工具。遇到报错请停止任务，避免改用脚本直接修改应用数据。

`dsh-cua-flow`、`dsh-skydive` 和 `dsh-cua-turbo` 都会注册同一个 `cua_flow` 工具。只在需要升级的配置中移除实际已安装的旧包，再安装新包。Desktop 可在插件管理器中操作。Web 用户可在设置好下方的 `DSH` 变量后执行 `"$DSH" plugin --profile web remove dsh-skydive`。工具调用和使用 `id: cua-flow` 的配置可以保留。手写的 `name: dsh-skydive` 需改为 `name: dsh-cua-turbo`。

## 从源码安装

在包含 `dsh-cua-turbo` 的源码根目录执行。第一条命令应输出 `dsh-cua-turbo`，如果输出旧名，请检查当前分支。

```sh
node -p "require('./package.json').name"
npm test
archive="$(npm pack --silent)"
printf '%s\n' "$PWD/$archive"
```

### Desktop 应用内安装

1. 在「插件」页打开「添加插件」旁的下拉菜单，选择「安装第三方插件」。
2. 选择上一步生成的 `.tgz` 压缩包，核对来源后安装。
3. 启用 **DSH CUA Turbo** 和「自动电脑操作」，新建会话，按下方步骤验证。

## 命令行安装

### 1. 找到命令行入口

如果终端能直接运行 `dsh`，后面的 `"$DSH"` 也可替换为 `dsh`。macOS 用户可以在同一个终端先设置变量。

```sh
DSH="$(command -v dsh || printf '%s' '/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh')"
```

### 2. 选择使用的客户端

在 DSH 0.3.0-rc.2 中，`plugin` 必须指定 `--profile`。Desktop 和 Web 的插件配置相互独立，按使用端选择一条命令。

**DSH Desktop** 先打开一次桌面应用初始化配置，随后用 ⌘Q 完全退出。只关闭窗口可能会留下后台进程。详见 [Desktop 官方说明](https://github.com/deepseek-ai/deepseek-harness/blob/master/apps/desktop/README.zh.md)。

```sh
"$DSH" plugin --profile desktop add dsh-cua-turbo
```

**DSH Web**

```sh
"$DSH" plugin --profile web add dsh-cua-turbo
```

如果已[从源码打包](#从源码安装)，可在打包时使用的终端和目录下改用本地安装。以下命令同样只需选一条。

```sh
"$DSH" plugin --profile desktop add "$PWD/$archive"
"$DSH" plugin --profile web add "$PWD/$archive"
```

### 3. 验证加载

命令行安装后重新打开对应的 DSH。确认 DSH CUA Turbo 和「自动电脑操作」均已启用。新建会话，发送下面这句话。

> 用 cua_flow 调用 status。只告诉我桌面是否锁定、有哪些可用操作和当前调用通道。不可用时立即停止。不要打开应用、执行输入、调用终端或访问文件。

结果中应有 `caps` 和 `transport`。先确认 `caps.sessionLocked` 为 `false`。再用 [windows 和 observe](usage.md) 确认测试窗口。

若返回 `blocked`、报错或没有返回通道，请停止任务并检查预设、桌面解锁状态和系统权限。确认配置后，在新会话中重新执行只读检查。电脑操作权限不包含通过命令行、调试接口或直接修改应用文件完成任务。

Web 用户还可以检查配置。

```sh
"$DSH" web --dump-config | grep -A2 'id: cua-flow'
```

## 常见问题

| 现象 | 检查方法 |
| --- | --- |
| 找不到 `cua_flow` | 检查安装的 Web 或 Desktop 配置、重启后的新会话和当前工具预设 |
| 返回 `ptc` | 按 [程序预设](configuration.md#程序预设) 初始化桥接，或使用标准预设 |
| 只能看到计划 | 省略 `mode` 默认预览。核对目标并同意执行后，明确指定 `background` |
| 返回 `select-window` | 用 `windows` 确认可见窗口，再传返回的 `windowId`。进程号只用作 `app` |
| 后台操作看不到鼠标 | 检查 [DSH 虚拟指针](configuration.md#虚拟指针)。快捷键和粘贴没有指针轨迹 |
| `items` 或 `table` 被拒绝 | 先检查当前配置中的版本。0.2.0 用户需升级到 0.3.0，再新建会话 |
| 桌面锁定、应用拒绝访问或权限被拒 | 停止操作。解锁或在 DSH 中核实权限后，重新读取窗口再决定是否继续 |

## 卸载

Web 用户在同一个终端执行下列命令，再重启 Web。若启动时使用过 `--patch`，同时去掉对应参数。Desktop 用户在桌面插件管理器中移除插件。

```sh
"$DSH" plugin --profile web remove dsh-cua-turbo
```
