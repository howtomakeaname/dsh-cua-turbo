> [!WARNING]
> **`feat/realtime` is under development and currently unusable.**
>
> This branch explores full-duplex voice, screen sharing and computer control. The model can miss tool calls, take unintended actions or report success without completing a task. Keep it away from real work.
>
> Use [main](https://github.com/howtomakeaname/dsh-skydive/tree/main) for the released plugin. The installation commands and performance figures below cover that release. SeedRealtime is one [example adapter](voice.md#seedrealtime).

<h1 align="center">
  <img src="assets/wordmark.svg" width="320" alt="DSH-SkyDive">
</h1>

<p align="center">
  <a href="https://www.npmjs.com/package/dsh-skydive"><img src="assets/npm.svg" alt="npm v0.3.0"></a>
  <a href="installation.md"><img src="assets/platform.svg" alt="macOS · DSH Desktop and Web"></a>
</p>

<p align="center"><strong>Faster computer use for DeepSeek Harness</strong></p>

<p align="center">
  <a href="usage.md"><img src="assets/rename.en.svg" width="536" alt="Illustration of SkyDive changing Project draft to Project docs in a bookmark manager, keeping the URL and saving the change."></a>
</p>

<p align="center">
  <a href="../README.md">中文</a> ·
  <a href="installation.md">Installation</a> ·
  <a href="usage.md">Examples</a> ·
  <a href="../BENCHMARK.md">Benchmarks</a>
</p>

In the animation above, the SkyDive plugin can open the menu, rename a bookmark, save it and check the list in **one tool call**. When the next step depends on the screen, SkyDive can run a validated command while the model generates the next one.

## Install

In DSH Desktop, open **Plugins** and choose the third-party installation option from the menu next to **Add plugin**. Enter `dsh-skydive`, then install and enable it.

You can also install the [latest npm release](https://www.npmjs.com/package/dsh-skydive) from the terminal. Desktop and Web have separate profiles. Pick the one you use.

**Desktop** — Launch the app once, then quit it completely with ⌘Q before running this command.

```sh
dsh plugin --profile desktop add dsh-skydive
```

**Web**

```sh
dsh plugin --profile web add dsh-skydive
```

Reopen DSH. Check that **SkyDive** and **Computer Use** are enabled and that DSH has Accessibility access in macOS. [Can't find the dsh command?](installation.md#命令行安装)

## Try it

Create a test bookmark called “Project draft” and open Chrome Bookmark Manager. Send this in a new DSH chat.

> Use SkyDive to rename “Project draft” to “Project docs”. Keep the URL. Stop if you find duplicate titles. Preview the change, wait for my approval, then save once in the background and check the list.

## More ways to use SkyDive

- **Check several records.** Compare these six bookmarks with the URLs on my list. Report only mismatches and leave the bookmarks untouched.
- **Work across windows.** Match two reports by order ID. Write missing records and amount discrepancies into the open handover document. Leave both sources unchanged.
- **Speak a request.** On macOS 26, enable the optional [local voice panel](voice.md). Dictate a task and review the transcript before sending it to DSH.

## How it saves time

DSH calls SkyDive through the [`cua_flow`](usage.md) tool.

- **Batch actions.** When you know the fields and values, `apply` can group the changes in one call. It reads each value back and stops before submission if a value differs.
- **Stream commands.** For tasks that depend on the current window, `task` checks each complete command as it arrives. It can act before the model finishes its response and read the window again when it changes.

Both tools completed two TodoMVC lists correctly on the same Mac using `deepseek-flash`. Each run used 10 native inputs. The difference was how often the model had to call a tool.

| TodoMVC | DSH built-in CUA | DSH-SkyDive |
| --- | ---: | ---: |
| Tool calls per list | 17 and 20 | 4 and 5 |
| Median time | 16.10 s | **6.07 s** |

Across four task types, the built-in tool and npm 0.3.0 each passed 3 of 8 trials. Including failed attempts, SkyDive had a longer median runtime. [See every result, failure and candidate retest](../BENCHMARK.md)

## Permissions and privacy

Actions default to preview. Request background execution explicitly. System keyboard and mouse input require separate approval. Screenshots are off by default. Window text can still reach the model during a preview. Stopping a task in DSH leaves completed actions in place.

[Tool reference](reference.md) · [Pointer and configuration](configuration.md) · [Install from source](installation.md#从源码安装) · [Contributing](https://github.com/howtomakeaname/dsh-skydive/blob/main/CONTRIBUTING.md) · [Issues](https://github.com/howtomakeaname/dsh-skydive/issues)

## Acknowledgments

Thanks to ChatGPT’s **SkyDive** and [Freefall](https://github.com/walidboulanouar/freefall) for inspiring how DSH-SkyDive streams desktop actions.

## Usage restrictions

For research and education only. **Commercial use is prohibited.** Third-party projects and components remain subject to their respective licenses.
