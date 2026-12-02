package warm

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/YsLtr/music-web-run/internal/library"
)

type Options struct {
	BaseURL     string
	MaxBytes    int64
	Concurrency int
	Timeout     time.Duration
	Version     string
	Logger      *slog.Logger
}

type Warmer struct {
	baseURL     *url.URL
	maxBytes    int64
	concurrency int
	client      *http.Client
	logger      *slog.Logger
	userAgent   string
	running     atomic.Bool
}

func New(options Options) (*Warmer, error) {
	raw := strings.TrimSpace(options.BaseURL)
	if raw == "" {
		return nil, nil
	}

	baseURL, err := url.Parse(raw)
	if err != nil {
		return nil, fmt.Errorf("parse warm URL: %w", err)
	}
	if baseURL.Scheme != "http" && baseURL.Scheme != "https" {
		return nil, fmt.Errorf("warm URL must use http or https")
	}
	if baseURL.Host == "" {
		return nil, fmt.Errorf("warm URL must include a host")
	}
	if baseURL.RawQuery != "" || baseURL.Fragment != "" {
		return nil, fmt.Errorf("warm URL must not include a query or fragment")
	}
	baseURL.Path = strings.TrimRight(baseURL.Path, "/")

	concurrency := options.Concurrency
	if concurrency < 1 {
		concurrency = 1
	}
	if concurrency > 4 {
		concurrency = 4
	}
	timeout := options.Timeout
	if timeout <= 0 {
		timeout = 10 * time.Minute
	}
	logger := options.Logger
	if logger == nil {
		logger = slog.Default()
	}
	userAgent := "MWR-warmer"
	if options.Version != "" {
		userAgent += "/" + options.Version
	}

	return &Warmer{
		baseURL:     baseURL,
		maxBytes:    options.MaxBytes,
		concurrency: concurrency,
		client:      &http.Client{Timeout: timeout},
		logger:      logger,
		userAgent:   userAgent,
	}, nil
}

func (w *Warmer) Warm(ctx context.Context, tracks []library.Track) {
	if w == nil || len(tracks) == 0 {
		return
	}
	if !w.running.CompareAndSwap(false, true) {
		w.logger.Info("CDN warm already running; skipping")
		return
	}
	defer w.running.Store(false)

	started := time.Now()
	w.logger.Info("CDN warm started", "tracks", len(tracks), "concurrency", w.concurrency)

	jobs := make(chan library.Track)
	var workers sync.WaitGroup
	for i := 0; i < w.concurrency; i++ {
		workers.Add(1)
		go func() {
			defer workers.Done()
			for track := range jobs {
				w.warmTrack(ctx, track)
			}
		}()
	}

	skipped := 0
	for _, track := range tracks {
		if ctx.Err() != nil {
			break
		}
		if w.maxBytes > 0 && track.Bytes > w.maxBytes {
			skipped++
			continue
		}
		select {
		case jobs <- track:
		case <-ctx.Done():
		}
	}
	close(jobs)
	workers.Wait()

	w.logger.Info(
		"CDN warm finished",
		"elapsed", time.Since(started).Round(time.Second),
		"skipped", skipped,
	)
}

func (w *Warmer) warmTrack(ctx context.Context, track library.Track) {
	target := *w.baseURL
	target.Path = strings.TrimRight(target.Path, "/") + "/api/tracks/" + url.PathEscape(track.ID) + "/audio"
	query := target.Query()
	query.Set("v", track.Revision)
	target.RawQuery = query.Encode()

	request, err := http.NewRequestWithContext(ctx, http.MethodGet, target.String(), nil)
	if err != nil {
		w.logger.Warn("CDN warm request failed", "track", track.ID, "error", err)
		return
	}
	request.Header.Set("User-Agent", w.userAgent)
	request.Header.Set("Accept", "*/*")

	started := time.Now()
	response, err := w.client.Do(request)
	if err != nil {
		if ctx.Err() == nil {
			w.logger.Warn("CDN warm failed", "track", track.ID, "error", err)
		}
		return
	}
	defer response.Body.Close()

	written, err := io.Copy(io.Discard, response.Body)
	if err != nil {
		if ctx.Err() == nil {
			w.logger.Warn(
				"CDN warm read failed",
				"track", track.ID,
				"status", response.StatusCode,
				"bytes", written,
				"error", err,
			)
		}
		return
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		w.logger.Warn("CDN warm bad status", "track", track.ID, "status", response.StatusCode, "bytes", written)
		return
	}
	if strings.HasPrefix(strings.ToLower(response.Header.Get("Content-Type")), "text/html") {
		w.logger.Warn("CDN warm returned HTML", "track", track.ID, "bytes", written)
		return
	}

	w.logger.Debug(
		"CDN warm ok",
		"track", track.ID,
		"bytes", written,
		"elapsed", time.Since(started).Round(time.Millisecond),
	)
}
