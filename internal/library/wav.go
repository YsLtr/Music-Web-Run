package library

import (
	"bytes"
	"encoding/binary"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/dhowden/tag"
)

const (
	maxWAVMetadataBytes              = 32 << 20
	maxWAVInfoBytes                  = 1 << 20
	wavFormat           tag.Format   = "RIFF"
	wavFile             tag.FileType = "WAV"
)

var windows1252Runes = [32]rune{
	'\u20ac', '\uFFFD', '\u201a', '\u0192', '\u201e', '\u2026', '\u2020', '\u2021',
	'\u02c6', '\u2030', '\u0160', '\u2039', '\u0152', '\uFFFD', '\u017d', '\uFFFD',
	'\uFFFD', '\u2018', '\u2019', '\u201c', '\u201d', '\u2022', '\u2013', '\u2014',
	'\u02dc', '\u2122', '\u0161', '\u203a', '\u0153', '\uFFFD', '\u017e', '\u0178',
}

type wavMetadata struct {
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
	if strings.EqualFold(filepath.Ext(path), ".wav") {
		metadata, wavErr := readWAVMetadata(file)
		if wavErr == nil {
			return metadata, nil
		}
		if _, seekErr := file.Seek(0, io.SeekStart); seekErr != nil {
			return nil, wavErr
		}
		metadata, fallbackErr := tag.ReadFrom(file)
		if fallbackErr == nil {
			return metadata, nil
		}
		return nil, wavErr
	}
	return tag.ReadFrom(file)
}

func readWAVMetadata(source io.ReadSeeker) (tag.Metadata, error) {
	fileSize, err := source.Seek(0, io.SeekEnd)
	if err != nil {
		return nil, err
	}
	if _, err := source.Seek(0, io.SeekStart); err != nil {
		return nil, err
	}

	var header [12]byte
	if _, err := io.ReadFull(source, header[:]); err != nil {
		return nil, tag.ErrNoTagsFound
	}
	container := string(header[0:4])
	if (container != "RIFF" && container != "RF64") || string(header[8:12]) != "WAVE" {
		return nil, tag.ErrNoTagsFound
	}

	metadata := &wavMetadata{raw: make(map[string]interface{})}
	var dataSize uint64
	hasDataSize := false
	var id3Data []byte

	for offset := int64(12); offset+8 <= fileSize; {
		if _, err := source.Seek(offset, io.SeekStart); err != nil {
			break
		}

		var chunkHeader [8]byte
		if _, err := io.ReadFull(source, chunkHeader[:]); err != nil {
			break
		}
		chunkID := string(chunkHeader[0:4])
		chunkSize := int64(binary.LittleEndian.Uint32(chunkHeader[4:8]))
		dataOffset := offset + 8

		if chunkSize == 0xFFFFFFFF {
			if chunkID == "data" && hasDataSize {
				chunkSize = int64(dataSize)
			} else {
				break
			}
		}
		if chunkSize < 0 || dataOffset > fileSize || chunkSize > fileSize-dataOffset {
			break
		}

		switch {
		case chunkID == "ds64":
			if chunkSize >= 24 {
				var ds64 [24]byte
				if _, err := io.ReadFull(source, ds64[:]); err == nil {
					dataSize = binary.LittleEndian.Uint64(ds64[8:16])
					hasDataSize = true
				}
			}
		case chunkID == "LIST" && chunkSize >= 4:
			readSize := chunkSize
			if readSize > maxWAVInfoBytes {
				readSize = maxWAVInfoBytes
			}
			data := make([]byte, int(readSize))
			if _, err := io.ReadFull(source, data); err == nil {
				metadata.readInfoList(data)
			}
		case isWAVID3Chunk(chunkID):
			if chunkSize <= maxWAVMetadataBytes {
				data := make([]byte, int(chunkSize))
				if _, err := io.ReadFull(source, data); err == nil {
					id3Data = data
				}
			}
		}

		next := dataOffset + chunkSize
		if chunkSize%2 == 1 {
			next++
		}
		if next <= offset {
			break
		}
		offset = next
	}

	if id3Data != nil {
		if id3, err := tag.ReadID3v2Tags(bytes.NewReader(id3Data)); err == nil {
			metadata.mergeID3(id3)
		}
	}
	if metadata.empty() {
		return nil, tag.ErrNoTagsFound
	}
	return metadata, nil
}

func isWAVID3Chunk(chunkID string) bool {
	return strings.EqualFold(strings.TrimRight(chunkID, "\x00 "), "ID3")
}

func (metadata *wavMetadata) readInfoList(data []byte) {
	if len(data) < 4 || string(data[0:4]) != "INFO" {
		return
	}
	for offset := 4; offset+8 <= len(data); {
		fieldID := string(data[offset : offset+4])
		fieldSize := int(binary.LittleEndian.Uint32(data[offset+4 : offset+8]))
		valueStart := offset + 8
		if fieldSize > len(data)-valueStart {
			return
		}
		valueEnd := valueStart + fieldSize
		metadata.setInfo(fieldID, decodeRIFFText(data[valueStart:valueEnd]))
		next := valueEnd
		if fieldSize%2 == 1 {
			next++
		}
		if next <= offset {
			return
		}
		offset = next
	}
}

