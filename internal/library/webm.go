package library

import (
	"bytes"
	"errors"
	"io"
	"net/http"
	"path/filepath"
	"strings"

	"github.com/dhowden/tag"
)

const (
	webmFormat             tag.Format   = "EBML"
	webmFile               tag.FileType = "WEBA"
	maxEBMLHeaderBytes                  = 12
	maxEBMLDepth                        = 8
	maxEBMLTextBytes                    = 2 << 20
	maxEBMLAttachmentBytes              = maxCoverBytes
)

const (
	idEBML            = 0x1A45DFA3
	idSegment         = 0x18538067
	idInfo            = 0x1549A966
	idTitle           = 0x7BA9
	idTags            = 0x1254C367
	idTag             = 0x7373
	idSimpleTag       = 0x67C8
	idTagName         = 0x45A3
	idTagString       = 0x4487
	idTagBinary       = 0x4485
	idAttachments     = 0x1941A469
	idAttachedFile    = 0x61A7
	idFileDescription = 0x467E
	idFileName        = 0x466E
	idFileMimeType    = 0x4660
	idFileData        = 0x465C
)

var errInvalidEBML = errors.New("invalid EBML element")

type ebmlElement struct {
	id          uint64
	dataOffset  int64
	dataSize    int64
	end         int64
	sizeUnknown bool
}

type webmParser struct {
	source     io.ReadSeeker
	metadata   *fileMetadata
	coverScore int
}

func readWebMMetadata(source io.ReadSeeker) (tag.Metadata, error) {
	fileSize, err := source.Seek(0, io.SeekEnd)
	if err != nil {
		return nil, err
	}
	if _, err := source.Seek(0, io.SeekStart); err != nil {
		return nil, err
	}
	var magic [4]byte
	if _, err := io.ReadFull(source, magic[:]); err != nil {
		return nil, tag.ErrNoTagsFound
	}
	if magic != [4]byte{0x1A, 0x45, 0xDF, 0xA3} {
		return nil, tag.ErrNoTagsFound
	}

	metadata := &fileMetadata{
		format:   webmFormat,
		fileType: webmFile,
		raw:      make(map[string]interface{}),
	}
	parser := &webmParser{source: source, metadata: metadata}
	parser.walk(0, fileSize, 0)
	if metadata.empty() {
		return nil, tag.ErrNoTagsFound
	}
	return metadata, nil
}

func (parser *webmParser) walk(start, end int64, depth int) {
	if depth > maxEBMLDepth {
		return
	}
	for offset := start; offset < end; {
		element, err := readEBMLElement(parser.source, offset, end)
		if err != nil {
			return
		}
		next := element.end
		if element.sizeUnknown {
			if element.id != idSegment {
				return
			}
			next = end
		}
		switch element.id {
		case idSegment:
			parser.walk(element.dataOffset, next, depth+1)
		case idInfo:
			parser.parseInfo(element.dataOffset, next)
		case idTags:
			parser.parseTags(element.dataOffset, next)
		case idAttachments:
			parser.parseAttachments(element.dataOffset, next)
		}
		if next <= offset {
			return
		}
		offset = next
	}
}

func (parser *webmParser) parseInfo(start, end int64) {
	for offset := start; offset < end; {
		element, err := readEBMLElement(parser.source, offset, end)
		if err != nil {
			return
		}
		if element.id == idTitle && parser.metadata.title == "" {
			parser.metadata.title = cleanLine(parser.readText(element))
		}
		if element.sizeUnknown {
			return
		}
		if element.end <= offset {
			return
		}
		offset = element.end
	}
}

func (parser *webmParser) parseTags(start, end int64) {
	for offset := start; offset < end; {
		element, err := readEBMLElement(parser.source, offset, end)
		if err != nil {
			return
		}
		if element.id == idTag {
			parser.parseTag(element.dataOffset, element.end)
		}
		if element.sizeUnknown {
			return
		}
		if element.end <= offset {
			return
		}
		offset = element.end
	}
}

func (parser *webmParser) parseTag(start, end int64) {
	for offset := start; offset < end; {
		element, err := readEBMLElement(parser.source, offset, end)
		if err != nil {
			return
		}
		if element.id == idSimpleTag {
			parser.parseSimpleTag(element.dataOffset, element.end)
		}
		if element.sizeUnknown {
			return
		}
		if element.end <= offset {
			return
		}
		offset = element.end
	}
}

func (parser *webmParser) parseSimpleTag(start, end int64) {
	var name string
	var value string
	for offset := start; offset < end; {
		element, err := readEBMLElement(parser.source, offset, end)
		if err != nil {
			return
		}
		switch element.id {
		case idTagName:
			name = parser.readText(element)
		case idTagString:
			value = parser.readText(element)
		case idSimpleTag:
			parser.parseSimpleTag(element.dataOffset, element.end)
		case idTagBinary:
		}
		if element.sizeUnknown {
			return
		}
		if element.end <= offset {
			return
		}
		offset = element.end
	}
	if name != "" && value != "" {
		parser.metadata.setWebMTag(name, value)
	}
}

