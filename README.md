# Music-Web-Run · 音乐网页跑

音乐网页跑（Music-Web-Run，缩写 MWR，简称音页）是一个为低资源设备设计的本地音乐网页播放器。服务端使用 Go，前端使用 Preact，生产环境只部署一个静态编译二进制，不需要 Node、Python、FFmpeg 或数据库。

当前测试环境在 9 首曲目的曲库下测得服务端 RSS 约 **16 MiB**，低于 50 MB 目标。浏览器端生产包约 **56 KB JS + 43 KB CSS**（gzip 约 20.6 KB + 9.6 KB）。

## 功能

- 扫描本地音乐目录，读取标题、艺术家、专辑、内嵌封面和内嵌 LRC；运行中递归监听曲库，新增、删除、重命名或修改音频后去抖重扫，并清理不再使用的封面、歌词和缩略图缓存。
- 无内嵌封面时使用固定 DOM/CSS 占位模板，不发起占位图片请求；`/api/tracks/*/cover` 只返回真实封面。
- 系统媒体控件只在曲目有真实封面时附带封面图，避免把占位资源暴露给 Media Session。
- 进入页面只请求静态资源、曲库列表和真实封面；选中歌曲后才请求音频。
- 播放真正开始后通过 `POST /api/tracks/{id}/play` 记录一次播放；暂停、拖动、缓冲重试不会重复计数，7 天滚动窗口写入缓存目录的 `playcounts.json`。
- CDN 预热按最近 7 天播放次数选出 TOP 20；服务启动后不自动预热，只在运行中按 `-warm-interval` 定时执行。CDN 已缓存时只读响应头并立即中断，不重复下载完整音频。
- 本首播放到剩余 15 秒后预取下一首的封面、歌词和最多 10 MiB 的音频前缀（取四分之一与 10 MiB 的较小值），按播放列表或全曲库顺序计算下一首。大封面通过共享对象 URL 在唱片、背景和系统媒体控件间复用，只发起一次请求；音频由 Service Worker 发起严格的 `Range: bytes=0-(前缀长度-1)` 请求，切到目标曲目时从前缀末尾继续 Range 补流，并在 Service Worker 内拼成一条连续响应交给 `<audio>`，不重下已预取前缀。服务端对 WAV 只发送到 `data` 块结束，尾部播放不需要的 `ID3 `/`LIST` 元数据不会进入响应。暂停或收到 304 不会取消预取，也不会把 304 判为失败；切到其他曲目或页面隐藏会取消。预取和补流遇到网络错误或可重试的 5xx/429 时，会在同一个 Service Worker 状态内按已收字节续传，最多尝试 3 次，避免播放时退化为整段重新请求。`?prefetch=0` 可关闭预热，`?prefetch=noaudio` 只预取封面和歌词。
- 支持 HTTP Range，适合浏览器拖动进度和 CDN 分片回源。
- 音频加载失败、解码失败和格式不支持分别处理：25 秒内未取得元数据、缓冲长时间无进展或媒体加载失败时最多重试 2 次，并尽量保留原播放进度；重试等待时再次点击播放按钮可取消；解码或格式不支持直接提示、不重试；切歌后的旧错误不会覆盖新曲目。
- 左侧竖向播放进度条使用播放历史中的上一首与当前曲目的主题色作为渐变两端，没有上一首时回退默认主题色；桌面宽度下唱片尺寸取其可视高度的 2/3，并与进度条中心对齐。
- 列表与歌词页在宽屏最多露出唱片 2/5，并随主内容区变窄连续收缩至约 1/5；切换视图时位置和尺寸保持不变，内容安全区按实际露出宽度计算。
- 唱片尺寸始终受主区域宽度约束：普通布局不超过 56%，竖屏 dock 布局不超过 58% 且受主区域高度 42% 与 320px 上限约束；列表和歌词会预留实际露出的唱片安全区。
- 点击唱片切换歌词视图。全应用背景使用当前封面的模糊色层，列表与歌词切换时保持同一头部尺度。
- 手机竖屏下播放控制从左侧播放条平滑变形为底部 dock，沿用半透明外观：按钮独占一行，进度条横向显示，左侧缩小唱片可进入歌词页；无歌词时同一张唱片放大并移动到歌词区中心，返回时缩回底栏；CAVA 保持原有 24 条样式，仅旋转为沿右侧竖排并从右向左伸展。
- 曲目行左划按滑动顺序加入播放列表，整行保持左移，左移距离随视口缩放并由列表安全区预留，左侧编号改为加粗的播放顺序；已在列表中的曲目再次左划会重新加入并移到末尾。右划整行归位并移出，右侧箭头也可点击移出，剩余序号实时重排。
- 播放列表按曲目 ID 去重并保持顺序保存在浏览器 `localStorage`，刷新或重新打开页面后自动恢复；存储不可用时静默降级为会话内列表。
- 标题右侧的切换按钮可在音乐列表与播放列表视图间切换；播放列表视图只显示列表内歌曲并按实际播放顺序排列，搜索和播放全部行为不变。播放列表视图右侧按钮变为拖动手柄，可拖动行调整顺序，也可聚焦手柄后用 `↑`/`↓` 调整，修改立即保存。
- 音乐列表的滚动位置保存在当前单页会话内，切换到歌词界面再返回时不会回到顶部。
- 右上角按钮在播放列表非空时作为列表入口，按列表顺序从第一首开始播放；列表为空时回退为“播放全部”，从当前筛选结果的第一首开始。
- 播放顺序跟随当前歌曲：当前歌曲在播放列表中时按列表顺序前进，否则按全部歌曲顺序前进。
- 页面不保留全局顶栏和列表列头；列表摘要只显示歌曲数与曲库大小，曲目副标题仅显示艺术家。
- 曲目行不显示底部横线，以留白和悬浮底色区分层级。
- 触屏设备不应用 hover 效果；搜索、播放按钮、曲目行和进度条滑块只在 `hover: hover` 且精细指针设备上显示悬浮反馈。窄屏播放全部按钮隐藏文字，播放列表数量以按钮右上角角标显示。
- 动态主题从封面整体平均色提取，默认无歌曲时使用音页蓝主题；浏览器标签图标中心色同步当前主题，并保留同色系的静态 `favicon.ico` 兜底。
- CAVA 风格频谱由 Web Audio API 生成，在列表与歌词页全局显示，倾角 17°，以低透明度作为环境层；有歌词的底部模式使用随当前柱条包络动态裁剪的 Canvas 2D 图层（按 DPR 对齐，并带少量稳定性余量），无歌词的环绕模式使用只覆盖唱片周边的局部 Canvas 2D 图层，分辨率按设备像素比和像素预算封顶。画布每帧通常只清除并重绘柱条的脏矩形；柱条包络变化时会整张重绘一次。频谱状态以 60 Hz 固定步长仿真，每个显示帧按 rAF 时间在相邻状态间插值呈现，不把呈现帧率锁在 60 Hz。支持 `captureStream()` 的浏览器使用旁路分析，可听播放仍走原生媒体通路；不支持时回退到 `createMediaElementSource()`。
- CAVA 保持平面与整体一致的半透明，不使用透视、色散或上下渐变；柱条颜色预先合成原 `screen` 混合与整体透明度，用普通 alpha 混合绘制，保留下方模糊封面的增亮效果，同时不再保留整屏 `mix-blend-mode` 和父级 `opacity` 合成组。
- CAVA 位于页面内容后方，使用 cava 默认的 `50–10000Hz` 对数频段，按分数 bin 重叠加权、对低频段施加最小带宽约束，并按 cava 的 `0.85` 指数做频谱倾斜，不保留光晕或模糊遮罩。
- CAVA 根部始终位于视口下方；播放时柱体随实际声音渐入，暂停时按 cava 的 gravity 曲线归零。换行完成时歌词当前行落到唱片中心。
- 无歌词歌曲进入歌词页时，底部 CAVA 退场，唱片移到主内容区正中，频谱从底部 24 根切换为 32 根，并从唱片外缘以无圆角长条向外环绕展开。
- CAVA 默认开启；可在 URL 加 `?cava=0`（或 `?cava=off`）关闭频谱，播放完全走原生媒体通路。不提供划动判定；歌词文字不可选中，拖动时不会误选。
- 页面被浏览器判定为不可见时（`document.visibilityState` 不是 `visible`，如切换标签页、最小化、被完全遮挡或锁屏；具体由浏览器和平台决定），CAVA、歌词逐帧同步、唱片旋转、加载微光和进度过渡等视觉动画暂停；音频播放、媒体控件与预取不受影响。窗口仅失去焦点但页面仍可见时动画继续，回到可见后立即恢复且不补帧。
- 歌词滚动期间暂停行悬浮反馈，滚动停止后恢复，避免悬浮命中与滚动竞争。
- 歌词悬浮只命中文字本身；同步由 `requestAnimationFrame` 逐帧读取真实 `audio.currentTime` 驱动。到达下一行时间戳时，当前行与高亮立即切换，同一次事件循环内启动一次滚动动画；高亮是立即动作，滚动是动画动作，滚动动画以新行落到唱片中心为结束状态，不会持续滚动。对齐不使用容差、固定提前量或任何预设时间值。
- 加载骨架与实际曲目列表共用同一个居中容器、行高和响应式网格（宽屏六列，窄屏按断点降为五列或四列），加载完成时不会发生位置跳动。
- 已移除装饰网格、全屏暗角、滚动渐隐和唱片阴影模糊，只保留背景封面所需的一层模糊与可读性遮罩。
- 支持键盘：`Space`/`K` 播放暂停；焦点不在输入框时，`Space` 始终控制播放，不激活当前聚焦的按钮或其他控件。`←`/`→` 快退快进；`P`/`N` 上一首/下一首，长按不连续切歌；`L` 切换歌词视图；`Esc` 关闭错误提示，或在歌词视图返回音乐列表/播放列表（不切换播放列表模式）；搜索框内 `Esc` 清空并退出搜索。字母快捷键按物理键位识别，不依赖当前键盘布局。
- 鼠标点击播放控件、曲目行或唱片等非输入控件后释放焦点，避免随后按 `Space` 时在已点击控件上出现聚焦环；键盘 `Tab` 聚焦时仍保留聚焦反馈，搜索框等输入控件保持焦点。

