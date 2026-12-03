package server

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"mime"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/YsLtr/music-web-run/internal/artwork"
	"github.com/YsLtr/music-web-run/internal/library"
	"github.com/YsLtr/music-web-run/internal/playcount"
)

type Options struct {
	Assets     fs.FS
	Library    *library.Store
	PlayCounts *playcount.Store
	CacheDir   string
	AppName    string
	Version    string
	BasePath   string
	CORSOrigin string
	Logger     *slog.Logger
}

type Server struct {
	options    Options
	assets     map[string]*asset
	artwork    *artwork.Processor
	handler    http.Handler
	basePath   string
	corsOrigin string
}

type asset struct {
	data        []byte
	contentType string
	etag        string
}

type libraryResponse struct {
	App         string          `json:"app"`
	Version     string          `json:"version"`
	GeneratedAt string          `json:"generatedAt"`
	Count       int             `json:"count"`
	TotalBytes  int64           `json:"totalBytes"`
	Tracks      []library.Track `json:"tracks"`
}

type lyricsResponse struct {
	Format  string `json:"format"`
	Content string `json:"content"`
}

func New(options Options) (*Server, error) {
	if options.Logger == nil {
		options.Logger = slog.Default()
	}
	if options.Assets == nil {
		return nil, errors.New("web assets are required")
	}
	if options.Library == nil {
		return nil, errors.New("library store is required")
	}
	if options.AppName == "" {
		options.AppName = "音乐网页跑"
	}
	if options.Version == "" {
		options.Version = "dev"
	}

	assets, err := loadAssets(options.Assets)
	if err != nil {
		return nil, err
	}
	if _, ok := assets["index.html"]; !ok {
		return nil, errors.New("web asset bundle is missing index.html")
	}

	server := &Server{
		options:    options,
		assets:     assets,
		artwork:    artwork.NewProcessor(options.CacheDir, options.Logger),
		basePath:   normalizeBasePath(options.BasePath),
		corsOrigin: strings.TrimSpace(options.CORSOrigin),
	}
	server.handler = server.routes()
	return server, nil
}

func (s *Server) Handler() http.Handler {
	return s.handler
}

func (s *Server) routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/library", s.handleLibrary)
	mux.HandleFunc("GET /api/tracks/{id}/audio", s.handleAudio)
	mux.HandleFunc("GET /api/tracks/{id}/cover", s.handleCover)
	mux.HandleFunc("GET /api/tracks/{id}/lyrics", s.handleLyrics)
	mux.HandleFunc("POST /api/tracks/{id}/play", s.handlePlay)
	mux.HandleFunc("GET /healthz", s.handleHealth)
	mux.HandleFunc("GET /", s.handleStatic)

	handler := s.withCommonHeaders(mux)
	if s.basePath != "/" {
		handler = s.withBasePath(handler)
	}
	return handler
}

func (s *Server) handleLibrary(w http.ResponseWriter, r *http.Request) {
	snapshot := s.options.Library.Snapshot()
	if snapshot == nil {
		writeJSON(w, r, http.StatusServiceUnavailable, map[string]string{"error": "library is still loading"})
		return
	}

	etag := fmt.Sprintf(`"library-%d"`, snapshot.GeneratedAt.UnixNano())
	w.Header().Set("ETag", etag)
	w.Header().Set("Cache-Control", "no-cache")
	if etagMatches(r, etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}

	response := libraryResponse{
		App:         s.options.AppName,
		Version:     s.options.Version,
		GeneratedAt: snapshot.GeneratedAt.Format("2006-01-02T15:04:05Z07:00"),
		Count:       len(snapshot.Tracks),
		TotalBytes:  snapshot.TotalBytes,
		Tracks:      snapshot.Tracks,
	}
	writeJSON(w, r, http.StatusOK, response)
}

func (s *Server) handleAudio(w http.ResponseWriter, r *http.Request) {
	track := s.findTrack(r)
	if track == nil {
		writeJSON(w, r, http.StatusNotFound, map[string]string{"error": "track not found"})
		return
	}

	file, err := os.Open(track.Path)
	if err != nil {
		s.options.Logger.Warn("cannot open audio for streaming", "track", track.ID, "error", err)
		writeJSON(w, r, http.StatusNotFound, map[string]string{"error": "audio file is unavailable"})
		return
	}
	defer file.Close()

	info, err := file.Stat()
	if err != nil {
		writeJSON(w, r, http.StatusInternalServerError, map[string]string{"error": "cannot inspect audio file"})
		return
	}

	w.Header().Set("Content-Type", audioContentType(filepath.Ext(track.Path)))
	w.Header().Set("Content-Disposition", "inline")
	w.Header().Set("Cache-Control", "public, max-age=86400, immutable")
	w.Header().Set("ETag", fmt.Sprintf(`"audio-%s"`, track.Revision))
	if strings.EqualFold(filepath.Ext(track.Path), ".wav") {
		if size, ok := wavPlayableSize(file, info.Size()); ok {
			w.Header().Set("ETag", fmt.Sprintf(`"audio-%s-trim"`, track.Revision))
			http.ServeContent(w, r, filepath.Base(track.Path), info.ModTime(), newTrimmedWAV(file, size))
			return
		}
	}
	http.ServeContent(w, r, filepath.Base(track.Path), info.ModTime(), file)
}