func (metadata *wavMetadata) setInfo(fieldID, rawValue string) {
	metadata.raw[fieldID] = rawValue

	switch fieldID {
	case "ILYR":
		if metadata.lyrics == "" {
			metadata.lyrics = cleanLyrics(rawValue)
		}
		return
	}

	value := cleanLine(rawValue)
	if value == "" {
		return
	}
	switch fieldID {
	case "INAM":
		metadata.title = value
	case "IART":
		metadata.artist = value
	case "IPRD":
		metadata.album = value
	case "IAAR":
		metadata.albumArtist = value
	case "IMUS":
		metadata.composer = value
	case "IGNR":
		metadata.genre = value
	case "ICMT":
		metadata.comment = value
	case "ICRD":
		if metadata.year == 0 {
			metadata.year = parseWAVYear(value)
		}
	case "ITRK", "IPRT":
		if metadata.track == 0 {
			metadata.track, metadata.trackTotal = parseWAVNumber(value)
		}
	case "IDIS":
		if metadata.disc == 0 {
			metadata.disc, metadata.discTotal = parseWAVNumber(value)
		}
	}
}

func (metadata *wavMetadata) mergeID3(id3 tag.Metadata) {
	if value := cleanLine(id3.Title()); value != "" {
		metadata.title = value
	}
	if value := cleanLine(id3.Artist()); value != "" {
		metadata.artist = value
	}
	if value := cleanLine(id3.Album()); value != "" {
		metadata.album = value
	}
	if value := cleanLine(id3.AlbumArtist()); value != "" {
		metadata.albumArtist = value
	}
	if value := cleanLine(id3.Composer()); value != "" {
		metadata.composer = value
	}
	if value := cleanLine(id3.Genre()); value != "" {
		metadata.genre = value
	}
	if value := cleanLine(id3.Comment()); value != "" {
		metadata.comment = value
	}
	if value := cleanLyrics(lyricsFrom(id3)); value != "" {
		metadata.lyrics = value
	}
	if value := id3.Year(); value != 0 {
		metadata.year = value
	}
	if number, total := id3.Track(); number != 0 {
		metadata.track = number
		metadata.trackTotal = total
	}
	if number, total := id3.Disc(); number != 0 {
		metadata.disc = number
		metadata.discTotal = total
	}
	if picture := id3.Picture(); picture != nil && len(picture.Data) > 0 {
		metadata.picture = picture
	}
}

func (metadata *wavMetadata) empty() bool {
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

func (metadata *wavMetadata) Format() tag.Format {
	return wavFormat
}

func (metadata *wavMetadata) FileType() tag.FileType {
	return wavFile
}

func (metadata *wavMetadata) Title() string {
	return metadata.title
}

func (metadata *wavMetadata) Artist() string {
	return metadata.artist
}

func (metadata *wavMetadata) Album() string {
	return metadata.album
}

func (metadata *wavMetadata) AlbumArtist() string {
	return metadata.albumArtist
}

func (metadata *wavMetadata) Composer() string {
	return metadata.composer
}

func (metadata *wavMetadata) Genre() string {
	return metadata.genre
}

func (metadata *wavMetadata) Year() int {
	return metadata.year
}

func (metadata *wavMetadata) Track() (int, int) {
	return metadata.track, metadata.trackTotal
}

func (metadata *wavMetadata) Disc() (int, int) {
	return metadata.disc, metadata.discTotal
}

func (metadata *wavMetadata) Picture() *tag.Picture {
	return metadata.picture
}

func (metadata *wavMetadata) Lyrics() string {
	return metadata.lyrics
}

func (metadata *wavMetadata) Comment() string {
	return metadata.comment
}

func (metadata *wavMetadata) Raw() map[string]interface{} {
	return metadata.raw
}

func decodeRIFFText(data []byte) string {
	if len(data) >= 2 {
		if data[0] == 0xFF && data[1] == 0xFE {
			return strings.TrimRight(decodeUTF16(data[2:], binary.LittleEndian), "\x00")
		}
		if data[0] == 0xFE && data[1] == 0xFF {
			return strings.TrimRight(decodeUTF16(data[2:], binary.BigEndian), "\x00")
		}
	}
	data = bytes.TrimRight(data, "\x00")
	if len(data) >= 3 && data[0] == 0xEF && data[1] == 0xBB && data[2] == 0xBF {
		data = data[3:]
	}
	if utf8.Valid(data) {
		return string(data)
	}
	return decodeWindows1252(data)
}

func decodeUTF16(data []byte, order binary.ByteOrder) string {
	if len(data)%2 == 1 {
		data = data[:len(data)-1]
	}
	units := make([]uint16, len(data)/2)
	for index := range units {
		units[index] = order.Uint16(data[index*2 : index*2+2])
	}
	return string(utf16.Decode(units))
}

func decodeWindows1252(data []byte) string {
	var builder strings.Builder
	builder.Grow(len(data))
	for _, value := range data {
		if value >= 0x80 && value <= 0x9F {
			builder.WriteRune(windows1252Runes[value-0x80])
			continue
		}
		builder.WriteRune(rune(value))
	}
	return builder.String()
}

func parseWAVYear(value string) int {
	for _, field := range strings.FieldsFunc(value, func(character rune) bool {
		return character < '0' || character > '9'
	}) {
		if len(field) != 4 {
			continue
		}
		year, err := strconv.Atoi(field)
		if err == nil && year >= 1000 && year <= 9999 {
			return year
		}
	}
	return 0
}

func parseWAVNumber(value string) (int, int) {
	fields := strings.FieldsFunc(value, func(character rune) bool {
		return character < '0' || character > '9'
	})
	if len(fields) == 0 {
		return 0, 0
	}
	number, _ := strconv.Atoi(fields[0])
	total := 0
	if len(fields) > 1 {
		total, _ = strconv.Atoi(fields[1])
	}
	return number, total
}
