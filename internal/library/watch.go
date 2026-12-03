package library

import (
	"context"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/fsnotify/fsnotify"
)

const DefaultWatchDebounce = 1500 * time.Millisecond

type WatchOptions struct {
	Root     string
	Debounce time.Duration
	Logger   *slog.Logger
	Reload   func() error
}

type Watcher struct {
	root     string
	debounce time.Duration
	logger   *slog.Logger
	reload   func() error
	watcher  *fsnotify.Watcher
	dirs     map[string]struct{}

	closeOnce sync.Once
}

func NewWatcher(options WatchOptions) (*Watcher, error) {
	if options.Reload == nil {
		return nil, fmt.Errorf("watch reload callback is required")
	}
	if options.Logger == nil {
		options.Logger = slog.Default()
	}
	if options.Debounce <= 0 {
		options.Debounce = DefaultWatchDebounce
	}
	root, err := filepath.Abs(options.Root)
	if err != nil {
		return nil, fmt.Errorf("resolve watched music directory: %w", err)
	}
	info, err := os.Stat(root)
	if err != nil {
		return nil, fmt.Errorf("stat watched music directory: %w", err)
	}
	if !info.IsDir() {
		return nil, fmt.Errorf("watched music path is not a directory: %s", root)
	}

	notifier, err := fsnotify.NewWatcher()
	if err != nil {
		return nil, fmt.Errorf("create filesystem watcher: %w", err)
	}
	watcher := &Watcher{
		root:     root,
		debounce: options.Debounce,
		logger:   options.Logger,
		reload:   options.Reload,
		watcher:  notifier,
		dirs:     make(map[string]struct{}),
	}
	if err := watcher.addTree(root); err != nil {
		_ = notifier.Close()
		return nil, err
	}
	return watcher, nil
}

func (w *Watcher) Run(ctx context.Context) {
	reloadRequests := make(chan struct{}, 1)
	go w.runReloader(ctx, reloadRequests)

	var timer *time.Timer
	var timerC <-chan time.Time
	defer func() {
		if timer != nil {
			timer.Stop()
		}
	}()

	for {
		select {
		case <-ctx.Done():
			return
		case event, ok := <-w.watcher.Events:
			if !ok {
				return
			}
			if !w.handleEvent(event) {
				continue
			}
			if timer == nil {
				timer = time.NewTimer(w.debounce)
			} else {
				if !timer.Stop() {
					select {
					case <-timer.C:
					default:
					}
				}
				timer.Reset(w.debounce)
			}
			timerC = timer.C
		case err, ok := <-w.watcher.Errors:
			if !ok {
				return
			}
			w.logger.Warn("music library watcher error", "error", err)
		case <-timerC:
			timerC = nil
			select {
			case reloadRequests <- struct{}{}:
			default:
			}
		}
	}
}

func (w *Watcher) Close() error {
	var err error
	w.closeOnce.Do(func() {
		err = w.watcher.Close()
	})
	return err
}

func (w *Watcher) runReloader(ctx context.Context, requests <-chan struct{}) {
	for {
		select {
		case <-ctx.Done():
			return
		case <-requests:
			w.logger.Info("music library changed; rescanning")
			if err := w.reload(); err != nil {
				w.logger.Error("music library rescan failed; keeping previous index", "error", err)
			}
		}
	}
}

func (w *Watcher) handleEvent(event fsnotify.Event) bool {
	path := filepath.Clean(event.Name)
	if w.hiddenPath(path) {
		return false
	}

	if event.Op&(fsnotify.Create|fsnotify.Rename) != 0 {
		if info, err := os.Stat(path); err == nil && info.IsDir() {
			if w.hiddenDirectory(path) {
				return false
			}
			if err := w.addTree(path); err != nil {
				w.logger.Warn("cannot watch new music directory", "path", path, "error", err)
			}
			return true
		}
	}

	if event.Op&(fsnotify.Remove|fsnotify.Rename) != 0 {
		if _, ok := w.dirs[path]; ok {
			w.removeSubtree(path)
			return true
		}
	}
	if _, ok := audioExtensions[strings.ToLower(filepath.Ext(path))]; ok {
		return true
	}
	return false
}

func (w *Watcher) addTree(root string) error {
	root = filepath.Clean(root)
	var firstErr error
	err := filepath.WalkDir(root, func(path string, entry os.DirEntry, walkErr error) error {
		if walkErr != nil {
			w.logger.Warn("cannot inspect music directory for watching", "path", path, "error", walkErr)
			return nil
		}
		if !entry.IsDir() {
			return nil
		}
		if path != w.root && strings.HasPrefix(entry.Name(), ".") {
			return filepath.SkipDir
		}
		if _, ok := w.dirs[path]; ok {
			return nil
		}
		if err := w.watcher.Add(path); err != nil {
			if path == root {
				firstErr = fmt.Errorf("watch music directory: %w", err)
			} else {
				w.logger.Warn("cannot watch music directory", "path", path, "error", err)
			}
			return nil
		}
		w.dirs[path] = struct{}{}
		return nil
	})
	if err != nil && firstErr == nil {
		firstErr = fmt.Errorf("walk watched music directory: %w", err)
	}
	return firstErr
}

func (w *Watcher) removeSubtree(root string) {
	prefix := root + string(filepath.Separator)
	for dir := range w.dirs {
		if dir == root || strings.HasPrefix(dir, prefix) {
			_ = w.watcher.Remove(dir)
			delete(w.dirs, dir)
		}
	}
}

func (w *Watcher) hiddenPath(path string) bool {
	relative, err := filepath.Rel(w.root, path)
	if err != nil || relative == "." || relative == "" {
		return false
	}
	parts := strings.Split(relative, string(filepath.Separator))
	for _, part := range parts[:len(parts)-1] {
		if strings.HasPrefix(part, ".") {
			return true
		}
	}
	return false
}

func (w *Watcher) hiddenDirectory(path string) bool {
	relative, err := filepath.Rel(w.root, path)
	if err != nil || relative == "." || relative == "" {
		return false
	}
	for _, part := range strings.Split(relative, string(filepath.Separator)) {
		if strings.HasPrefix(part, ".") {
			return true
		}
	}
	return false
}