## 技术选择

- **服务端：Go 标准库 + `dhowden/tag` + `golang.org/x/image`**
  - 单文件部署，无 CGO，交叉编译方便。
  - 元数据扫描、封面缓存、LRC 缓存、Range 串流都在一个进程内完成。
  - WAV 的 `LIST/INFO`/ID3 与 WEBA（WebM 容器）的 EBML 标签/附件由内置解析器读取，失败时回退到通用标签读取器。
  - 音频从不整段读入服务端内存。
- **前端：Preact + Vite + 原生 DOM/CSS**
  - 运行时不是 SvelteKit/Next 之类的 Node 服务。
  - 无 UI 框架运行时膨胀；底部 CAVA 使用单个按柱条包络裁剪的 Canvas 2D 图层绘制 24 根柱条，无歌词环绕模式使用 32 根局部画布柱条；4096 点 FFT 经分数 bin 加权和最小带宽约束的 `50–10000Hz` 对数滤波器组，在幅度域求频带均值并按 cava 的 `0.85` 指数补偿频谱滚降，再叠加慢速自动增益，以 60 Hz 固定步长仿真并按显示刷新率插值呈现，保持 cava 式 gravity/integral 平滑跟随音乐，避免单柱突降。分析副本以 0 增益汇点接入 `AudioContext`，不会二次出声。

