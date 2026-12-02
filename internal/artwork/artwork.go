package artwork

import (
	"bytes"
	"fmt"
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
		serveMissingCover(w)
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
		serveMissingCover(w)
		return
	}

	w.Header().Set("Content-Type", mimeType)
	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	w.WriteHeader(http.StatusOK)
	if r.Method != http.MethodHead {
		_, _ = w.Write(data)
	}
}

func serveMissingCover(w http.ResponseWriter) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Del("ETag")
	w.WriteHeader(http.StatusNotFound)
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
