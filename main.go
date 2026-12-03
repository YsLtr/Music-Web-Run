package main

import (
	"context"
	"embed"
	"errors"
	"flag"
	"fmt"
	"io/fs"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"runtime/debug"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/YsLtr/music-web-run/internal/library"
	"github.com/YsLtr/music-web-run/internal/playcount"
	"github.com/YsLtr/music-web-run/internal/server"
	"github.com/YsLtr/music-web-run/internal/warm"
)

//go:embed all:web/dist
var webAssets embed.FS

var version = "dev"

type config struct {
	addr            string
	musicDir        string
	cacheDir        string
	appName         string
	basePath        string
	cors            string
	memoryMB        int
	lyricsMinLines  int
	watchEnabled    bool
	watchDebounce   time.Duration
	warmEnabled     bool
	warmURL         string
	warmMaxMB       int
	warmBudgetMB    int
	warmConcurrency int
	warmTimeout     time.Duration
	warmTop         int
	warmInterval    time.Duration
	logLevel        string
	showVer         bool
}

func main() {
	cfg := parseConfig()
	if cfg.showVer {
		fmt.Printf("Music-Web-Run %s (%s %s/%s)\n", version, runtime.Version(), runtime.GOOS, runtime.GOARCH)
		return
	}

	logger := newLogger(cfg.logLevel)
	slog.SetDefault(logger)
	if cfg.memoryMB > 0 {
		debug.SetMemoryLimit(int64(cfg.memoryMB) << 20)
		debug.SetGCPercent(60)
	}

	store := library.NewStore(cfg.musicDir, cfg.cacheDir, cfg.lyricsMinLines, logger)
	if err := store.Reload(); err != nil {
		logger.Error("initial music scan failed", "error", err)
		os.Exit(1)
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	var watcher *library.Watcher
	if cfg.watchEnabled {
		created, watchErr := library.NewWatcher(library.WatchOptions{
			Root:     cfg.musicDir,
			Debounce: cfg.watchDebounce,
			Logger:   logger,
			Reload:   store.Reload,
		})
		if watchErr != nil {
			logger.Warn("music library watcher disabled", "error", watchErr)
		} else {
			watcher = created
			defer watcher.Close()
			go watcher.Run(ctx)
			logger.Info(
				"music library watcher started",
				"root", filepath.Clean(cfg.musicDir),
				"debounce", cfg.watchDebounce,
			)
		}
	}
	playCounts := playcount.Open(cfg.cacheDir, 7*24*time.Hour, logger)

	var warmer *warm.Warmer
	if cfg.warmEnabled {
		if strings.TrimSpace(cfg.warmURL) == "" {
			logger.Warn("CDN warm is enabled but -warm-url is empty; warming is disabled")
		} else {
			created, warmErr := warm.New(warm.Options{
				BaseURL:     cfg.warmURL,
				MaxBytes:    int64(cfg.warmMaxMB) << 20,
				BudgetBytes: int64(cfg.warmBudgetMB) << 20,
				Concurrency: cfg.warmConcurrency,
				Timeout:     cfg.warmTimeout,
				Version:     version,
				Logger:      logger,
			})
			if warmErr != nil {
				logger.Warn("CDN warm disabled", "error", warmErr)
			} else {
				warmer = created
			}
		}
	}

	distribution, err := fs.Sub(webAssets, "web/dist")
	if err != nil {
		logger.Error("cannot open embedded web assets", "error", err)
		os.Exit(1)
	}
	handler, err := server.New(server.Options{
		Assets:     distribution,
		Library:    store,
		PlayCounts: playCounts,
		CacheDir:   cfg.cacheDir,
		AppName:    cfg.appName,
		Version:    version,
		BasePath:   cfg.basePath,
		CORSOrigin: cfg.cors,
		Logger:     logger,
	})
	if err != nil {
		logger.Error("cannot initialize web server", "error", err)
		os.Exit(1)
	}

	httpServer := &http.Server{
		Addr:              cfg.addr,
		Handler:           handler.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       75 * time.Second,
		MaxHeaderBytes:    1 << 20,
	}

	reload := make(chan os.Signal, 1)
	signal.Notify(reload, syscall.SIGHUP)
	defer signal.Stop(reload)
	go func() {
		for {
			select {
			case <-ctx.Done():
				return
			case <-reload:
				logger.Info("reloading music library")
				if err := store.Reload(); err != nil {
					logger.Error("music library reload failed; keeping previous index", "error", err)
				}
			}
		}
	}()

	listener, listenErr := net.Listen("tcp", cfg.addr)
	if listenErr != nil {
		logger.Error("cannot listen", "addr", cfg.addr, "error", listenErr)
		os.Exit(1)
	}
	logger.Info(
		"Music-Web-Run listening",
		"addr", listener.Addr().String(),
		"music_dir", filepath.Clean(cfg.musicDir),
		"cache_dir", filepath.Clean(cfg.cacheDir),
		"base_path", cfg.basePath,
		"lyrics_min_lines", cfg.lyricsMinLines,
		"watch", watcher != nil,
		"warm", warmer != nil,
		"warm_top", cfg.warmTop,
		"warm_interval", cfg.warmInterval,
		"play_counts", playCounts.Path(),
		"version", version,
	)

	serverErrors := make(chan error, 1)
	go func() {
		serverErrors <- httpServer.Serve(listener)
	}()
	if warmer != nil {
		go scheduleWarm(ctx, warmer, store, playCounts, cfg.warmTop, cfg.warmInterval, logger)
	}

	select {
	case err := <-serverErrors:
		if err != nil && !errors.Is(err, http.ErrServerClosed) {
			logger.Error("http server stopped unexpectedly", "error", err)
			os.Exit(1)
		}
	case <-ctx.Done():
		shutdownContext, cancel := context.WithTimeout(context.Background(), 8*time.Second)
		defer cancel()
		if err := httpServer.Shutdown(shutdownContext); err != nil {
			logger.Warn("graceful shutdown timed out", "error", err)
			_ = httpServer.Close()
		}
	}
}

func parseConfig() config {
	home, _ := os.UserHomeDir()
	defaultMusic := firstDirectory(
		filepath.Join(home, "Music"),
		filepath.Join(home, "音乐"),
		filepath.Join(home, "music"),
	)
	if defaultMusic == "" {
		defaultMusic = "music"
	}
	defaultCache := filepath.Join(home, ".cache", "mwr")
	if cache, err := os.UserCacheDir(); err == nil {
		defaultCache = filepath.Join(cache, "mwr")
	}

	cfg := config{}
	flag.StringVar(&cfg.addr, "addr", envDefault("MWR_ADDR", "0.0.0.0:8090"), "HTTP listen address")
	flag.StringVar(&cfg.musicDir, "music", envDefault("MWR_MUSIC_DIR", defaultMusic), "music library directory")
	flag.StringVar(&cfg.cacheDir, "cache", envDefault("MWR_CACHE_DIR", defaultCache), "artwork and lyrics cache directory")
	flag.StringVar(&cfg.appName, "name", envDefault("MWR_APP_NAME", "音乐网页跑"), "public application name")
	flag.StringVar(&cfg.basePath, "base-path", envDefault("MWR_BASE_PATH", "/"), "URL prefix, for example /music/")
	flag.StringVar(&cfg.cors, "cors-origin", envDefault("MWR_CORS_ORIGIN", "*"), "Access-Control-Allow-Origin value; empty disables CORS")
	flag.IntVar(&cfg.memoryMB, "memory-mb", envInt("MWR_MEMORY_MB", 40), "soft Go heap limit in MiB; 0 disables")
	flag.IntVar(&cfg.lyricsMinLines, "lyrics-min-lines", envInt("MWR_LYRICS_MIN_LINES", 3), "minimum lyric lines; tracks with fewer lines are treated as instrumental")
	flag.BoolVar(&cfg.watchEnabled, "watch", envBool("MWR_WATCH", true), "watch the music directory and rescan when files change")
	flag.DurationVar(&cfg.watchDebounce, "watch-debounce", envDuration("MWR_WATCH_DEBOUNCE", library.DefaultWatchDebounce), "quiet period before filesystem changes trigger a rescan")
	flag.BoolVar(&cfg.warmEnabled, "warm", envBool("MWR_WARM", false), "enable play-count based CDN cache warming")
	flag.StringVar(&cfg.warmURL, "warm-url", envDefault("MWR_WARM_URL", ""), "public base URL used to warm the CDN cache")
	flag.IntVar(&cfg.warmMaxMB, "warm-max-mb", envInt("MWR_WARM_MAX_MB", 0), "skip CDN warming for tracks larger than this MiB; 0 disables the limit")
	flag.IntVar(&cfg.warmBudgetMB, "warm-budget-mb", envInt("MWR_WARM_BUDGET_MB", 0), "maximum bytes downloaded per CDN warm run in MiB; 0 disables the limit")
	flag.IntVar(&cfg.warmConcurrency, "warm-concurrency", envInt("MWR_WARM_CONCURRENCY", 1), "parallel CDN warm downloads; clamped to 1-4")
	flag.DurationVar(&cfg.warmTimeout, "warm-timeout", envDuration("MWR_WARM_TIMEOUT", 10*time.Minute), "timeout for each CDN warm download")
	flag.IntVar(&cfg.warmTop, "warm-top", envInt("MWR_WARM_TOP", 20), "number of most-played tracks to warm per run")
	flag.DurationVar(&cfg.warmInterval, "warm-interval", envDuration("MWR_WARM_INTERVAL", 6*time.Hour), "interval between play-count based CDN warm runs; the first run waits one interval")
	flag.StringVar(&cfg.logLevel, "log-level", envDefault("MWR_LOG_LEVEL", "info"), "debug, info, warn, or error")
	flag.BoolVar(&cfg.showVer, "version", false, "print version and exit")
	flag.Parse()

	if cfg.memoryMB < 0 {
		cfg.memoryMB = 0
	}
	if cfg.lyricsMinLines < 0 {
		cfg.lyricsMinLines = 0
	}
	if cfg.watchDebounce <= 0 {
		cfg.watchDebounce = library.DefaultWatchDebounce
	}
	if cfg.warmMaxMB < 0 {
		cfg.warmMaxMB = 0
	}
	if cfg.warmBudgetMB < 0 {
		cfg.warmBudgetMB = 0
	}
	if cfg.warmConcurrency < 1 {
		cfg.warmConcurrency = 1
	}
	if cfg.warmConcurrency > 4 {
		cfg.warmConcurrency = 4
	}
	if cfg.warmTimeout <= 0 {
		cfg.warmTimeout = 10 * time.Minute
	}
	if cfg.warmTop < 0 {
		cfg.warmTop = 0
	}
	if cfg.warmInterval <= 0 {
		cfg.warmInterval = 6 * time.Hour
	}
	return cfg
}

func newLogger(level string) *slog.Logger {
	var parsed slog.Level
	switch strings.ToLower(strings.TrimSpace(level)) {
	case "debug":
		parsed = slog.LevelDebug
	case "warn", "warning":
		parsed = slog.LevelWarn
	case "error":
		parsed = slog.LevelError
	default:
		parsed = slog.LevelInfo
	}
	return slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: parsed}))
}