## 快速开始

构建依赖：

- Go 1.26+
- Node.js 20.19+ 与 npm

```bash
make deps
make build
./bin/mwr -music "$HOME/音乐" -cache "$HOME/.cache/mwr"
```

打开 `http://设备地址:8090/`。

如果系统还没有 Go，可执行：

```bash
make bootstrap-go
make build
```

交叉编译全部 Linux 架构：

```bash
make build-all
```

产物位于 `bin/mwr-linux-amd64`、`bin/mwr-linux-arm64` 和 `bin/mwr-linux-armv7`，均为静态链接。

## 配置

除 `-version` 外，命令行参数均有对应的 `MWR_*` 环境变量。

| 参数 | 环境变量 | 默认值 |
| --- | --- | --- |
| `-addr` | `MWR_ADDR` | `0.0.0.0:8090` |
| `-music` | `MWR_MUSIC_DIR` | `~/Music`、`~/音乐`、`~/music` 中第一个存在的目录；都不存在时使用 `music` |
| `-cache` | `MWR_CACHE_DIR` | `$XDG_CACHE_HOME/mwr`，未设置时 `~/.cache/mwr` |
| `-name` | `MWR_APP_NAME` | `音乐网页跑` |
| `-base-path` | `MWR_BASE_PATH` | `/` |
| `-cors-origin` | `MWR_CORS_ORIGIN` | `*` |
| `-memory-mb` | `MWR_MEMORY_MB` | `40` |
| `-lyrics-min-lines` | `MWR_LYRICS_MIN_LINES` | `3` |
| `-watch` | `MWR_WATCH` | `true` |
| `-watch-debounce` | `MWR_WATCH_DEBOUNCE` | `1.5s` |
| `-warm` | `MWR_WARM` | `false` |
| `-warm-url` | `MWR_WARM_URL` | 空 |
| `-warm-max-mb` | `MWR_WARM_MAX_MB` | `0` |
| `-warm-budget-mb` | `MWR_WARM_BUDGET_MB` | `0` |
| `-warm-concurrency` | `MWR_WARM_CONCURRENCY` | `1` |
| `-warm-timeout` | `MWR_WARM_TIMEOUT` | `10m` |
| `-warm-top` | `MWR_WARM_TOP` | `20` |
| `-warm-interval` | `MWR_WARM_INTERVAL` | `6h` |
| `-log-level` | `MWR_LOG_LEVEL` | `info` |

