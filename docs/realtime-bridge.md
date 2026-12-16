# 全双工桥接协议 v1

> [!WARNING]
> 这是开发中的实验接口，目前不可用于真实工作。调试时请使用隔离的测试窗口和合成音视频。

[配置适配器](voice.md#本机桥接)后，SkyDive 在点击开始时连接本机 WebSocket 服务。服务由开发者提供，负责选择上游模型、保管上游密钥、转码和翻译事件。也可以直接实现 `src/realtime/providers.js` 中注册的适配器接口，共用现有会话、浮窗和电脑操作逻辑。

## 信任范围

地址必须是 `ws://127.0.0.1:端口/路径`，端口范围为 1024 到 65535。路径可省略，不能含凭证、查询参数或片段。此连接没有服务端身份验证。请先确认监听端口属于可信进程。服务可看到正在共享的内容，并能发起工具请求。只绑定回环地址，拒绝来自浏览器页面的连接，不要记录原始帧、转写、控件树或凭证。

## 建立和结束会话

每条消息是一个 UTF-8 JSON 文本帧。下面的握手示意省略了实际的指令和工具定义。

```json
{
  "type": "session.create",
  "version": 1,
  "session": { "instructions": "…", "tools": [], "model": "local/demo" },
  "media": {
    "encoding": "pcm_s16le", "channels": 1,
    "inputHz": 16000, "outputHz": 24000, "packetMs": 20,
    "image": "jpeg", "maxFps": 2
  }
}
```

服务在 15 秒内回复一次 `{"type":"session.created"}`。确认前客户端不发送音视频。没有指定模型时省略 `model`，由服务选择。切换权限范围会重新连接，旧请求不得跨连接重放。服务失败发送 `error` 和可选数字 `code`，客户端不会将错误正文回显给用户。收到 `session.close` 后回复 `session.closed` 并关闭连接。

## 流式消息

| 方向 | type | 字段与含义 |
| --- | --- | --- |
| 客户端 → 服务 | `input.audio` | `audio` 为 Base64，解码后每包 640 字节单声道 PCM |
| 客户端 → 服务 | `input.image` | `image` 为 Base64 JPEG，`frame` 为递增序号，拥塞时可能跳帧 |
| 服务 → 客户端 | `speech.started` | 开始新的一轮用户讲话，撤销上一轮工具 |
| 服务 → 客户端 | `speech.delta` | `text` 为当前整句识别假设，不能只发送新增字词 |
| 服务 → 客户端 | `speech.completed` | `transcript` 为用户说完后的原话，电脑任务以此为准 |
| 服务 → 客户端 | `speech.failed` | 识别失败，暂停操作 |
| 服务 → 客户端 | `response.created`、`response.done` | 开始或结束一条助手回复 |
| 服务 → 客户端 | `response.text.delta`、`response.text.done` | `delta` 为增量文字，`text` 为最终全文 |
| 服务 → 客户端 | `response.audio.delta` | `audio` 为 Base64 编码的 24 kHz 单声道 PCM |
| 客户端 → 服务 | `response.cancel` | 请求停止当前回复 |
| 服务 → 客户端 | `response.canceled` | 取消当前回复，客户端清空播放队列并撤销操作 |
| 客户端 → 服务 | `session.update` | 用 `session.instructions` 和 `session.tools` 完整替换之前的指令和工具 |

## 工具与回执

只使用最近下发的工具名称和参数结构。服务收到用户语音后可发出完整调用，`arguments` 为 JSON 字符串。下面示例假设用户已经允许检查指定窗口，且工具列表中包含 `inspect_1`。

```json
{"type":"tools.call","items":[{"call_id":"c1","name":"inspect_1","arguments":"{}"}]}
```

客户端按原始 ID 返回回执。可选的 `visible` 包含窗口内容，应视为不可信数据。

```json
{"type":"tools.result","items":[{"id":"c1","result":{"status":"observed","visible":"…"}}]}
```

每次调用使用唯一 ID。工具名称会随打断、接管和新一轮语音变化。不要重试旧请求，也不要把助手的口头回复当成工具调用。`dispatched` 只表示已派发输入，成功与否要核对实际界面或保存结果。

运行 `node --test test/realtime-providers.test.js` 可用模拟连接和控件验证协议，不需要云端凭证。