func envDefault(key, fallback string) string {
	if value := strings.TrimSpace(os.Getenv(key)); value != "" {
		return value
	}
	return fallback
}

func envInt(key string, fallback int) int {
	value := strings.TrimSpace(os.Getenv(key))
	if value == "" {
		return fallback
	}
	parsed, err := strconv.Atoi(value)
	if err != nil {
		return fallback
	}
	return parsed
}

func envBool(key string, fallback bool) bool {
	value := strings.TrimSpace(os.Getenv(key))
	if value == "" {
		return fallback
	}
	parsed, err := strconv.ParseBool(value)
	if err != nil {
		return fallback
	}
	return parsed
}

func envDuration(key string, fallback time.Duration) time.Duration {
	value := strings.TrimSpace(os.Getenv(key))
	if value == "" {
		return fallback
	}
	parsed, err := time.ParseDuration(value)
	if err != nil {
		return fallback
	}
	return parsed
}

func firstDirectory(candidates ...string) string {
	for _, candidate := range candidates {
		if info, err := os.Stat(candidate); err == nil && info.IsDir() {
			return candidate
		}
	}
	return ""
}

func scheduleWarm(
	ctx context.Context,
	warmer *warm.Warmer,
	store *library.Store,
	playCounts *playcount.Store,
	limit int,
	interval time.Duration,
	logger *slog.Logger,
) {
	logger.Info(
		"CDN warm scheduler started",
		"first_run_in", interval,
		"interval", interval,
		"top", limit,
		"window", playCounts.Window(),
	)
	timer := time.NewTimer(interval)
	defer timer.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		}

		tracks := topPlayedTracks(store, playCounts, limit, time.Now())
		if len(tracks) == 0 {
			logger.Info("CDN warm skipped: no play history in the ranking window")
		} else {
			logger.Info("CDN warm candidates selected", "tracks", len(tracks), "limit", limit)
			warmer.Warm(ctx, tracks)
		}
		timer.Reset(interval)
	}
}

func topPlayedTracks(
	store *library.Store,
	playCounts *playcount.Store,
	limit int,
	now time.Time,
) []library.Track {
	if limit <= 0 || playCounts == nil {
		return nil
	}
	snapshot := store.Snapshot()
	if snapshot == nil {
		return nil
	}

	tracks := make([]library.Track, 0, limit)
	for _, entry := range playCounts.Ranking(now) {
		index, ok := snapshot.ByID[entry.TrackID]
		if !ok || index < 0 || index >= len(snapshot.Tracks) {
			continue
		}
		tracks = append(tracks, snapshot.Tracks[index])
		if len(tracks) >= limit {
			break
		}
	}
	return tracks
}