`-memory-mb 0` 关闭 Go 堆软限制；`-cors-origin` 为空时禁用 CORS；`-lyrics-min-lines 0` 不设歌词行数下限；`-watch=false` 关闭文件监听，`-watch-debounce` 控制连续文件事件合并后的静默时间；`-warm-max-mb 0` 不限制单曲大小；`-warm-budget-mb 0` 不限制单轮预热总下载量。`-warm-concurrency` 会被限制在 `1–4`，`-lyrics-min-lines`、`-warm-max-mb`、`-warm-budget-mb` 为负数时按 `0` 处理，`-warm-timeout` 非正数时回退到 `10m`，`-warm-interval` 非正数时回退到 `6h`，`-warm-top 0` 表示不选曲预热。

示例：

```bash
MWR_MUSIC_DIR=/srv/music \
MWR_CACHE_DIR=/var/cache/mwr \
MWR_ADDR=127.0.0.1:8090 \
./bin/mwr
```

查看版本：

```bash
./bin/mwr -version
```

曲库变化会自动重扫；需要强制重扫时可发送 `SIGHUP`：

```bash
kill -HUP "$(pgrep -x mwr)"
```

### CDN 预热

CDN 预热默认关闭，部署或进程启动后也不会立即执行。开启后，后台调度器每隔 `-warm-interval` 运行一次，按最近 7 天播放次数排序，选出仍在曲库中的 TOP `-warm-top`（默认 20）首曲目。服务启动后的第一轮预热等待一个完整间隔；`SIGHUP` 只重扫曲库，不触发预热。没有 7 天内播放记录时不会预热任何曲目。

```bash
MWR_WARM=1 \
MWR_WARM_URL=https://music.example.com \
MWR_WARM_INTERVAL=6h \
MWR_WARM_TOP=20 \
MWR_WARM_BUDGET_MB=600 \
MWR_WARM_CONCURRENCY=1 \
./bin/mwr
```

`-warm-url` 必须是不带查询参数和锚点的 `http://` 或 `https://` 地址；如果站点部署在子路径，直接写完整前缀，例如 `https://music.example.com/music/`。预热请求会带上音频版本参数 `v`。

预热请求的行为：

- 先发一次普通 `GET`。如果响应头 `EO-Cache-Status`、`X-Cache-Status`、`X-Cache`、`CF-Cache-Status` 等显示 `HIT`，或 `Age > 0`，说明 CDN 已有对象，立即关闭响应体，不再传输音频。
- 只有未命中时才完整读取响应体，让 CDN 缓存完整对象。并发数限制在 1–4，同一时间只运行一轮。
- `-warm-max-mb` 控制单曲上限，`-warm-budget-mb` 控制单轮总下载预算；超限曲目计入 `skipped`。非 2xx、返回 HTML 或读取失败会写入 warn 日志后继续。

只请求 `Range` 前缀或在收到响应头后立即断开，不能保证 CDN 提交完整对象：部分 CDN 会丢弃未完成回源，部分只缓存分片，行为依赖厂商和配置。因此本实现只在确认 `HIT` 时中断，未命中时仍完整读取。若曲库规模明显增大，更优做法是调用 CDN 厂商的缓存预热 API（例如 EdgeOne 的预热接口），由 CDN 侧回源，源站只提交 URL 列表、不占用本机下行带宽。

前端另有独立的“下一首”预热：当前曲目播放到剩余 15 秒后，按实际切歌顺序预取下一首的大封面和歌词。音频由 `mwr-sw.js` 发起严格的 `Range: bytes=0-(min(ceil(文件大小/4), 10 MiB)-1)` 请求，确保切歌前不会多读；切到目标曲目时再从该偏移继续 Range 补流，由 Service Worker 拼成一条连续响应转发给 `<audio>`。暂停或 304 不取消也不判失败；切到其他曲目或页面隐藏会取消。预取或补流遇到可重试错误时，会在同一 state 内从已收偏移续传，最多尝试 3 次；重试耗尽后才回退为普通请求。Service Worker 不可用时回退为普通前缀预取。

