package library

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"github.com/dhowden/tag"
)

const (
	CoversDir = "covers"
	LyricsDir = "lyrics"
	ThumbsDir = "thumbs"

	maxCoverBytes  = 20 << 20
	maxLyricsBytes = 2 << 20
)

var (
	audioExtensions = map[string]string{
		".aac":  "AAC",
		".flac": "FLAC",
		".m4a":  "M4A",
		".mp3":  "MP3",
		".oga":  "OGG",
		".ogg":  "OGG",
		".opus": "OPUS",
		".wav":  "WAV",
		".weba": "WEBA",
	}
	leadingTrackNumber = regexp.MustCompile(`^[\s._-]*(?:disc\s*\d+[\s._-]+)?\d{1,3}[\s._-]+`)
	lyricTimestamp     = regexp.MustCompile(`\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]`)
	lyricWordTimestamp = regexp.MustCompile(`<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>`)
	lyricMetadata      = regexp.MustCompile(`(?i)^\s*\[(?:ar|ti|al|by|re|ve|length|offset):`)
)

type Track struct {
	ID            string `json:"id"`
	Title         string `json:"title"`
	Artist        string `json:"artist,omitempty"`
	Album         string `json:"album,omitempty"`
	AlbumArtist   string `json:"albumArtist,omitempty"`
	Year          int    `json:"year,omitempty"`
	TrackNumber   int    `json:"trackNumber,omitempty"`
	DiscNumber    int    `json:"discNumber,omitempty"`
	Format        string `json:"format"`
	Bytes         int64  `json:"bytes"`
	HasCover      bool   `json:"hasCover"`
	HasLyrics     bool   `json:"hasLyrics"`
	Revision      string `json:"revision"`
	CoverRevision string `json:"coverRevision"`

	Path       string    `json:"-"`
	ModTime    time.Time `json:"-"`
	CoverPath  string    `json:"-"`
	CoverMIME  string    `json:"-"`
	LyricsPath string    `json:"-"`
}

type Snapshot struct {
	GeneratedAt time.Time
	Tracks      []Track
	ByID        map[string]int
	TotalBytes  int64
}

type Store struct {
	root           string
	cacheDir       string
	logger         *slog.Logger
	lyricsMinLines int

	snapshot atomic.Pointer[Snapshot]
	reloadMu sync.Mutex
}

func NewStore(root, cacheDir string, lyricsMinLines int, logger *slog.Logger) *Store {
	return &Store{
		root:           root,
		cacheDir:       cacheDir,
		logger:         logger,
		lyricsMinLines: lyricsMinLines,
	}
}

func (s *Store) Reload() error {
	s.reloadMu.Lock()
	defer s.reloadMu.Unlock()

	started := time.Now()
	snapshot, err := Scan(s.root, s.cacheDir, s.lyricsMinLines, s.logger)
	if err != nil {
		return err
	}
	s.snapshot.Store(snapshot)
	s.logger.Info(
		"music library loaded",
		"tracks", len(snapshot.Tracks),
		"bytes", snapshot.TotalBytes,
		"scan_ms", time.Since(started).Milliseconds(),
	)
	return nil
}

func (s *Store) Snapshot() *Snapshot {
	return s.snapshot.Load()
}

func (s *Store) Root() string {
	return s.root
}

func (s *Store) CacheDir() string {
	return s.cacheDir
}

