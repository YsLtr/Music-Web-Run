package warm

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/YsLtr/music-web-run/internal/library"
)

type Options struct {
	BaseURL     string
	MaxBytes    int64
	BudgetBytes int64
	Concurrency int
	Timeout     time.Duration
	Version     string
	Logger      *slog.Logger
}

type Summary struct {
	Tracks    int
	Warmed    int
	CacheHits int
	Skipped   int
	Failed    int
	Bytes     int64
	Elapsed   time.Duration
}

type Warmer struct {
	baseURL     *url.URL
	maxBytes    int64
	budgetBytes int64
	concurrency int
	client      *http.Client
	logger      *slog.Logger
	userAgent   string
	running     atomic.Bool
}

type runBudget struct {
	limit     int64
	remaining atomic.Int64
}

type trackResult struct {
	written     int64
	cacheStatus string
	cacheHit    bool
	skipped     bool
	reason      string
	err         error
}

var cacheStatusHeaders = []string{
	"EO-Cache-Status",
	"X-Cache-Status",
	"X-Cache",
	"CF-Cache-Status",
	"X-Proxy-Cache",
	"X-Varnish-Cache",
	"X-Edge-Cache",
	"X-CDN-Cache",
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
		budgetBytes: options.BudgetBytes,
		concurrency: concurrency,
		client:      &http.Client{Timeout: timeout},
		logger:      logger,
		userAgent:   userAgent,
	}, nil
}

func (w *Warmer) Warm(ctx context.Context, tracks []library.Track) Summary {
	summary := Summary{Tracks: len(tracks)}
	if w == nil || len(tracks) == 0 {
		return summary
	}
	if !w.running.CompareAndSwap(false, true) {
		w.logger.Info("CDN warm already running; skipping")
		return summary
	}
	defer w.running.Store(false)

	started := time.Now()
	budget := newRunBudget(w.budgetBytes)
	w.logger.Info(
		"CDN warm started",
		"tracks", len(tracks),
		"concurrency", w.concurrency,
		"max_bytes", w.maxBytes,
		"budget_bytes", w.budgetBytes,
	)

	var warmed, cacheHits, skipped, failed, downloaded atomic.Int64
	jobs := make(chan library.Track)
	var workers sync.WaitGroup
	for i := 0; i < w.concurrency; i++ {
		workers.Add(1)
		go func() {
			defer workers.Done()
			for track := range jobs {
				result := w.warmTrack(ctx, track, budget)
				downloaded.Add(result.written)
				switch {
				case result.err != nil:
					failed.Add(1)
				case result.skipped:
					skipped.Add(1)
				case result.cacheHit:
					cacheHits.Add(1)
				default:
					warmed.Add(1)
				}
			}
		}()
	}

	for _, track := range tracks {
		if ctx.Err() != nil {
			break
		}
		if w.maxBytes > 0 && track.Bytes > w.maxBytes {
			skipped.Add(1)
			w.logger.Debug(
				"CDN warm skipped: track exceeds max size",
				"track", track.ID,
				"bytes", track.Bytes,
				"max_bytes", w.maxBytes,
			)
			continue
		}
		select {
		case jobs <- track:
		case <-ctx.Done():
		}
	}
	close(jobs)
	workers.Wait()

	summary.Warmed = int(warmed.Load())
	summary.CacheHits = int(cacheHits.Load())
	summary.Skipped = int(skipped.Load())
	summary.Failed = int(failed.Load())
	summary.Bytes = downloaded.Load()
	summary.Elapsed = time.Since(started)
	w.logger.Info(
		"CDN warm finished",
		"tracks", summary.Tracks,
		"warmed", summary.Warmed,
		"cache_hits", summary.CacheHits,
		"skipped", summary.Skipped,
		"failed", summary.Failed,
		"bytes", summary.Bytes,
		"elapsed", summary.Elapsed.Round(time.Second),
	)
	return summary
}

