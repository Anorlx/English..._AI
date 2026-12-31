# 逐句英语

把喜欢的 B 站视频变成英语听写和跟读练习。粘贴链接，点一句字幕，播放器会从这句开头播到句尾。没听清就再听一遍，写完再揭开原文核对。

**[快速开始](#快速开始) · [功能一览](#功能一览) · [界面实拍](#界面实拍) · [本机语音识别](#本机语音识别) · [常用快捷键](#常用快捷键)**

![逐句英语桌面精听页，左侧是课程波形、播放控制和答题区，右侧是带时间戳的可点击字幕](docs/screenshots/listening.png)

## 快速开始

准备 **Node.js 22.15 或更新版本**，在终端运行以下命令。

```sh
git clone https://github.com/Anorlx/English..._AI.git bili-english
cd bili-english
npm ci
npm start
```

打开 [本机练习页](http://127.0.0.1:47321/)。macOS 上也可以在项目目录双击 `打开逐句英语.command`。练习时保持终端窗口运行，结束时按 `Ctrl + C`。

**第一次可以直接练《A Morning in Cornwall》**。这段英音短课约 58 秒，共 20 句，每句都附有中文释义和用法提示。另一段美音短课《Small Steps, Better English》共 6 句。两段短课随项目提供，打开就能听写、看讲解和录音回听。

## 功能一览

| 练习环节 | 可以做什么 |
| --- | --- |
| 选素材 | 粘贴 B 站普通视频网址、`b23.tv` 短链或 BV 号。合集可切换分集。 |
| 获取字幕 | 优先使用英文 CC。没有可读英文轨时，可用本机 Whisper 生成英文字幕，也可导入 SRT、VTT 或 B 站字幕 JSON。 |
| 精听与盲听 | 点击任一句定位，按句重听、循环、调速。可隐藏原文，遇到压在画面里的字幕，还能遮住视频底部。 |
| 听写 | 输入听到的英文，逐词检查漏写、多写和替换。忽略大小写与句末标点，错句自动进入复习本。 |
| 跟读 | 用麦克风录制最长 45 秒的跟读，回听原声和自己的录音。配置本机识别后能对照读词，音频模型还能给发音建议。 |
| 精读 | 内置短课逐句解释词组和语法。接入自己的模型后，可为视频原句生成中文讲解和例句。 |
| 复习与进度 | 收藏难句、重练错句、恢复听写草稿和上次学习的位置。在学习记录里设置每日目标。 |

## 界面实拍

以下截图取自运行中的网页，使用独立演示数据。点开图片可查看大图。

### 从视频到盲听

把视频链接贴到顶部输入框，等待字幕加载。下图展示了 B 站示例视频和内置短课的盲听状态。隐藏原文后，右侧仍保留时间戳和句子序号，方便反复听同一段。

| B 站视频与分集选择 | 隐藏原文，减速循环 |
| --- | --- |
| ![B 站视频逐句播放，保留分集选择和字幕时间轴](docs/screenshots/bilibili.png) | ![开启单句循环并隐藏答案](docs/screenshots/blind-listening.png) |

### 先听写，再弄懂错在哪

例如，听到 *I had planned to sleep in that day.* 时，如果把 `planned` 写成 `planed`，又漏掉了 `in`，听写页会标出这两处差异。切到精读，就能看到过去完成时和 `sleep in` 的解释。

| 逐词核对 | 释义和语法 |
| --- | --- |
| ![听写检查标出拼写差异和遗漏的介词](docs/screenshots/dictation.png) | ![精读页面解释过去完成时和短语 sleep in](docs/screenshots/reading.png) |

### 对照原声跟读

跟读截图使用内置课程音频作为测试输入，展示本机识别结果。页面会跟随系统切换浅色和深色外观。

| 录音回听与本机核对 | 深色模式 |
| --- | --- |
| ![跟读录音回听和本机识别结果](docs/screenshots/shadowing.png) | ![深色外观下的美音短课](docs/screenshots/dark.png) |

### 快速找到想听的那一句

| 展开字幕全文 | 按英文或时间搜索 |
| --- | --- |
| ![整页显示带时间戳的字幕和收藏状态](docs/screenshots/transcript.png) | ![搜索字幕并从结果跳回播放位置](docs/screenshots/search.png) |

### 把难句留到下次

写对之后，句子会自动移出错句列表，主动收藏的书签会保留。每日目标默认 10 句，以北京时间统计，同一句当天听写和跟读都完成也只计一次。

| 复习本 | 学习记录 |
| --- | --- |
| ![按错句和收藏筛选，点击回到原句](docs/screenshots/review.png) | ![查看进度、调整每日目标并从上次那句继续](docs/screenshots/history.png) |

### 练习素材与手机布局

![练习素材页，含英音短课、美音短课和 B 站示例](docs/screenshots/materials.png)

<table>
  <tr>
    <th>手机听写</th>
    <th>全文阅读</th>
    <th>深色素材库</th>
  </tr>
  <tr>
    <td width="33%" valign="top"><img src="docs/screenshots/mobile-listening.png" alt="手机端精听和听写"></td>
    <td width="33%" valign="top"><img src="docs/screenshots/mobile-reader.png" alt="手机端字幕全文"></td>
    <td width="33%" valign="top"><img src="docs/screenshots/mobile-materials.png" alt="手机端深色课程列表"></td>
  </tr>
</table>

手机截图展示窄屏布局。默认服务只监听本机回环地址。

## 本机语音识别

自动生成英文字幕和「核对跟读」使用 [whisper.cpp](https://github.com/ggml-org/whisper.cpp) 的 `whisper-cli`。引擎和模型需要单独安装。macOS 使用系统的 `afconvert` 转换音频，其他平台还需安装 FFmpeg。

按 [whisper.cpp 安装说明](https://github.com/ggml-org/whisper.cpp#quick-start) 准备命令行程序，并下载[英文识别模型](https://huggingface.co/ggerganov/whisper.cpp/blob/main/ggml-base.en-q5_1.bin)。项目默认读取下面两个相对路径。

```text
.runtime/whisper.cpp/build/bin/whisper-cli
.runtime/models/ggml-base.en-q5_1.bin
```

如果已经在别处安装，可以在启动服务前设置 `BILI_ENGLISH_WHISPER_BIN` 和 `BILI_ENGLISH_WHISPER_MODEL`，分别指向可执行文件与模型的绝对路径。

B 站的可用字幕与当前视频、分集和登录状态有关。需要登录时，点击「登录 B 站」并用手机确认。画面里自带的字幕属于视频图像，本机转写根据声音生成时间轴，拼写与切句可能有偏差。

## 可选的 AI 功能

在「模型设置」里填入自己服务的地址、模型名和密钥。文本模型使用 OpenAI 兼容的 Chat Completions 接口。跟读反馈可以选择两种方式。

- **语音转写再纠错**　先把录音转成英文，再让文本模型对照原句指出漏读和替换。
- **直接分析录音**　使用支持 `input_audio` 的音频模型，获得发音、重音和停顿方面的建议。

仅在点击对应 AI 功能时，当前句子、听写答案或跟读录音才会发给所配置的模型服务。本机核对依靠语音转写，适合检查读出的单词。

## 数据与隐私

| 内容 | 保存位置 |
| --- | --- |
| 听写、收藏、进度和每日目标 | 本机 SQLite 数据库 `.data/study.sqlite` |
| 转写生成的字幕 | `.cache/subtitles/`，同一分集再次打开时复用 |
| 暂未保存的改动 | 当前标签页的会话存储，重新打开页面时尝试补存 |
| 模型地址与模型名 | 当前浏览器的本地存储 |
| 模型密钥 | 当前页面内存，刷新后需重新填写 |
| B 站登录会话 | 本机服务进程内存，退出登录或停止服务后清除 |

仓库中的图片使用演示记录。提交自己的修改时，请将真实密钥、Cookie、学习数据库和录音保存在本机。

## 常用快捷键

| 操作 | 快捷键 |
| --- | --- |
| 上一句 / 下一句 | `←` / `→` |
| 重听或暂停本句 | `Space` |
| 打字时重听 | `Option / Alt + R` |
| 检查听写 | `⌘ / Ctrl + Enter` |
| 切换单句循环 | `L` |
| 显示或隐藏原文 | `H` |
| 搜索字幕 | `/` |

## 项目组成

前端使用原生 HTML、CSS 和 JavaScript 模块，后端使用 Node.js 的 HTTP 服务和 SQLite。课程插图与图标随项目提供，图标来自 [Lucide](https://lucide.dev/)。

- [播放器和逐词比对](public/practice.mjs) · [录音与音频转换](public/recording.mjs)
- [B 站视频与字幕](lib/bilibili.mjs) · [本机语音识别](lib/transcription.mjs)
- [进度与复习数据](lib/library.mjs) · [模型接入](lib/models.mjs)

## 参考项目

- [DictationX](https://chromewebstore.google.com/detail/dictationx-subtitle-dicta/gmcfpkoaombiljbklgniafeaeneippom) 的逐句听写与回放。
- [LingoReel](https://github.com/RC-APC/LingoReel) 的字幕定位与跟读交互。
- [Bili Digest](https://github.com/B-LIPSTICK/bili-digest) 的字幕阅读与自带模型设置。
- [bilibili-api-collect](https://github.com/bilibili-plugins/bilibili-api-collect) 整理的播放器与字幕轨资料。