func Scan(root, cacheDir string, lyricsMinLines int, logger *slog.Logger) (*Snapshot, error) {
	root, err := filepath.Abs(root)
	if err != nil {
		return nil, fmt.Errorf("resolve music directory: %w", err)
	}
	cacheDir, err = filepath.Abs(cacheDir)
	if err != nil {
		return nil, fmt.Errorf("resolve cache directory: %w", err)
	}

	if err := os.MkdirAll(filepath.Join(cacheDir, CoversDir), 0o700); err != nil {
		return nil, fmt.Errorf("create cover cache: %w", err)
	}
	if err := os.MkdirAll(filepath.Join(cacheDir, LyricsDir), 0o700); err != nil {
		return nil, fmt.Errorf("create lyrics cache: %w", err)
	}
	if err := os.MkdirAll(filepath.Join(cacheDir, ThumbsDir), 0o700); err != nil {
		return nil, fmt.Errorf("create thumbnail cache: %w", err)
	}

	info, err := os.Stat(root)
	if err != nil {
		return nil, fmt.Errorf("stat music directory: %w", err)
	}
	if !info.IsDir() {
		return nil, fmt.Errorf("music path is not a directory: %s", root)
	}

	snapshot := &Snapshot{
		GeneratedAt: time.Now().UTC(),
		ByID:        make(map[string]int),
	}
	usedIDs := make(map[string]struct{})

	err = filepath.WalkDir(root, func(path string, entry os.DirEntry, walkErr error) error {
		if walkErr != nil {
			logger.Warn("skip unreadable music path", "path", path, "error", walkErr)
			return nil
		}
		if entry.IsDir() {
			if path != root && strings.HasPrefix(entry.Name(), ".") {
				return filepath.SkipDir
			}
			return nil
		}
		if !entry.Type().IsRegular() {
			return nil
		}

		ext := strings.ToLower(filepath.Ext(entry.Name()))
		format, ok := audioExtensions[ext]
		if !ok {
			return nil
		}

		fileInfo, err := entry.Info()
		if err != nil {
			logger.Warn("skip music file without stat", "path", path, "error", err)
			return nil
		}
		relPath, err := filepath.Rel(root, path)
		if err != nil {
			logger.Warn("skip music file outside root", "path", path, "error", err)
			return nil
		}
		relPath = filepath.ToSlash(relPath)

		track := Track{
			ID:       trackID(relPath),
			Title:    titleFromFilename(entry.Name()),
			Format:   format,
			Bytes:    fileInfo.Size(),
			Revision: revisionFor(fileInfo),
			Path:     path,
			ModTime:  fileInfo.ModTime(),
		}
		for suffix := 2; ; suffix++ {
			if _, exists := usedIDs[track.ID]; !exists {
				usedIDs[track.ID] = struct{}{}
				break
			}
			track.ID = trackID(relPath + "#" + strconv.Itoa(suffix))
		}

		readMetadata(path, cacheDir, lyricsMinLines, &track, logger)
		if track.CoverRevision == "" {
			prefix := "none-"
			if track.HasCover {
				prefix = "cover-"
			}
			track.CoverRevision = prefix + track.Revision
		}

		snapshot.ByID[track.ID] = len(snapshot.Tracks)
		snapshot.Tracks = append(snapshot.Tracks, track)
		snapshot.TotalBytes += track.Bytes
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("scan music directory: %w", err)
	}

	sort.SliceStable(snapshot.Tracks, func(i, j int) bool {
		left, right := snapshot.Tracks[i], snapshot.Tracks[j]
		if !strings.EqualFold(left.Artist, right.Artist) {
			return strings.ToLower(left.Artist) < strings.ToLower(right.Artist)
		}
		if !strings.EqualFold(left.Album, right.Album) {
			return strings.ToLower(left.Album) < strings.ToLower(right.Album)
		}
		if left.DiscNumber != right.DiscNumber {
			return left.DiscNumber < right.DiscNumber
		}
		if left.TrackNumber != right.TrackNumber {
			return left.TrackNumber < right.TrackNumber
		}
		return strings.ToLower(left.Title) < strings.ToLower(right.Title)
	})

	snapshot.ByID = make(map[string]int, len(snapshot.Tracks))
	for index := range snapshot.Tracks {
		snapshot.ByID[snapshot.Tracks[index].ID] = index
	}

	cleanupCache(cacheDir, snapshot.Tracks, logger)
	return snapshot, nil
}

func cleanupCache(cacheDir string, tracks []Track, logger *slog.Logger) {
	active := make(map[string]struct{}, len(tracks)*2)
	thumbnailKeys := make(map[string]struct{}, len(tracks))
	for _, track := range tracks {
		if track.CoverPath != "" {
			active[filepath.Clean(track.CoverPath)] = struct{}{}
			thumbnailKeys[track.ID+"-"+track.CoverRevision] = struct{}{}
		}
		if track.LyricsPath != "" {
			active[filepath.Clean(track.LyricsPath)] = struct{}{}
		}
	}

	removeUnusedCacheFiles(filepath.Join(cacheDir, CoversDir), active, logger)
	removeUnusedCacheFiles(filepath.Join(cacheDir, LyricsDir), active, logger)
	removeUnusedThumbnails(filepath.Join(cacheDir, ThumbsDir), thumbnailKeys, logger)
}

func removeUnusedCacheFiles(
	directory string,
	active map[string]struct{},
	logger *slog.Logger,
) {
	entries, err := os.ReadDir(directory)
	if err != nil {
		if !os.IsNotExist(err) {
			logger.Warn("cannot inspect cache directory", "path", directory, "error", err)
		}
		return
	}
	for _, entry := range entries {
		if entry.IsDir() || strings.HasPrefix(entry.Name(), ".") {
			continue
		}
		path := filepath.Join(directory, entry.Name())
		if active != nil {
			if _, ok := active[filepath.Clean(path)]; ok {
				continue
			}
		}
		if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
			logger.Warn("cannot remove stale cache file", "path", path, "error", err)
		}
	}
}