func (parser *webmParser) parseAttachments(start, end int64) {
	for offset := start; offset < end; {
		element, err := readEBMLElement(parser.source, offset, end)
		if err != nil {
			return
		}
		if element.id == idAttachedFile {
			parser.parseAttachedFile(element.dataOffset, element.end)
		}
		if element.sizeUnknown {
			return
		}
		if element.end <= offset {
			return
		}
		offset = element.end
	}
}

func (parser *webmParser) parseAttachedFile(start, end int64) {
	var name string
	var mimeType string
	var description string
	var data []byte
	for offset := start; offset < end; {
		element, err := readEBMLElement(parser.source, offset, end)
		if err != nil {
			return
		}
		switch element.id {
		case idFileName:
			name = parser.readText(element)
		case idFileMimeType:
			mimeType = parser.readText(element)
		case idFileDescription:
			description = parser.readText(element)
		case idFileData:
			if data == nil && webmMayBePicture(name, mimeType) {
				data = parser.readBinary(element, maxEBMLAttachmentBytes)
			}
		}
		if element.sizeUnknown {
			return
		}
		if element.end <= offset {
			return
		}
		offset = element.end
	}
	if len(data) == 0 {
		return
	}

	extension, pictureMIME := webmPictureType(name, mimeType, data)
	if extension == "" {
		return
	}
	score := webmCoverPriority(name, pictureMIME)
	if parser.metadata.picture != nil && score <= parser.coverScore {
		return
	}
	parser.metadata.picture = &tag.Picture{
		Ext:         extension,
		MIMEType:    pictureMIME,
		Type:        "Cover (front)",
		Description: cleanLine(description),
		Data:        data,
	}
	parser.coverScore = score
}

func (parser *webmParser) readText(element ebmlElement) string {
	if element.sizeUnknown || element.dataSize <= 0 || element.dataSize > maxEBMLTextBytes {
		return ""
	}
	data := make([]byte, int(element.dataSize))
	if _, err := parser.source.Seek(element.dataOffset, io.SeekStart); err != nil {
		return ""
	}
	if _, err := io.ReadFull(parser.source, data); err != nil {
		return ""
	}
	return string(bytes.TrimRight(data, "\x00"))
}

func (parser *webmParser) readBinary(element ebmlElement, limit int64) []byte {
	if element.sizeUnknown || element.dataSize <= 0 || element.dataSize > limit {
		return nil
	}
	data := make([]byte, int(element.dataSize))
	if _, err := parser.source.Seek(element.dataOffset, io.SeekStart); err != nil {
		return nil
	}
	if _, err := io.ReadFull(parser.source, data); err != nil {
		return nil
	}
	return data
}

func (metadata *fileMetadata) setWebMTag(name, value string) {
	name = strings.TrimSpace(name)
	if name == "" {
		return
	}
	key := strings.ToUpper(name)
	metadata.raw["WEBM:"+key] = value

	switch key {
	case "LYRICS", "UNSYNCEDLYRICS":
		if metadata.lyrics == "" {
			metadata.lyrics = cleanLyrics(value)
		}
		return
	case "TOTAL_PARTS", "TOTALTRACKS", "TOTAL TRACKS":
		if metadata.trackTotal == 0 {
			number, total := parseWAVNumber(value)
			if total != 0 {
				metadata.trackTotal = total
			} else {
				metadata.trackTotal = number
			}
		}
		return
	case "DISC_TOTAL", "TOTALDISCS", "TOTAL DISCS":
		if metadata.discTotal == 0 {
			number, total := parseWAVNumber(value)
			if total != 0 {
				metadata.discTotal = total
			} else {
				metadata.discTotal = number
			}
		}
		return
	}

	cleaned := cleanLine(value)
	if cleaned == "" {
		return
	}
	switch key {
	case "TITLE":
		metadata.title = cleaned
	case "ARTIST":
		metadata.artist = appendWebMValue(metadata.artist, cleaned)
	case "ALBUM":
		if metadata.album == "" {
			metadata.album = cleaned
		}
	case "ALBUM_ARTIST", "ALBUMARTIST", "ALBUM ARTIST":
		if metadata.albumArtist == "" {
			metadata.albumArtist = cleaned
		}
	case "COMPOSER":
		metadata.composer = appendWebMValue(metadata.composer, cleaned)
	case "GENRE":
		if metadata.genre == "" {
			metadata.genre = cleaned
		}
	case "COMMENT", "DESCRIPTION":
		if metadata.comment == "" {
			metadata.comment = cleaned
		}
	case "DATE_RELEASED", "DATERELEASED", "DATE RECORDED", "DATE_RECORDED", "DATE", "YEAR":
		if metadata.year == 0 {
			metadata.year = parseWAVYear(cleaned)
		}
	case "TRACK_NUMBER", "TRACKNUMBER", "TRACK NUMBER", "TRACK", "PART_NUMBER":
		if metadata.track == 0 {
			metadata.track, metadata.trackTotal = parseWAVNumber(cleaned)
		}
	case "DISC_NUMBER", "DISCNUMBER", "DISC NUMBER", "DISC":
		if metadata.disc == 0 {
			metadata.disc, metadata.discTotal = parseWAVNumber(cleaned)
		}
	}
}

