package library

import (
	"net/http"
	"path/filepath"
	"strings"
)

var webmPictureTypes = map[string]string{
	"image/jpeg": "jpg",
	"image/jpg":  "jpg",
	"image/png":  "png",
	"image/webp": "webp",
	"image/gif":  "gif",
}

var webmPictureMIMEs = map[string]string{
	"jpg":  "image/jpeg",
	"png":  "image/png",
	"webp": "image/webp",
	"gif":  "image/gif",
}

func webmMayBePicture(name, mimeType string) bool {
	mimeType = strings.ToLower(strings.TrimSpace(mimeType))
	if mimeType == "" || strings.HasPrefix(mimeType, "image/") {
		return true
	}
	return webmPictureExtension(name) != ""
}

func webmPictureType(name, mimeType string, data []byte) (string, string) {
	mimeType = strings.ToLower(strings.TrimSpace(strings.Split(mimeType, ";")[0]))
	if extension, ok := webmPictureTypes[mimeType]; ok {
		return extension, webmPictureMIMEs[extension]
	}
	if extension := webmPictureExtension(name); extension != "" {
		return extension, webmPictureMIMEs[extension]
	}
	if extension, ok := webmPictureTypes[http.DetectContentType(data)]; ok {
		return extension, webmPictureMIMEs[extension]
	}
	return "", ""
}

func webmPictureExtension(name string) string {
	extension := strings.ToLower(strings.TrimPrefix(filepath.Ext(name), "."))
	if extension == "jpeg" {
		extension = "jpg"
	}
	if _, ok := webmPictureMIMEs[extension]; ok {
		return extension
	}
	return ""
}

func webmCoverPriority(name, mimeType string) int {
	score := 0
	lowerName := strings.ToLower(name)
	if strings.Contains(lowerName, "cover") || strings.Contains(lowerName, "front") || strings.Contains(lowerName, "album") {
		score += 4
	}
	if strings.HasPrefix(strings.ToLower(mimeType), "image/") {
		score += 2
	}
	if mimeType == "image/jpeg" || mimeType == "image/png" {
		score++
	}
	return score
}