播放计数保存在 `<cache>/playcounts.json`，采用 7 天滚动窗口。该文件位于缓存目录，使用临时文件加原子重命名写入；缓存目录被清空或指向临时目录时，播放统计也会丢失。

## 音乐与元数据

支持扩展名：

`.mp3`、`.flac`、`.m4a`、`.aac`、`.ogg`、`.oga`、`.opus`、`.wav`、`.weba`

读取规则：

- 封面：ID3 APIC、FLAC PICTURE、MP4 `covr` 等标签内嵌图。
- 歌词：ID3 `USLT`/`SYNCEDLYRICS`、FLAC/Vorbis `LYRICS`/`UNSYNCEDLYRICS`、MP4 `©lyr` 等。
- WAV：读取 `LIST/INFO` 中的 `INAM`、`IART`、`IPRD`、`IAAR`、`IMUS`、`IGNR`、`ICRD`、`ITRK`/`IPRT`、`IDIS`、`ICMT`、`ILYR` 等字段；若文件带 `ID3 ` 块，同时读取其中的 APIC 封面、USLT/SYNCEDLYRICS 歌词和完整 ID3 标签。INFO 文本支持 UTF-8、带 BOM 的 UTF-16 和 Windows-1252。
- WEBA（WebM 容器）：读取 Segment Info 的 `Title`、`Tags` 下的 `TITLE`、`ARTIST`、`ALBUM`、`ALBUM_ARTIST`、`COMPOSER`、`GENRE`、`DATE_RELEASED`、`TRACK_NUMBER`、`DISC_NUMBER`、`LYRICS` 等标签，以及 `Attachments` 中的 JPEG、PNG、WebP、GIF 封面附件；存在多个附件时优先选择文件名或 MIME 含 cover/front/album 的图片。
- LRC：解析 `[mm:ss.xx]`、`[offset:]`、同一时间戳的双语行和增强型逐字标签。
- 无时间戳的纯文本歌词按静态文本显示。
- 有效歌词行数少于 `-lyrics-min-lines`（默认 `3`）时，该曲目按无歌词纯音乐处理；双语同时间戳行计为一行，空行与 LRC 元数据行不计入。
- 不从文件夹读取 `.lrc` 旁车文件；需求以“音乐文件内嵌 lrc”为准。

服务启动时会顺序扫描标签，封面原始图与歌词文本写入磁盘缓存。封面按需生成 192px 缩略图和 720px 大图，最多同时处理两张，避免低内存设备出现并发峰值；解码失败或尺寸超出预算时直接回源缓存中的原始封面。
前端在曲目开始播放时预取歌词；进入歌词页时优先使用内存或进行中的请求，未命中才按需加载。

WAV 与 WEBA 的自定义解析器只读取有限的元数据块；解析失败或没有可用标签时会回退到 `dhowden/tag`，仍无标签则使用文件名。

## 目录结构

```text
main.go                     HTTP 服务、配置、信号与优雅退出
internal/library/           扫描、文件监听、标签读取、WAV/WebM 元数据、缓存索引
internal/playcount/         7 天滚动播放计数与 Top 排名
internal/artwork/           封面缩略图
internal/server/            路由、缓存头、Range、JSON API
internal/warm/              CDN 音频预热
web/src/                    Preact 界面、歌词、CAVA、主题
web/public/mwr-sw.js        音频预取续流与媒体请求接管
deploy/                     systemd 与 Nginx 示例
scripts/browser-smoke.mjs   可选的无头浏览器回归脚本
.github/workflows/release.yml  多架构构建与 GitHub Release
```

## API

```text
GET /api/library
GET /api/tracks/{id}/cover?size=thumb|large
GET /api/tracks/{id}/lyrics
GET /api/tracks/{id}/audio
POST /api/tracks/{id}/play
GET /healthz
```

`GET /api/library` 的每首曲目同时返回源文件版本 `revision` 和封面缓存版本 `coverRevision`。
`POST /api/tracks/{id}/play` 记录一次播放并返回 `204`，无请求体；曲目不存在时返回 `404`。

缓存策略：