func (s *Server) handleCover(w http.ResponseWriter, r *http.Request) {
	track := s.findTrack(r)
	if track == nil {
		writeJSON(w, r, http.StatusNotFound, map[string]string{"error": "track not found"})
		return
	}
	s.artwork.Serve(w, r, track)
}

func (s *Server) handleLyrics(w http.ResponseWriter, r *http.Request) {
	track := s.findTrack(r)
	if track == nil {
		writeJSON(w, r, http.StatusNotFound, map[string]string{"error": "track not found"})
		return
	}
	if !track.HasLyrics || track.LyricsPath == "" {
		writeJSON(w, r, http.StatusNotFound, map[string]string{"error": "lyrics are not embedded in this file"})
		return
	}

	etag := fmt.Sprintf(`"lyrics-%s"`, track.Revision)
	w.Header().Set("ETag", etag)
	w.Header().Set("Cache-Control", "public, max-age=86400")
	if etagMatches(r, etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}

	data, err := os.ReadFile(track.LyricsPath)
	if err != nil {
		s.options.Logger.Warn("cannot read cached lyrics", "track", track.ID, "error", err)
		writeJSON(w, r, http.StatusInternalServerError, map[string]string{"error": "lyrics are unavailable"})
		return
	}
	writeJSON(w, r, http.StatusOK, lyricsResponse{Format: "lrc", Content: string(data)})
}

