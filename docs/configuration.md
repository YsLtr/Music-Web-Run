# 配置与部署

## 构建

依赖版本：

- Go 1.26+
- Node.js 20.19+ 与 npm

常用构建命令：

```bash
make deps
make build
make build-all
```

`make build` 先在 `web/` 中执行 Vite 构建，再以 `CGO_ENABLED=0` 编译 `bin/mwr`。`make build-all` 生成 Linux amd64、arm64 与 armv7 静态链接产物：

```text
bin/mwr-linux-amd64
bin/mwr-linux-arm64
bin/mwr-linux-armv7
```

本机缺少 Go 时可执行 `make bootstrap-go`。该目标从 Go 官方下载 `make bootstrap-go` 所指定版本的工具链至 `.tools/go`。

## 运行时配置

除 `-version` 外，每个命令行参数均有对应的 `MWR_*` 环境变量。命令行参数优先于环境变量。

| 参数 | 环境变量 | 默认值 | 语义 |
| --- | --- | --- | --- |
| `-addr` | `MWR_ADDR` | `0.0.0.0:8090` | HTTP 监听地址 |
| `-music` | `MWR_MUSIC_DIR` | `~/Music`、`~/音乐`、`~/music` 中首个存在的目录；均不存在时为 `music` | 音乐根目录 |
| `-cache` | `MWR_CACHE_DIR` | `$XDG_CACHE_HOME/mwr`；未设置时为 `~/.cache/mwr` | 封面、歌词、缩略图与播放统计目录 |
| `-name` | `MWR_APP_NAME` | `音乐网页跑` | 公共应用名称 |
| `-base-path` | `MWR_BASE_PATH` | `/` | URL 前缀，例如 `/music/` |
| `-cors-origin` | `MWR_CORS_ORIGIN` | `*` | `Access-Control-Allow-Origin`；空值禁用 CORS |
| `-memory-mb` | `MWR_MEMORY_MB` | `40` | Go 堆软上限；`0` 禁用 |
| `-lyrics-min-lines` | `MWR_LYRICS_MIN_LINES` | `3` | 有效歌词行阈值 |
| `-watch` | `MWR_WATCH` | `true` | 监听曲库变化并自动重扫 |
| `-watch-debounce` | `MWR_WATCH_DEBOUNCE` | `1.5s` | 文件事件合并的静默窗口 |
| `-warm` | `MWR_WARM` | `false` | 启用基于播放热度的 CDN 预热 |
| `-warm-url` | `MWR_WARM_URL` | 空 | CDN 站点基础 URL |
| `-warm-max-mb` | `MWR_WARM_MAX_MB` | `0` | 单曲大小上限；`0` 不限制 |
| `-warm-budget-mb` | `MWR_WARM_BUDGET_MB` | `0` | 单轮下载总量上限；`0` 不限制 |
| `-warm-concurrency` | `MWR_WARM_CONCURRENCY` | `1` | 预热并发数，限制为 1 至 4 |
| `-warm-timeout` | `MWR_WARM_TIMEOUT` | `10m` | 单曲预热超时 |
| `-warm-top` | `MWR_WARM_TOP` | `20` | 每轮预热的最高热度曲目数量 |
| `-warm-interval` | `MWR_WARM_INTERVAL` | `6h` | 预热间隔；首轮等待完整间隔 |
| `-log-level` | `MWR_LOG_LEVEL` | `info` | `debug`、`info`、`warn` 或 `error` |

配置校验规则：

- 负数 `-memory-mb`、`-lyrics-min-lines`、`-warm-max-mb`、`-warm-budget-mb` 与 `-warm-top` 按 `0` 处理。
- 非正数 `-watch-debounce` 回退到默认值。
- 非正数 `-warm-timeout` 回退到 10 分钟。
- 非正数 `-warm-interval` 回退到 6 小时。
- `-warm-top 0` 不选择曲目。
- `-warm-concurrency` 小于 1 时提升为 1，大于 4 时截断为 4。
- 启用预热但 `-warm-url` 为空时，预热器保持关闭并记录警告。

`-warm-url` 必须是合法的 `http://` 或 `https://` 基础地址，且不得包含查询参数或片段。部署在子路径时直接提供完整前缀，例如 `https://music.example.com/music/`。

