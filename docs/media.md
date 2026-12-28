# 媒体与元数据

## 支持格式

曲库扫描按文件扩展名识别以下格式：

| 扩展名 | 内部格式标识 |
| --- | --- |
| `.mp3` | MP3 |
| `.flac` | FLAC |
| `.m4a` | M4A |
| `.aac` | AAC |
| `.ogg`、`.oga` | OGG |
| `.opus` | OPUS |
| `.wav` | WAV |
| `.weba` | WEBA |

WebM 容器仅识别 `.weba`，不会扫描 `.webm`。裸 AAC 文件通常缺少标准标签结构，无可用标签时使用文件名生成标题。

## 通用标签读取

服务端使用 `github.com/dhowden/tag` 读取 MP3、FLAC、M4A、OGG/Opus 等文件的通用标签，并映射以下字段：

- 标题
- 艺术家
- 专辑
- 专辑艺术家
- 年份
- 曲目号
- 碟号
- 内嵌封面
- 内嵌歌词

通用读取器失败时，曲目仍可凭文件名与文件属性进入索引。无法解析的文本会转换为有效 UTF-8，并合并多余空白。

## WAV 元数据

内置 WAV 解析器按 RIFF 块结构读取 `LIST/INFO` 与 `ID3 ` 块。支持的常见 INFO 字段包括：

- `INAM`：标题
- `IART`：艺术家
- `IPRD`：专辑
- `IAAR`：专辑艺术家
- `IMUS`：作曲者
- `IGNR`：流派
- `ICRD`：日期
- `ITRK`、`IPRT`：曲目号
- `IDIS`：碟号
- `ICMT`：注释
- `ILYR`：歌词

INFO 文本支持 UTF-8、带字节顺序标记的 UTF-16 与 Windows-1252。存在 `ID3 ` 块时，同时读取 APIC 封面、USLT/SYNCEDLYRICS 歌词及其他 ID3 标签。内置解析器未获得有效元数据时，回退到通用标签读取器。

## WEBA 元数据

内置 EBML/WebM 解析器读取以下元素：

- Segment Info 中的 `Title`
- Tags 中的 `TITLE`、`ARTIST`、`ALBUM`、`ALBUM_ARTIST`、`COMPOSER`、`GENRE`、`DATE_RELEASED`、`TRACK_NUMBER`、`DISC_NUMBER`、`LYRICS`
- Attachments 中的 JPEG、PNG、WebP、GIF 图片

解析器为文本、标签和附件设置独立大小上限，并限制 EBML 遍历深度与异常块尺寸。存在多个封面附件时，文件名或 MIME 类型包含 `cover`、`front`、`album` 的图片优先。

内置解析失败或未发现有效标签时，回退到通用标签读取器；仍无标签时使用文件名。

## 歌词解析

歌词仅从音频文件的内嵌标签读取，不扫描同目录 `.lrc` 文件。

客户端支持以下 LRC 结构：

- `[mm:ss]`、`[mm:ss.xx]` 与三位小数时间戳
- `[offset:]` 时间偏移
- 同一时间戳下的原文与翻译双行
- 增强型逐字时间标签
- 无时间戳的纯文本歌词

歌词行数统计忽略空行与 `[ar:]`、`[ti:]`、`[al:]`、`[by:]`、`[re:]`、`[ve:]`、`[length:]`、`[offset:]` 等元数据行。同一时间戳的双语行计为一行。有效歌词行数少于 `-lyrics-min-lines` 时，曲目被标记为无歌词纯音乐。

歌词文本按 UTF-8 输出。读取阶段移除 BOM 与 NUL 字节，统一换行格式，并将无效 UTF-8 替换为替换字符。

## 封面处理

封面上限为 20 MiB。原始封面按以下命名写入 `<cache>/covers`：

```text
<trackID>-<revision>.<extension>
```

支持的缓存图片格式包括 JPEG、PNG、WebP、GIF。封面 MIME 类型由标签声明、扩展名与内容嗅探共同确定。

封面接口提供两种尺寸：

| `size` | 输出 |
| --- | --- |
| 省略或 `thumb` | 192 × 192 JPEG，质量 84 |
| `large` | 720 × 720 JPEG，质量 88 |

生成流程执行居中正方形裁剪与 Catmull-Rom 缩放，背景填充色为 `#111316`。缩略图按需生成并写入 `<cache>/thumbs`，并发处理数限制为 2。解码像素数超过 24,000,000、格式解码失败或编码失败时，接口回退为原始封面缓存。

没有真实封面时不生成占位图，封面接口返回 `404` 且禁止缓存。前端使用固定的 DOM/CSS 唱片模板，不向 Media Session 提供占位封面。

## 歌词缓存

有效歌词上限为 2 MiB。歌词按以下命名写入 `<cache>/lyrics`：

```text
<trackID>-<revision>.lrc
```

歌词文件内容按文本保存，HTTP API 以 JSON 包装返回。曲目被删除、重命名或标签变化后，旧歌词由曲库重扫清理。

## 缓存一致性

源文件和封面缓存均使用基于修改时间与大小的版本标识。客户端在 URL 中附加 `v` 参数：

- 音频与歌词使用源文件 `revision`
- 封面使用 `coverRevision`

服务端同时返回基于相同版本的 ETag，并对封面与音频声明 `immutable`。源文件或封面发生变化时，版本与 ETag 同时变化，避免浏览器或 CDN 继续使用旧对象。
