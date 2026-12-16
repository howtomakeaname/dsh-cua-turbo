# 指针与高级配置

[首页](../README.md) · [安装](installation.md) · [操作示例](usage.md) · [工具参考](reference.md) · [语音](voice.md)

下方命令在源码根目录运行。`$DSH` 的设置见[安装指南](installation.md)。先确认当前使用的预设和配置，避免重复加载组件。

## 虚拟指针

后台模式用 DSH 的辅助功能接口操作窗口，通常不会移动系统鼠标。DSH 的原生动画组件能显示独立的虚拟指针和窗口边框。点击、调用控件和填写字段等操作有窗口内目标坐标时可显示指针。快捷键和粘贴没有指针轨迹。预览和 `guide` 不派发输入，后者只返回标记坐标。

从 0.3.0 起，标准预设可调用 `{"op":"status"}` 查看 `pointerOverlay.available`。它表示组件已注册，不能证明某次操作可见。Desktop 已加载组件时，在偏好设置中打开「显示操作动画」可显示移动过程。关闭后保留静态指针和边框，系统的减弱动态效果也可能生效。

实时版的独立客户端和跨应用任务会在自己的 DSH 进程里加载原生边框与虚拟指针。默认直接标出操作位置，省去等待指针移动的时间。DSH 内启动的单窗口任务沿用宿主的动画设置。单纯启动应用或检索网页时没有窗口内点击目标。

macOS 的独立 headless 配置已加载电脑操作、同时缺少 `ui-cua` 和动画组件时，可追加 [静态指针配置](../profiles/pointer-macos.yml)。已有组件的配置不要重复加载。测试脚本默认值和计时口径见[运行基准测试](https://github.com/howtomakeaname/dsh-skydive/blob/main/bench/README.md)。

## 调用通道

默认保留宿主的 `cua_run_code` 和原有预设。已选择应用、明确传入窗口 ID 时，单步后台 `find` 或 `invoke` 会尝试在一个程序中完成能力检查、控件定位、输入和验证。`metrics.combined` 为 1 表示合并生效。截图、过滤读取等继续走常规路径。遇到需要审批的操作时，先返回宿主，核对帧和审批后才派发。输入后的错误不自动重试。

在专用 Web 配置中可使用原生直连覆盖，跳过程序环境。该选项会将原生预设下的 `cua_run_code` 替换为 `cua`，影响依赖前者的已有工作流。不修改持久权限。

```sh
"$DSH" web --patch "$PWD/profiles/direct-macos.yml"
```

对紧接上次观察的单个后台 `find` 或 `invoke`，可以传同一 `windowId`、`frame` 和 `reuseMs`（1–500）。该选项允许使用很短时间内的上次快照，省去一次预读。默认关闭。高风险、易变界面、跨窗口或用户正在交互时应保持关闭。

## 规划模型

需要指定规划模型时，在 profile 的 `cordis.patch.yml` 合并下列配置，填写已在 DSH 配置好的路由。请先确认该提供方适合接收窗口信息。

```yaml
- id: cua-flow
  config:
    planner:
      provider: your-provider
      model: your-model
```

## 程序预设

PTC 预设中，在 `run_code` 里调用 `inspect(await tools.cua_flow({op:"status"}))` 获取本机模块初始化语句。执行返回的初始化语句后，用 `inspect(await flow({op:"status"}))` 调用，再复用 `flow`。PTC 桥使用当前 `tools.cua`，支持观察、预览、固定计划和本地快捷指令。非快捷任务需要给 `connectFlow` 的第二个参数提供 DSH 格式的异步模型流函数，或切回标准预设使用内置规划器。PTC 没有询问工具时拒绝需确认的动作。

在程序环境中，`flow.frames` 可按需读取同一窗口的变化。先给出第一帧，之后只在帧标识变化时返回。观察会等调用方消费上一帧才继续。默认最多 12 帧、5 秒，可调到 60 帧、15 秒。底层按需采样，调用或取样延迟可能超出观察期限。需要看图时再设置 `vision: true`，标识基于 DSH 的附件 ID。

```js
for await (const frame of flow.frames({ app: 'Example', windowId: '42' }, { durationMs: 3000 })) {
  inspect(frame.tree)
  if (frame.tree?.includes('Ready')) break
}
```