## 运行示例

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

强制重扫：

```bash
kill -HUP "$(pgrep -x mwr)"
```

`SIGHUP` 仅刷新曲库索引，不会触发 CDN 预热。

## CDN 预热

预热默认关闭，进程启动后不会立即执行。启用示例：

```bash
MWR_WARM=1 \
MWR_WARM_URL=https://music.example.com \
MWR_WARM_INTERVAL=6h \
MWR_WARM_TOP=20 \
MWR_WARM_BUDGET_MB=600 \
MWR_WARM_CONCURRENCY=1 \
./bin/mwr
```

每轮从最近 7 天播放记录中选择仍在曲库中的热门曲目。无播放记录时不执行预热。服务会检查常见 CDN 缓存状态响应头与 `Age`；仅在确认缓存命中时提前关闭响应体，未命中时完整读取对象。行为与算法见[系统架构](architecture.md)。

## systemd

示例单元位于 `deploy/mwr.service`，默认约定：

- 二进制：`/opt/mwr/mwr`
- 音乐目录：`/srv/music`
- 缓存目录：`/var/cache/mwr`
- 运行用户：`mwr`
- 监听地址：`127.0.0.1:8090`

示例单元启用文件系统与能力限制，并将 cgroup 内存上限设为 64 MiB。`-memory-mb 40` 与 `GOMEMLIMIT=40MiB` 是 Go 运行时软限制；大尺寸封面场景应根据实际 `VmHWM` 调整两个值。

推荐安装流程：

```bash
pkexec /usr/bin/install -Dm755 bin/mwr /opt/mwr/mwr
pkexec /usr/bin/install -Dm644 deploy/mwr.service /etc/systemd/system/mwr.service
pkexec /usr/bin/systemctl daemon-reload
pkexec /usr/bin/systemctl enable --now mwr
```

曲库重扫可通过以下方式触发：

```bash
pkexec /usr/bin/systemctl reload mwr
```

## Nginx

示例配置位于 `deploy/nginx-mwr.conf`。该配置显式转发 `Range` 与 `If-Range`，关闭响应缓冲和请求缓冲，并将代理读取超时设为 1 小时，适合长音频按需回源。

若反向代理自行管理跨源策略，应保留封面响应的 CORS 头，以支持浏览器 Canvas 取色。

## CDN

### 整站回源

推荐将 CDN 回源到 Nginx 或 MWR 服务，并保留源站缓存头。配置要求：

- 保留查询字符串，使封面与音频 URL 的版本参数生效。
- 透传 Range 请求并启用分片回源。
- 不缓存 `/`、`/api/library` 与 `/healthz`。
- 封面缓存 7 天，音频缓存 1 天；文件变化后由版本参数自动失效。
- 保留 `Access-Control-Allow-Origin`。

### 独立静态资源 CDN

可通过 `MWR_PUBLIC_BASE` 指定 Vite 资源前缀：

```bash
cd web
MWR_PUBLIC_BASE='https://cdn.example.com/mwr/' npm run build
```

随后将 `web/dist/` 内容上传至 CDN 对应路径。Go 服务仍需提供同一路径下的 `index.html`。API 相对页面地址解析，不会发送到静态资源 CDN。

子路径部署示例：

```bash
cd web
MWR_PUBLIC_BASE=/music/ npm run build
cd ..
./bin/mwr -base-path /music/
```

## 安全与运行边界

- 服务不包含认证、授权或上传功能。非公开部署应在反向代理层配置身份认证、IP 白名单或访问策略。
- TLS 应在反向代理或 CDN 终止。
- 曲库扫描不跟随符号链接，API 不返回绝对文件路径。
- API 仅通过稳定曲目 ID 暴露媒体资源，但知道 ID 的客户端仍可获取对应音频。
- 缓存目录包含可重建的封面与歌词，以及不可从源文件重建的播放统计。
- 文件监听依赖 inotify 或兼容机制；事件不可靠时使用 `SIGHUP`。
- 前端不接收服务端推送；索引更新后需要刷新页面显示新曲库。
- 播放列表按曲目 ID 保存，曲库排序变化不会改变已有播放顺序。
