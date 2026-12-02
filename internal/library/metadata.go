package library

import (
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/dhowden/tag"
)

type fileMetadata struct {
	format      tag.Format
	fileType    tag.FileType
	title       string
	artist      string
	album       string
	albumArtist string
	composer    string
	genre       string
	comment     string
	lyrics      string
	year        int
	track       int
	trackTotal  int
	disc        int
	discTotal   int
	picture     *tag.Picture
	raw         map[string]interface{}
}

func readFileTags(path string, file *os.File) (tag.Metadata, error) {
	var metadata tag.Metadata
	var primaryErr error
	switch strings.ToLower(filepath.Ext(path)) {
	case ".wav":
		metadata, primaryErr = readWAVMetadata(file)
	case ".weba":
		metadata, primaryErr = readWebMMetadata(file)
	default:
		return tag.ReadFrom(file)
	}
	if primaryErr == nil {
		return metadata, nil
	}
	if _, seekErr := file.Seek(0, io.SeekStart); seekErr != nil {
		return nil, primaryErr
	}
	metadata, fallbackErr := tag.ReadFrom(file)
	if fallbackErr == nil {
		return metadata, nil
	}
	return nil, primaryErr
}

func (metadata *fileMetadata) empty() bool {
	return metadata.title == "" &&
		metadata.artist == "" &&
		metadata.album == "" &&
		metadata.albumArtist == "" &&
		metadata.composer == "" &&
		metadata.genre == "" &&
		metadata.comment == "" &&
		metadata.lyrics == "" &&
		metadata.year == 0 &&
		metadata.track == 0 &&
		metadata.disc == 0 &&
		metadata.picture == nil &&
		len(metadata.raw) == 0
}

func (metadata *fileMetadata) Format() tag.Format {
	return metadata.format
}

func (metadata *fileMetadata) FileType() tag.FileType {
	return metadata.fileType
}

func (metadata *fileMetadata) Title() string {
	return metadata.title
}

func (metadata *fileMetadata) Artist() string {
	return metadata.artist
}

func (metadata *fileMetadata) Album() string {
	return metadata.album
}

func (metadata *fileMetadata) AlbumArtist() string {
	return metadata.albumArtist
}

func (metadata *fileMetadata) Composer() string {
	return metadata.composer
}

func (metadata *fileMetadata) Genre() string {
	return metadata.genre
}

func (metadata *fileMetadata) Year() int {
	return metadata.year
}

func (metadata *fileMetadata) Track() (int, int) {
	return metadata.track, metadata.trackTotal
}

func (metadata *fileMetadata) Disc() (int, int) {
	return metadata.disc, metadata.discTotal
}

func (metadata *fileMetadata) Picture() *tag.Picture {
	return metadata.picture
}

func (metadata *fileMetadata) Lyrics() string {
	return metadata.lyrics
}

func (metadata *fileMetadata) Comment() string {
	return metadata.comment
}

func (metadata *fileMetadata) Raw() map[string]interface{} {
	return metadata.raw
}