func (w *Warmer) warmTrack(ctx context.Context, track library.Track, budget *runBudget) trackResult {
	reserved := track.Bytes
	if reserved < 0 {
		reserved = 0
	}
	if !budget.reserve(reserved) {
		w.logger.Debug("CDN warm skipped: run byte budget exhausted", "track", track.ID)
		return trackResult{skipped: true, reason: "budget"}
	}

	target := *w.baseURL
	target.Path = strings.TrimRight(target.Path, "/") + "/api/tracks/" + url.PathEscape(track.ID) + "/audio"
	query := target.Query()
	query.Set("v", track.Revision)
	target.RawQuery = query.Encode()

	request, err := http.NewRequestWithContext(ctx, http.MethodGet, target.String(), nil)
	if err != nil {
		budget.adjust(reserved, 0)
		w.logger.Warn("CDN warm request failed", "track", track.ID, "error", err)
		return trackResult{err: err}
	}
	request.Header.Set("User-Agent", w.userAgent)
	request.Header.Set("Accept", "*/*")
	request.Header.Set("Accept-Encoding", "identity")

	started := time.Now()
	response, err := w.client.Do(request)
	if err != nil {
		budget.adjust(reserved, 0)
		if ctx.Err() == nil {
			w.logger.Warn("CDN warm failed", "track", track.ID, "error", err)
		}
		return trackResult{err: err}
	}
	defer response.Body.Close()

	status := response.StatusCode
	cacheHeader, cacheHit := detectCacheHit(response.Header)
	if status < 200 || status >= 300 {
		budget.adjust(reserved, 0)
		err := fmt.Errorf("unexpected status %d", status)
		w.logger.Warn("CDN warm bad status", "track", track.ID, "status", status)
		return trackResult{cacheStatus: cacheHeader, err: err}
	}
	if strings.HasPrefix(strings.ToLower(response.Header.Get("Content-Type")), "text/html") {
		budget.adjust(reserved, 0)
		err := fmt.Errorf("warm returned HTML")
		w.logger.Warn("CDN warm returned HTML", "track", track.ID)
		return trackResult{cacheStatus: cacheHeader, err: err}
	}
	if cacheHit {
		budget.adjust(reserved, 0)
		w.logger.Debug(
			"CDN warm cache hit",
			"track", track.ID,
			"cache_status", cacheHeader,
			"elapsed", time.Since(started).Round(time.Millisecond),
		)
		return trackResult{cacheStatus: cacheHeader, cacheHit: true}
	}
	if w.maxBytes > 0 && response.ContentLength > w.maxBytes {
		budget.adjust(reserved, 0)
		w.logger.Debug(
			"CDN warm skipped: response exceeds max size",
			"track", track.ID,
			"content_length", response.ContentLength,
			"max_bytes", w.maxBytes,
		)
		return trackResult{cacheStatus: cacheHeader, skipped: true, reason: "max-size"}
	}
	if contentLength := response.ContentLength; contentLength > reserved {
		if !budget.reserve(contentLength - reserved) {
			budget.adjust(reserved, 0)
			w.logger.Debug(
				"CDN warm skipped: run byte budget cannot fit track",
				"track", track.ID,
				"content_length", contentLength,
			)
			return trackResult{cacheStatus: cacheHeader, skipped: true, reason: "budget"}
		}
		reserved = contentLength
	}

	written, err := io.Copy(io.Discard, response.Body)
	budget.adjust(reserved, written)
	if err != nil {
		if ctx.Err() == nil {
			w.logger.Warn(
				"CDN warm read failed",
				"track", track.ID,
				"status", status,
				"bytes", written,
				"cache_status", cacheHeader,
				"error", err,
			)
		}
		return trackResult{written: written, cacheStatus: cacheHeader, err: err}
	}

	w.logger.Debug(
		"CDN warm ok",
		"track", track.ID,
		"bytes", written,
		"cache_status", cacheHeader,
		"elapsed", time.Since(started).Round(time.Millisecond),
	)
	return trackResult{written: written, cacheStatus: cacheHeader}
}

func newRunBudget(limit int64) *runBudget {
	budget := &runBudget{limit: limit}
	if limit > 0 {
		budget.remaining.Store(limit)
	}
	return budget
}

func (b *runBudget) reserve(size int64) bool {
	if b.limit <= 0 {
		return true
	}
	if size <= 0 {
		return true
	}
	for {
		remaining := b.remaining.Load()
		if remaining < size {
			return false
		}
		if b.remaining.CompareAndSwap(remaining, remaining-size) {
			return true
		}
	}
}

func (b *runBudget) adjust(reserved, actual int64) {
	if b.limit <= 0 {
		return
	}
	b.remaining.Add(reserved - actual)
}

func detectCacheHit(header http.Header) (string, bool) {
	status := ""
	for _, name := range cacheStatusHeaders {
		value := strings.TrimSpace(header.Get(name))
		if value == "" {
			continue
		}
		if status == "" {
			status = name + ": " + value
		}
		if strings.Contains(strings.ToLower(value), "hit") {
			return name + ": " + value, true
		}
	}
	if status != "" {
		return status, false
	}
	if value := strings.TrimSpace(header.Get("Age")); value != "" {
		if seconds, err := strconv.Atoi(value); err == nil && seconds > 0 {
			return "Age: " + value, true
		}
	}
	return "", false
}