func removeUnusedThumbnails(directory string, active map[string]struct{}, logger *slog.Logger) {
	entries, err := os.ReadDir(directory)
	if err != nil {
		if !os.IsNotExist(err) {
			logger.Warn("cannot inspect thumbnail cache", "path", directory, "error", err)
		}
		return
	}
	for _, entry := range entries {
		if entry.IsDir() || strings.HasPrefix(entry.Name(), ".") {
			continue
		}
		base := strings.TrimSuffix(entry.Name(), filepath.Ext(entry.Name()))
		separator := strings.LastIndexByte(base, '-')
		if separator > 0 {
			if _, ok := active[base[:separator]]; ok {
				continue
			}
		}
		path := filepath.Join(directory, entry.Name())
		if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
			logger.Warn("cannot remove stale thumbnail", "path", path, "error", err)
		}
	}
}

func readMetadata(path, cacheDir string, lyricsMinLines int, track *Track, logger *slog.Logger) {
	file, err := os.Open(path)
	if err != nil {
		logger.Warn("cannot open music file", "path", path, "error", err)
		return
	}
	defer file.Close()

	metadata, tagErr := readFileTags(path, file)
	if tagErr != nil || metadata == nil {
		logger.Debug("no readable tags; using filename fallback", "path", path, "error", tagErr)
		return
	}

	if value := cleanLine(metadata.Title()); value != "" {
		track.Title = value
	}
	track.Artist = cleanLine(metadata.Artist())
	track.Album = cleanLine(metadata.Album())
	track.AlbumArtist = cleanLine(metadata.AlbumArtist())
	track.Year = metadata.Year()
	track.TrackNumber, _ = metadata.Track()
	track.DiscNumber, _ = metadata.Disc()

	if picture := metadata.Picture(); picture != nil && len(picture.Data) > 0 {
		if len(picture.Data) <= maxCoverBytes {
			extension, mimeType := coverType(picture)
			name := fmt.Sprintf("%s-%s%s", track.ID, track.Revision, extension)
			if cachedPath, cacheErr := writeCacheFile(filepath.Join(cacheDir, CoversDir), name, picture.Data); cacheErr == nil {
				track.CoverPath = cachedPath
				track.CoverMIME = mimeType
				track.HasCover = true
				track.CoverRevision = revisionForPath(cachedPath)
			} else {
				logger.Warn("cannot cache cover artwork", "path", path, "error", cacheErr)
			}
		} else {
			logger.Warn("cover artwork is too large; skipped", "path", path, "bytes", len(picture.Data))
		}
	}

	if lyrics := cleanLyrics(lyricsFrom(metadata)); lyrics != "" {
		if len(lyrics) <= maxLyricsBytes {
			if lineCount := lyricLineCount(lyrics); lineCount < lyricsMinLines {
				logger.Debug(
					"lyrics below minimum line count; treating as instrumental",
					"path", path,
					"lines", lineCount,
					"minimum", lyricsMinLines,
				)
			} else {
				name := fmt.Sprintf("%s-%s.lrc", track.ID, track.Revision)
				if cachedPath, cacheErr := writeCacheFile(filepath.Join(cacheDir, LyricsDir), name, []byte(lyrics)); cacheErr == nil {
					track.LyricsPath = cachedPath
					track.HasLyrics = true
				} else {
					logger.Warn("cannot cache lyrics", "path", path, "error", cacheErr)
				}
			}
		} else {
			logger.Warn("embedded lyrics are too large; skipped", "path", path, "bytes", len(lyrics))
		}
	}
}

func lyricLineCount(raw string) int {
	timestamps := make(map[int]struct{})
	plainLines := 0
	hasTimedLines := false

	for _, sourceLine := range strings.Split(raw, "\n") {
		if strings.TrimSpace(sourceLine) == "" || lyricMetadata.MatchString(sourceLine) {
			continue
		}

		stamps := lyricTimestamp.FindAllStringSubmatch(sourceLine, -1)
		text := lyricTimestamp.ReplaceAllString(sourceLine, "")
		text = lyricWordTimestamp.ReplaceAllString(text, "")
		if strings.TrimSpace(text) == "" {
			continue
		}

		if len(stamps) == 0 {
			plainLines++
			continue
		}

		hasTimedLines = true
		for _, stamp := range stamps {
			minutes, _ := strconv.Atoi(stamp[1])
			seconds, _ := strconv.Atoi(stamp[2])
			fraction := stamp[3]
			milliseconds := 0
			if fraction != "" {
				scale := 1
				for range len(fraction) {
					scale *= 10
				}
				parsed, _ := strconv.Atoi(fraction)
				milliseconds = parsed * 1000 / scale
			}
			timestamps[(minutes*60+seconds)*1000+milliseconds] = struct{}{}
		}
	}

	if hasTimedLines {
		return len(timestamps)
	}
	return plainLines
}

