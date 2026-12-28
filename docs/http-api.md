# HTTP API

## 路径与前缀

默认使用站点根路径 `/`。配置 `-base-path /music/` 后，所有 API、静态资源和健康检查均位于该前缀下。访问无尾斜杠的前缀路径时，服务端返回永久重定向并保留查询参数。

前端通过页面基准 URL 解析 API 地址，因此在子路径部署及静态资源使用独立 CDN 时，API 请求仍指向页面所在源站。

## 路由

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/api/library` | 获取完整曲库快照 |
| `GET` | `/api/tracks/{id}/cover?size=thumb\|large` | 获取封面 |
| `GET` | `/api/tracks/{id}/lyrics` | 获取内嵌歌词 |
| `GET` | `/api/tracks/{id}/audio` | 获取音频流 |
| `POST` | `/api/tracks/{id}/play` | 记录一次播放 |
| `GET` | `/healthz` | 获取服务与索引状态 |
| `GET` | `/` 与其他静态路径 | 获取嵌入式前端资源 |

`GET` 路由同时响应 `HEAD`。除静态资源和预检请求外，不支持其他方法。

## 曲库响应

`GET /api/library` 返回完整 JSON 快照：

```json
{
  "app": "音乐网页跑",
  "version": "0.4.5",
  "generatedAt": "2026-01-02T03:04:05Z",
  "count": 1,
  "totalBytes": 73400320,
  "tracks": [
    {
      "id": "a1b2c3d4e5f60718293a",
      "title": "Example",
      "artist": "Artist",
      "album": "Album",
      "albumArtist": "Album Artist",
      "year": 2026,
      "trackNumber": 1,
      "discNumber": 1,
      "format": "FLAC",
      "bytes": 73400320,
      "hasCover": true,
      "hasLyrics": true,
      "revision": "source-version",
      "coverRevision": "cover-version"
    }
  ]
}
```

可选标签字段在无值时省略。`generatedAt` 使用 RFC 3339 格式。索引尚未完成时返回 `503 Service Unavailable`：

```json
{
  "error": "library is still loading"
}
```

## 封面

`GET /api/tracks/{id}/cover` 的 `size` 参数接受 `thumb` 与 `large`；省略或传入其他值时按 `thumb` 处理，分别生成 192 px 与 720 px 的居中裁剪 JPEG。

有真实封面时返回图片字节。无封面、曲目不存在或图片无法读取时返回 `404`。无封面响应使用 `Cache-Control: no-store`，且不返回 ETag。客户端在 URL 中附加 `v=<coverRevision>`，用于与 CDN 和浏览器缓存协调失效。

## 歌词

`GET /api/tracks/{id}/lyrics` 返回 JSON：

```json
{
  "format": "lrc",
  "content": "[00:00.00]Example lyric"
}
```

曲目不存在、未内嵌歌词或有效歌词行数低于阈值时返回 `404`。缓存文件读取失败时返回 `500`。

## 音频流

`GET /api/tracks/{id}/audio` 返回源音频流。接口支持标准 HTTP Range：

- 带有效 `Range` 的请求返回 `206 Partial Content`
- 越界区间按 `http.ServeContent` 规则返回 `416`
- `If-Range` 可使用响应 ETag 或修改时间
- 响应包含 `Accept-Ranges: bytes`

WAV 文件在可确定单个 `data` 块终点时只暴露该块结束前的字节，并同步修正 RIFF 长度。其他格式或结构不符合约束的 WAV 返回完整源文件。

源文件无法打开或曲目不存在时返回 `404`。文件元数据读取失败时返回 `500`。

## 播放记录

`POST /api/tracks/{id}/play` 无请求体。曲目存在时记录当前时间并返回 `204 No Content`；播放统计写入失败不会改变响应状态，仅记录警告日志。曲目不存在时返回 `404`。

客户端仅在媒体进入实际播放状态后调用该接口。暂停、拖动、缓冲恢复与重试不产生额外记录。

## 健康检查

`GET /healthz` 始终返回 `200`，响应体示例如下：

```json
{
  "status": "ok",
  "tracks": 120
}
```

索引尚未完成时，`status` 为 `loading`，`tracks` 为 `0`。健康检查不探测源音频文件的可读性。

## 缓存与条件请求

| 资源 | 缓存策略 | 验证器 |
| --- | --- | --- |
| `assets/*` | `public, max-age=31536000, immutable` | 内容哈希 ETag |
| `/`、`index.html` | `no-cache` | 内容哈希 ETag |
| 其他静态资源 | `public, max-age=86400` | 内容哈希 ETag |
| `/healthz` | `no-store` | 无 |
| `/api/library` | `no-cache` | 快照时间 ETag |
| 封面 | `public, max-age=604800, immutable` | 封面版本 ETag |
| 无封面 | `no-store` | 无 |
| 歌词 | `public, max-age=86400` | 源文件版本 ETag |
| 音频 | `public, max-age=86400, immutable` | 源文件版本 ETag |
| 播放记录 | `no-store` | 无 |

JSON 响应体不小于 1024 字节且请求未携带 `Range` 时，服务端根据 `Accept-Encoding` 提供 gzip，并写入 `Vary: Accept-Encoding`。ETag 匹配 `If-None-Match` 时返回 `304 Not Modified`。

URL 中的 `v` 参数由前端生成，服务端不依赖该参数查找资源；实际版本语义由曲目快照和 ETag 决定。

## 错误响应

API 错误使用 JSON：

```json
{
  "error": "track not found"
}
```

常见状态码包括 `404`、`416`、`500` 与 `503`。响应不会返回音乐文件的绝对路径。

## CORS

默认 `Access-Control-Allow-Origin: *`。将 `-cors-origin` 或 `MWR_CORS_ORIGIN` 设为空值可禁用跨源响应头；设为特定源时，服务端添加 `Vary: Origin`。

预检请求返回 `204`，允许的方法为 `GET, HEAD, POST, OPTIONS`，允许的请求头为 `Range, If-None-Match, Content-Type`，预检缓存时间为 86400 秒。封面 Canvas 取色要求封面响应保留 CORS 头。

## 通用响应头

所有响应附带以下安全头：

```text
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
X-Frame-Options: SAMEORIGIN
Cross-Origin-Resource-Policy: cross-origin
Permissions-Policy: camera=(), microphone=(), geolocation=()
```
