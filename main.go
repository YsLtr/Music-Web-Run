package main

import (
	"context"
	"embed"
	"errors"
	"flag"
	"fmt"
	"io/fs"
	"log/slog"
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
	"github.com/YsLtr/music-web-run/internal/server"
)

//go:embed all:web/dist
var webAssets embed.FS

var version = "dev"

type config struct {
	addr           string
	musicDir       string
	cacheDir       string
	appName        string
	basePath       string
	cors           string
	memoryMB       int
	lyricsMinLines int
	logLevel       string
	showVer        bool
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

	distribution, err := fs.Sub(webAssets, "web/dist")
	if err != nil {
		logger.Error("cannot open embedded web assets", "error", err)
		os.Exit(1)
	}
	handler, err := server.New(server.Options{
		Assets:     distribution,
		Library:    store,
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

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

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

	serverErrors := make(chan error, 1)
	go func() {
		logger.Info(
			"Music-Web-Run listening",
			"addr", cfg.addr,
			"music_dir", filepath.Clean(cfg.musicDir),
			"cache_dir", filepath.Clean(cfg.cacheDir),
			"base_path", cfg.basePath,
			"lyrics_min_lines", cfg.lyricsMinLines,
			"version", version,
		)
		serverErrors <- httpServer.ListenAndServe()
	}()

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
	flag.StringVar(&cfg.logLevel, "log-level", envDefault("MWR_LOG_LEVEL", "info"), "debug, info, warn, or error")
	flag.BoolVar(&cfg.showVer, "version", false, "print version and exit")
	flag.Parse()

	if cfg.memoryMB < 0 {
		cfg.memoryMB = 0
	}
	if cfg.lyricsMinLines < 0 {
		cfg.lyricsMinLines = 0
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

func firstDirectory(candidates ...string) string {
	for _, candidate := range candidates {
		if info, err := os.Stat(candidate); err == nil && info.IsDir() {
			return candidate
		}
	}
	return ""
}