func lyricsFrom(metadata tag.Metadata) string {
	if value := cleanLyrics(metadata.Lyrics()); value != "" {
		return value
	}
	for key, value := range metadata.Raw() {
		lowerKey := strings.ToLower(key)
		if !strings.Contains(lowerKey, "lyric") {
			continue
		}
		switch typed := value.(type) {
		case string:
			if trimmed := cleanLyrics(typed); trimmed != "" {
				return trimmed
			}
		case []string:
			if trimmed := cleanLyrics(strings.Join(typed, "\n")); trimmed != "" {
				return trimmed
			}
		case fmt.Stringer:
			if trimmed := cleanLyrics(typed.String()); trimmed != "" {
				return trimmed
			}
		}
	}
	return ""
}

func coverType(picture *tag.Picture) (string, string) {
	extension := strings.ToLower(strings.TrimSpace(picture.Ext))
	if extension != "" && !strings.HasPrefix(extension, ".") {
		extension = "." + extension
	}
	switch extension {
	case ".jpg", ".jpeg":
		return ".jpg", "image/jpeg"
	case ".png":
		return ".png", "image/png"
	case ".webp":
		return ".webp", "image/webp"
	case ".gif":
		return ".gif", "image/gif"
	}

	mimeType := strings.ToLower(strings.TrimSpace(picture.MIMEType))
	switch mimeType {
	case "image/jpeg", "image/jpg":
		return ".jpg", "image/jpeg"
	case "image/png":
		return ".png", "image/png"
	case "image/webp":
		return ".webp", "image/webp"
	case "image/gif":
		return ".gif", "image/gif"
	}

	if len(picture.Data) > 0 {
		detected := http.DetectContentType(picture.Data)
		switch detected {
		case "image/jpeg":
			return ".jpg", detected
		case "image/png":
			return ".png", detected
		case "image/webp":
			return ".webp", detected
		case "image/gif":
			return ".gif", detected
		}
	}
	return ".jpg", "image/jpeg"
}

func writeCacheFile(directory, name string, data []byte) (string, error) {
	path := filepath.Join(directory, name)
	if info, err := os.Stat(path); err == nil && info.Size() == int64(len(data)) {
		return path, nil
	}

	temp, err := os.CreateTemp(directory, ".mwr-*")
	if err != nil {
		return "", err
	}
	tempName := temp.Name()
	defer os.Remove(tempName)

	if _, err := temp.Write(data); err != nil {
		temp.Close()
		return "", err
	}
	if err := temp.Chmod(0o600); err != nil {
		temp.Close()
		return "", err
	}
	if err := temp.Close(); err != nil {
		return "", err
	}
	if err := os.Rename(tempName, path); err != nil {
		return "", err
	}
	return path, nil
}

func cleanLine(value string) string {
	value = strings.TrimSpace(strings.Trim(value, "\x00"))
	if !utf8.ValidString(value) {
		value = strings.ToValidUTF8(value, "")
	}
	return strings.Join(strings.Fields(value), " ")
}

func cleanLyrics(value string) string {
	value = strings.TrimPrefix(value, "\ufeff")
	value = strings.ReplaceAll(value, "\r\n", "\n")
	value = strings.ReplaceAll(value, "\r", "\n")
	value = strings.TrimSpace(strings.Trim(value, "\x00"))
	if !utf8.ValidString(value) {
		value = strings.ToValidUTF8(value, "")
	}
	return value
}

func titleFromFilename(filename string) string {
	title := strings.TrimSuffix(filename, filepath.Ext(filename))
	title = leadingTrackNumber.ReplaceAllString(title, "")
	title = strings.ReplaceAll(title, "_", " ")
	title = cleanLine(title)
	if title == "" {
		return "Untitled"
	}
	return title
}

func trackID(relativePath string) string {
	sum := sha256.Sum256([]byte(relativePath))
	return hex.EncodeToString(sum[:10])
}

func revisionFor(info os.FileInfo) string {
	return strconv.FormatInt(info.ModTime().UnixNano(), 36) + "-" + strconv.FormatInt(info.Size(), 36)
}

func revisionForPath(path string) string {
	info, err := os.Stat(path)
	if err != nil {
		return ""
	}
	return revisionFor(info)
}