func (s *Server) handlePlay(w http.ResponseWriter, r *http.Request) {
	track := s.findTrack(r)
	if track == nil {
		writeJSON(w, r, http.StatusNotFound, map[string]string{"error": "track not found"})
		return
	}
	if s.options.PlayCounts != nil {
		if err := s.options.PlayCounts.Record(track.ID, time.Now()); err != nil {
			s.options.Logger.Warn("cannot record play count", "track", track.ID, "error", err)
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	snapshot := s.options.Library.Snapshot()
	status := "ok"
	trackCount := 0
	if snapshot == nil {
		status = "loading"
	} else {
		trackCount = len(snapshot.Tracks)
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, r, http.StatusOK, map[string]any{
		"status": status,
		"tracks": trackCount,
	})
}

func (s *Server) handleStatic(w http.ResponseWriter, r *http.Request) {
	requestPath := strings.TrimPrefix(path.Clean(r.URL.Path), "/")
	if requestPath == "" || requestPath == "." {
		requestPath = "index.html"
	}

	item, ok := s.assets[requestPath]
	if !ok {
		http.NotFound(w, r)
		return
	}

	if strings.HasPrefix(requestPath, "assets/") {
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	} else if requestPath == "index.html" {
		w.Header().Set("Cache-Control", "no-cache")
	} else {
		w.Header().Set("Cache-Control", "public, max-age=86400")
	}
	w.Header().Set("Content-Type", item.contentType)
	w.Header().Set("ETag", item.etag)
	if etagMatches(r, item.etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	http.ServeContent(w, r, requestPath, time.Time{}, bytes.NewReader(item.data))
}

func (s *Server) findTrack(r *http.Request) *library.Track {
	snapshot := s.options.Library.Snapshot()
	if snapshot == nil {
		return nil
	}
	id := r.PathValue("id")
	index, ok := snapshot.ByID[id]
	if !ok || index < 0 || index >= len(snapshot.Tracks) {
		return nil
	}
	return &snapshot.Tracks[index]
}

func (s *Server) withCommonHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		headers := w.Header()
		headers.Set("X-Content-Type-Options", "nosniff")
		headers.Set("Referrer-Policy", "no-referrer")
		headers.Set("X-Frame-Options", "SAMEORIGIN")
		headers.Set("Cross-Origin-Resource-Policy", "cross-origin")
		headers.Set("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
		if s.corsOrigin != "" {
			headers.Set("Access-Control-Allow-Origin", s.corsOrigin)
			if s.corsOrigin != "*" {
				headers.Add("Vary", "Origin")
			}
		}
		if r.Method == http.MethodOptions {
			headers.Set("Access-Control-Allow-Methods", "GET, HEAD, POST, OPTIONS")
			headers.Set("Access-Control-Allow-Headers", "Range, If-None-Match, Content-Type")
			headers.Set("Access-Control-Max-Age", "86400")
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (s *Server) withBasePath(next http.Handler) http.Handler {
	withoutTrailingSlash := strings.TrimSuffix(s.basePath, "/")
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == withoutTrailingSlash {
			target := s.basePath
			if r.URL.RawQuery != "" {
				target += "?" + r.URL.RawQuery
			}
			http.Redirect(w, r, target, http.StatusPermanentRedirect)
			return
		}
		if !strings.HasPrefix(r.URL.Path, s.basePath) {
			http.NotFound(w, r)
			return
		}
		trimmed := strings.TrimPrefix(r.URL.Path, s.basePath)
		cloned := r.Clone(r.Context())
		cloned.URL.Path = "/" + trimmed
		next.ServeHTTP(w, cloned)
	})
}

func normalizeBasePath(value string) string {
	value = strings.TrimSpace(value)
	if value == "" || value == "/" {
		return "/"
	}
	return "/" + strings.Trim(value, "/") + "/"
}

func loadAssets(fsys fs.FS) (map[string]*asset, error) {
	result := make(map[string]*asset)
	err := fs.WalkDir(fsys, ".", func(filePath string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if entry.IsDir() {
			return nil
		}
		data, err := fs.ReadFile(fsys, filePath)
		if err != nil {
			return err
		}
		contentType := mime.TypeByExtension(path.Ext(filePath))
		if contentType == "" {
			contentType = http.DetectContentType(data)
		}
		sum := sha256.Sum256(data)
		result[strings.TrimPrefix(filePath, "./")] = &asset{
			data:        data,
			contentType: contentType,
			etag:        fmt.Sprintf(`"asset-%s"`, hex.EncodeToString(sum[:8])),
		}
		return nil
	})
	return result, err
}

func writeJSON(w http.ResponseWriter, r *http.Request, status int, value any) {
	data, err := json.Marshal(value)
	if err != nil {
		http.Error(w, `{"error":"failed to encode response"}`, http.StatusInternalServerError)
		return
	}
	if len(data) >= 1024 && r.Header.Get("Range") == "" {
		w.Header().Add("Vary", "Accept-Encoding")
		if acceptsGzip(r) {
			var compressed bytes.Buffer
			writer := gzip.NewWriter(&compressed)
			_, writeErr := writer.Write(data)
			closeErr := writer.Close()
			if writeErr == nil && closeErr == nil {
				data = compressed.Bytes()
				w.Header().Set("Content-Encoding", "gzip")
			}
		}
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	w.WriteHeader(status)
	if r.Method != http.MethodHead {
		_, _ = w.Write(data)
	}
}

func acceptsGzip(r *http.Request) bool {
	for _, entry := range strings.Split(r.Header.Get("Accept-Encoding"), ",") {
		fields := strings.Split(entry, ";")
		encoding := strings.TrimSpace(fields[0])
		if encoding != "gzip" && encoding != "*" {
			continue
		}
		quality := 1.0
		for _, parameter := range fields[1:] {
			parameter = strings.TrimSpace(parameter)
			if !strings.HasPrefix(parameter, "q=") {
				continue
			}
			if parsed, err := strconv.ParseFloat(strings.TrimPrefix(parameter, "q="), 64); err == nil {
				quality = parsed
			}
		}
		if quality > 0 {
			return true
		}
	}
	return false
}

func audioContentType(extension string) string {
	switch strings.ToLower(extension) {
	case ".aac":
		return "audio/aac"
	case ".flac":
		return "audio/flac"
	case ".m4a":
		return "audio/mp4"
	case ".mp3":
		return "audio/mpeg"
	case ".oga", ".ogg", ".opus":
		return "audio/ogg"
	case ".wav":
		return "audio/wav"
	case ".weba":
		return "audio/webm"
	default:
		return "application/octet-stream"
	}
}

func etagMatches(r *http.Request, etag string) bool {
	header := strings.TrimSpace(r.Header.Get("If-None-Match"))
	if header == "" {
		return false
	}
	for _, candidate := range strings.Split(header, ",") {
		candidate = strings.TrimSpace(candidate)
		candidate = strings.TrimPrefix(candidate, "W/")
		if candidate == "*" || candidate == etag {
			return true
		}
	}
	return false
}
