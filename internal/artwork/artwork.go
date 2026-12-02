package artwork

import (
	"bytes"
	"fmt"
	"html"
	"image"
	"image/color"
	"image/jpeg"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"unicode"

	_ "image/gif"
	_ "image/png"

	"github.com/YsLtr/music-web-run/internal/library"

	xdraw "golang.org/x/image/draw"
	_ "golang.org/x/image/webp"
)

const maxDecodePixels = 24_000_000

type Processor struct {
	cacheDir string
	logger   *slog.Logger
	sem      chan struct{}
	locks    sync.Map
}

func NewProcessor(cacheDir string, logger *slog.Logger) *Processor {
	return &Processor{
		cacheDir: cacheDir,
		logger:   logger,
		sem:      make(chan struct{}, 2),
	}
}

func (p *Processor) Serve(w http.ResponseWriter, r *http.Request, track *library.Track) {
	pixels := 192
	if r.URL.Query().Get("size") == "large" {
		pixels = 720
	}

	if !track.HasCover || track.CoverPath == "" {
		p.servePlaceholderNoCache(w, track, pixels)
		return
	}

	etag := fmt.Sprintf(`"art-%s-%d"`, artworkRevision(track), pixels)
	w.Header().Set("Cache-Control", "public, max-age=604800, immutable")
	w.Header().Set("ETag", etag)
	if etagMatches(r, etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}

	data, mimeType, err := p.loadOrCreate(r, track, pixels)
	if err != nil {
		p.logger.Warn("artwork processing failed", "track", track.ID, "error", err)
		p.servePlaceholderNoCache(w, track, pixels)
		return
	}

	w.Header().Set("Content-Type", mimeType)
	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	w.WriteHeader(http.StatusOK)
	if r.Method != http.MethodHead {
		_, _ = w.Write(data)
	}
}

func (p *Processor) servePlaceholderNoCache(w http.ResponseWriter, track *library.Track, pixels int) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Del("ETag")
	p.servePlaceholder(w, track, pixels)
}

func artworkRevision(track *library.Track) string {
	if track.CoverRevision != "" {
		return track.CoverRevision
	}
	return track.Revision
}

func (p *Processor) loadOrCreate(r *http.Request, track *library.Track, pixels int) ([]byte, string, error) {
	cacheKey := track.ID + "-" + artworkRevision(track)
	cachePath := filepath.Join(p.cacheDir, library.ThumbsDir, fmt.Sprintf("%s-%d.jpg", cacheKey, pixels))

	if data, err := os.ReadFile(cachePath); err == nil {
		return data, "image/jpeg", nil
	}

	lockValue, _ := p.locks.LoadOrStore(cachePath, &sync.Mutex{})
	lock := lockValue.(*sync.Mutex)
	lock.Lock()
	defer lock.Unlock()

	if data, err := os.ReadFile(cachePath); err == nil {
		return data, "image/jpeg", nil
	}

	select {
	case p.sem <- struct{}{}:
		defer func() { <-p.sem }()
	case <-r.Context().Done():
		return nil, "", r.Context().Err()
	}

	source, err := os.Open(track.CoverPath)
	if err != nil {
		return nil, "", err
	}
	defer source.Close()

	config, _, err := image.DecodeConfig(source)
	if err != nil {
		return p.loadRaw(track)
	}
	if config.Width <= 0 || config.Height <= 0 || int64(config.Width)*int64(config.Height) > maxDecodePixels {
		p.logger.Warn("artwork dimensions exceed resize budget", "track", track.ID, "width", config.Width, "height", config.Height)
		return p.loadRaw(track)
	}
	if _, err := source.Seek(0, 0); err != nil {
		return nil, "", err
	}

	img, _, err := image.Decode(source)
	if err != nil {
		return p.loadRaw(track)
	}

	background := image.NewRGBA(image.Rect(0, 0, pixels, pixels))
	xdraw.Draw(background, background.Bounds(), &image.Uniform{C: color.RGBA{R: 17, G: 19, B: 22, A: 255}}, image.Point{}, xdraw.Src)
	xdraw.CatmullRom.Scale(background, background.Bounds(), img, centerSquare(img.Bounds()), xdraw.Over, nil)

	quality := 84
	if pixels > 192 {
		quality = 88
	}
	var encoded bytes.Buffer
	if err := jpeg.Encode(&encoded, background, &jpeg.Options{Quality: quality}); err != nil {
		return p.loadRaw(track)
	}

	if err := writeAtomic(cachePath, encoded.Bytes()); err != nil {
		p.logger.Warn("cannot persist thumbnail", "track", track.ID, "error", err)
	}
	return encoded.Bytes(), "image/jpeg", nil
}