| 路径 | 缓存 |
| --- | --- |
| `/assets/*` | `public, max-age=31536000, immutable` |
| `/` 与 `index.html` | `no-cache` |
| 其它静态文件（如 `favicon.ico`） | 1 天 + ETag |
| `/healthz` | `no-store` |
| `/api/library` | `no-cache` + ETag |
| `/api/tracks/*/cover` | 7 天 + ETag，`immutable`，URL 带封面版本参数 |
| `/api/tracks/*/cover`（无真实封面） | `404` + `no-store` |
| `/api/tracks/*/lyrics` | 1 天 + ETag |
| `/api/tracks/*/audio` | 1 天 + ETag，`immutable`，支持 Range |
| `/api/tracks/*/play` | `no-store` |

封面 URL 的 `v` 使用 `coverRevision`，音频和歌词 URL 的 `v` 使用源文件 `revision`。无真实封面时不生成占位图，接口返回 `404` 且禁止缓存；前端使用固定 DOM/CSS 唱片模板。

## 部署

### systemd

示例单元在 `deploy/mwr.service`。默认假设：

- 程序：`/opt/mwr/mwr`
- 音乐：`/srv/music`
- 缓存：`/var/cache/mwr`
- 运行用户：`mwr`
- 监听：`127.0.0.1:8090`，由 Caddy/Nginx/EdgeOne 对外

创建用户和目录后，按本机策略安装：

```bash
pkexec /usr/bin/install -Dm755 bin/mwr /opt/mwr/mwr
pkexec /usr/bin/install -Dm644 deploy/mwr.service /etc/systemd/system/mwr.service
pkexec /usr/bin/systemctl daemon-reload
pkexec /usr/bin/systemctl enable --now mwr
```

修改曲库后无需重启：

```bash
pkexec /usr/bin/systemctl reload mwr
```

### 反向代理

Nginx 示例见 `deploy/nginx-mwr.conf`。它对音频保留 Range 与 `If-Range`，关闭响应缓冲，让长音频按需回源。

## CDN

页面可直接由 CDN 回源整个站点，也可以只把 Vite 静态资源放上 CDN。

### 整站回源

推荐。把 CDN 域名回源到 Nginx 或 Go 服务，保留源站响应头即可。重要设置：

- 保留查询字符串，封面/音频 URL 带文件版本参数，文件更新会自动失效。
- 开启 Range 透传和分片回源。
- 不要缓存 `/`、`/api/library`、`/healthz`。
- 封面缓存 7 天，音频缓存 1 天；若希望手动刷新，可在更新后按 URL 预热/清除。
- 保留 `Access-Control-Allow-Origin`，否则浏览器无法用封面 Canvas 取色。

### 独立静态资源 CDN

构建时指定资源前缀：

```bash
cd web
MWR_PUBLIC_BASE='https://cdn.example.com/mwr/' npm run build
cd ..
```

然后把 `web/dist/` 下的内容上传到 CDN 对应路径，并且仍由 Go 提供相同路径下的 `index.html`。前端 API 始终相对页面地址解析，因此 API 不会误发到静态 CDN。若站点部署在子路径：

```bash
cd web
MWR_PUBLIC_BASE=/music/ npm run build
cd ..
./bin/mwr -base-path /music/
```

## 资源与安全

- 这是公共播放器，没有内置登录或上传功能。若不应公开，请在反向代理层加 Basic Auth、IP 白名单或访问策略。
- 不跟随音乐目录中的符号链接，避免通过链接暴露曲库之外的文件。
- API 不返回绝对路径；音频与封面只能通过稳定 track ID 访问。
- TLS 建议在反向代理/CDN 终止。
- `MemoryMax=64M` 是 systemd cgroup 硬上限，`-memory-mb 40` 是 Go 堆软上限；如果曲库封面极大，先观察 `VmHWM` 再放宽。

## 已知边界

- 自动刷新依赖 inotify；网络文件系统或其他收不到 inotify 事件的挂载仍需 `SIGHUP` 或重启。前端不使用推送，新曲库在刷新页面后显示；空曲库或连接失败时页面会提供“重新扫描”或“重新连接”按钮。播放列表按曲目 ID 保存，曲库重排不会改变已有播放顺序。
- 读取的是标签内嵌歌词；不扫描同名 `.lrc` 文件。
- 音频按扩展名扫描；WebM 容器目前只识别 `.weba`，不会扫描 `.webm`。
- 裸 AAC 通常没有标签结构；这类文件在没有可识别标签时会回退到文件名。
- 目标浏览器的音频格式支持决定实际播放：现代 Chrome/Firefox 对 MP3、FLAC、Ogg/Opus、M4A 支持较好。