func appendWebMValue(existing, value string) string {
	if existing == "" {
		return value
	}
	if strings.Contains(existing, value) {
		return existing
	}
	return existing + "; " + value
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
	switch mimeType {
	case "image/jpeg", "image/jpg":
		return "jpg", "image/jpeg"
	case "image/png":
		return "png", "image/png"
	case "image/webp":
		return "webp", "image/webp"
	case "image/gif":
		return "gif", "image/gif"
	}
	if extension := webmPictureExtension(name); extension != "" {
		return extension, webmPictureMIME(extension)
	}
	switch http.DetectContentType(data) {
	case "image/jpeg":
		return "jpg", "image/jpeg"
	case "image/png":
		return "png", "image/png"
	case "image/webp":
		return "webp", "image/webp"
	case "image/gif":
		return "gif", "image/gif"
	}
	return "", ""
}

func webmPictureExtension(name string) string {
	switch strings.ToLower(strings.TrimPrefix(filepath.Ext(name), ".")) {
	case "jpg", "jpeg":
		return "jpg"
	case "png":
		return "png"
	case "webp":
		return "webp"
	case "gif":
		return "gif"
	default:
		return ""
	}
}

func webmPictureMIME(extension string) string {
	switch extension {
	case "jpg":
		return "image/jpeg"
	case "png":
		return "image/png"
	case "webp":
		return "image/webp"
	case "gif":
		return "image/gif"
	default:
		return ""
	}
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

func readEBMLElement(source io.ReadSeeker, offset, limit int64) (ebmlElement, error) {
	if offset < 0 || offset >= limit {
		return ebmlElement{}, io.EOF
	}
	remaining := limit - offset
	if remaining > maxEBMLHeaderBytes {
		remaining = maxEBMLHeaderBytes
	}
	header := make([]byte, int(remaining))
	if _, err := source.Seek(offset, io.SeekStart); err != nil {
		return ebmlElement{}, err
	}
	count, err := io.ReadFull(source, header)
	if err != nil && err != io.ErrUnexpectedEOF {
		return ebmlElement{}, err
	}
	header = header[:count]
	if len(header) < 2 {
		return ebmlElement{}, io.ErrUnexpectedEOF
	}

	idLength := ebmlIDLength(header[0])
	if idLength == 0 || idLength >= len(header) {
		return ebmlElement{}, errInvalidEBML
	}
	var id uint64
	for index := 0; index < idLength; index++ {
		id = (id << 8) | uint64(header[index])
	}

	sizeLength := ebmlSizeLength(header[idLength])
	if sizeLength == 0 || idLength+sizeLength > len(header) {
		return ebmlElement{}, errInvalidEBML
	}
	size, sizeUnknown := parseEBMLSize(header[idLength : idLength+sizeLength])
	dataOffset := offset + int64(idLength+sizeLength)
	if sizeUnknown {
		return ebmlElement{
			id:          id,
			dataOffset:  dataOffset,
			end:         limit,
			sizeUnknown: true,
		}, nil
	}
	if size > uint64(limit-dataOffset) {
		return ebmlElement{}, errInvalidEBML
	}
	return ebmlElement{
		id:         id,
		dataOffset: dataOffset,
		dataSize:   int64(size),
		end:        dataOffset + int64(size),
	}, nil
}

func ebmlIDLength(first byte) int {
	switch {
	case first&0x80 != 0:
		return 1
	case first&0x40 != 0:
		return 2
	case first&0x20 != 0:
		return 3
	case first&0x10 != 0:
		return 4
	default:
		return 0
	}
}

func ebmlSizeLength(first byte) int {
	for length := 1; length <= 8; length++ {
		if first&(0x80>>(length-1)) != 0 {
			return length
		}
	}
	return 0
}

func parseEBMLSize(data []byte) (uint64, bool) {
	if len(data) == 0 || len(data) > 8 {
		return 0, false
	}
	marker := byte(1 << (8 - len(data)))
	value := uint64(data[0] & (marker - 1))
	for _, part := range data[1:] {
		value = (value << 8) | uint64(part)
	}
	maxValue := (uint64(1) << (7 * len(data))) - 1
	return value, value == maxValue
}