func (p *Processor) loadRaw(track *library.Track) ([]byte, string, error) {
	data, err := os.ReadFile(track.CoverPath)
	if err != nil {
		return nil, "", err
	}
	mimeType := track.CoverMIME
	if mimeType == "" {
		mimeType = http.DetectContentType(data)
	}
	return data, mimeType, nil
}

func (p *Processor) servePlaceholder(w http.ResponseWriter, track *library.Track, pixels int) {
	svg := placeholderSVG(track, pixels)
	w.Header().Set("Content-Type", "image/svg+xml; charset=utf-8")
	w.Header().Set("Content-Length", strconv.Itoa(len(svg)))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(svg)
}

func placeholderSVG(track *library.Track, pixels int) []byte {
	hue := 188 + hashHue(track.ID)%38
	initial := "♪"
	for _, value := range track.Title {
		if !unicode.IsSpace(value) {
			initial = string(value)
			break
		}
	}
	accent := fmt.Sprintf("hsl(%d 64%% 62%%)", hue)
	deep := fmt.Sprintf("hsl(%d 45%% 20%%)", (hue+24)%360)
	title := html.EscapeString(initial)

	svg := fmt.Sprintf(`<svg xmlns="http://www.w3.org/2000/svg" width="%d" height="%d" viewBox="0 0 100 100" role="img" aria-label="Default cover">
<defs>
<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
<stop offset="0" stop-color="%s"/><stop offset="1" stop-color="%s"/>
</linearGradient>
<radialGradient id="glow" cx=".75" cy=".18" r=".8">
<stop offset="0" stop-color="#f2dfb8" stop-opacity=".42"/><stop offset="1" stop-color="#101316" stop-opacity="0"/>
</radialGradient>
<linearGradient id="shine" x1="0" y1="0" x2="1" y2="1">
<stop offset="0" stop-color="#fff" stop-opacity=".22"/><stop offset=".5" stop-color="#fff" stop-opacity=".02"/><stop offset="1" stop-color="#000" stop-opacity=".22"/>
</linearGradient>
</defs>
<rect width="100" height="100" rx="3" fill="url(#bg)"/>
<rect width="100" height="100" rx="3" fill="url(#glow)"/>
<circle cx="50" cy="50" r="35" fill="#0d1114" fill-opacity=".72" stroke="#f6ead5" stroke-opacity=".14" stroke-width=".45"/>
<circle cx="50" cy="50" r="28" fill="none" stroke="#f6ead5" stroke-opacity=".1" stroke-width=".35"/>
<circle cx="50" cy="50" r="22" fill="none" stroke="#f6ead5" stroke-opacity=".08" stroke-width=".3"/>
<circle cx="50" cy="50" r="12.5" fill="%s"/>
<circle cx="50" cy="50" r="12.5" fill="url(#shine)"/>
<text x="50" y="55" text-anchor="middle" fill="#101316" font-family="ui-sans-serif, system-ui, sans-serif" font-size="10" font-weight="750">%s</text>
<path d="M79 83h10M84 78v10" stroke="#f6ead5" stroke-opacity=".48" stroke-width=".6" stroke-linecap="round"/>
<circle cx="17" cy="22" r="1.1" fill="#f6ead5" fill-opacity=".65"/>
</svg>`, pixels, pixels, accent, deep, accent, title)
	return []byte(svg)
}

func centerSquare(bounds image.Rectangle) image.Rectangle {
	width := bounds.Dx()
	height := bounds.Dy()
	if width < height {
		offset := (height - width) / 2
		return image.Rect(bounds.Min.X, bounds.Min.Y+offset, bounds.Max.X, bounds.Min.Y+offset+width)
	}
	offset := (width - height) / 2
	return image.Rect(bounds.Min.X+offset, bounds.Min.Y, bounds.Min.X+offset+height, bounds.Max.Y)
}

func writeAtomic(path string, data []byte) error {
	directory := filepath.Dir(path)
	temp, err := os.CreateTemp(directory, ".mwr-art-*")
	if err != nil {
		return err
	}
	tempPath := temp.Name()
	defer os.Remove(tempPath)
	if _, err := temp.Write(data); err != nil {
		temp.Close()
		return err
	}
	if err := temp.Chmod(0o600); err != nil {
		temp.Close()
		return err
	}
	if err := temp.Close(); err != nil {
		return err
	}
	return os.Rename(tempPath, path)
}

func hashHue(value string) int {
	var hash uint32 = 2166136261
	for index := 0; index < len(value); index++ {
		hash ^= uint32(value[index])
		hash *= 16777619
	}
	return int(hash % 360)
}

func etagMatches(r *http.Request, etag string) bool {
	header := strings.TrimSpace(r.Header.Get("If-None-Match"))
	if header == "" {
		return false
	}
	for _, candidate := range strings.Split(header, ",") {
		candidate = strings.TrimSpace(candidate)
		if candidate == "*" || candidate == etag || strings.TrimPrefix(candidate, "W/") == etag {
			return true
		}
	}
	return false
}
