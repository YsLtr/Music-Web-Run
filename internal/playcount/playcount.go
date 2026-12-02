package playcount

import (
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	FileName          = "playcounts.json"
	maxEventsPerTrack = 10000
)

type Entry struct {
	TrackID string
	Count   int
}

type Store struct {
	path   string
	window time.Duration
	logger *slog.Logger

	mu     sync.Mutex
	tracks map[string][]int64
}

type filePayload struct {
	Version       int                `json:"version"`
	WindowSeconds int64              `json:"windowSeconds"`
	Tracks        map[string][]int64 `json:"tracks"`
}

func Open(cacheDir string, window time.Duration, logger *slog.Logger) *Store {
	if window <= 0 {
		window = 7 * 24 * time.Hour
	}
	if logger == nil {
		logger = slog.Default()
	}
	store := &Store{
		path:   filepath.Join(cacheDir, FileName),
		window: window,
		logger: logger,
		tracks: make(map[string][]int64),
	}
	store.load()
	return store
}

func (s *Store) Path() string {
	return s.path
}

func (s *Store) Window() time.Duration {
	return s.window
}

func (s *Store) Record(trackID string, at time.Time) error {
	trackID = strings.TrimSpace(trackID)
	if trackID == "" {
		return errors.New("empty track ID")
	}
	if at.IsZero() {
		at = time.Now()
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	cutoff := at.Add(-s.window).Unix()
	events := prune(s.tracks[trackID], cutoff)
	events = append(events, at.Unix())
	if len(events) > maxEventsPerTrack {
		events = events[len(events)-maxEventsPerTrack:]
	}
	s.tracks[trackID] = events
	return s.saveLocked()
}

func (s *Store) Ranking(now time.Time) []Entry {
	if now.IsZero() {
		now = time.Now()
	}
	cutoff := now.Add(-s.window).Unix()

	s.mu.Lock()
	defer s.mu.Unlock()

	entries := make([]Entry, 0, len(s.tracks))
	for trackID, events := range s.tracks {
		count := 0
		for _, timestamp := range events {
			if timestamp > cutoff {
				count++
			}
		}
		if count > 0 {
			entries = append(entries, Entry{TrackID: trackID, Count: count})
		}
	}
	sort.Slice(entries, func(i, j int) bool {
		if entries[i].Count != entries[j].Count {
			return entries[i].Count > entries[j].Count
		}
		return entries[i].TrackID < entries[j].TrackID
	})
	return entries
}

func (s *Store) Count(trackID string, now time.Time) int {
	if now.IsZero() {
		now = time.Now()
	}
	cutoff := now.Add(-s.window).Unix()

	s.mu.Lock()
	defer s.mu.Unlock()

	count := 0
	for _, timestamp := range s.tracks[trackID] {
		if timestamp > cutoff {
			count++
		}
	}
	return count
}

func (s *Store) load() {
	data, err := os.ReadFile(s.path)
	if err != nil {
		if !errors.Is(err, os.ErrNotExist) {
			s.logger.Warn("cannot read play counts; starting empty", "path", s.path, "error", err)
		}
		return
	}

	var payload filePayload
	if err := json.Unmarshal(data, &payload); err != nil {
		s.logger.Warn("cannot decode play counts; starting empty", "path", s.path, "error", err)
		return
	}

	cutoff := time.Now().Add(-s.window).Unix()
	for trackID, events := range payload.Tracks {
		trackID = strings.TrimSpace(trackID)
		if trackID == "" {
			continue
		}
		pruned := prune(events, cutoff)
		if len(pruned) > 0 {
			s.tracks[trackID] = pruned
		}
	}
	if len(s.tracks) > 0 {
		s.logger.Info("play counts loaded", "tracks", len(s.tracks), "window", s.window, "path", s.path)
	}
}

func (s *Store) saveLocked() error {
	directory := filepath.Dir(s.path)
	if err := os.MkdirAll(directory, 0o700); err != nil {
		return fmt.Errorf("create play count directory: %w", err)
	}

	data, err := json.Marshal(filePayload{
		Version:       1,
		WindowSeconds: int64(s.window / time.Second),
		Tracks:        s.tracks,
	})
	if err != nil {
		return fmt.Errorf("encode play counts: %w", err)
	}

	temp, err := os.CreateTemp(directory, ".playcounts-*")
	if err != nil {
		return fmt.Errorf("create play count file: %w", err)
	}
	tempPath := temp.Name()
	defer os.Remove(tempPath)

	if _, err := temp.Write(data); err != nil {
		temp.Close()
		return fmt.Errorf("write play counts: %w", err)
	}
	if err := temp.Chmod(0o600); err != nil {
		temp.Close()
		return fmt.Errorf("chmod play counts: %w", err)
	}
	if err := temp.Close(); err != nil {
		return fmt.Errorf("close play counts: %w", err)
	}
	if err := os.Rename(tempPath, s.path); err != nil {
		return fmt.Errorf("replace play counts: %w", err)
	}
	return nil
}

func prune(events []int64, cutoff int64) []int64 {
	result := make([]int64, 0, len(events))
	for _, timestamp := range events {
		if timestamp > cutoff {
			result = append(result, timestamp)
		}
	}
	if !sort.SliceIsSorted(result, func(i, j int) bool { return result[i] < result[j] }) {
		sort.Slice(result, func(i, j int) bool { return result[i] < result[j] })
	}
	if len(result) > maxEventsPerTrack {
		result = result[len(result)-maxEventsPerTrack:]
	}
	return result
}
