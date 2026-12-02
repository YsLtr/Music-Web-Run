package library

import (
	"bytes"
	"io"

	"github.com/dhowden/tag"
)

const (
	webmFormat             tag.Format   = "EBML"
	webmFile               tag.FileType = "WEBA"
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

func (parser *webmParser) walkChildren(start, end int64, visit func(ebmlElement)) {
	for offset := start; offset < end; {
		element, err := readEBMLElement(parser.source, offset, end)
		if err != nil {
			return
		}
		visit(element)
		if element.sizeUnknown || element.end <= offset {
			return
		}
		offset = element.end
	}
}

func (parser *webmParser) parseInfo(start, end int64) {
	parser.walkChildren(start, end, func(element ebmlElement) {
		if element.id == idTitle && parser.metadata.title == "" {
			parser.metadata.title = cleanLine(parser.readText(element))
		}
	})
}

func (parser *webmParser) parseTags(start, end int64) {
	parser.walkChildren(start, end, func(element ebmlElement) {
		if element.id == idTag {
			parser.parseTag(element.dataOffset, element.end)
		}
	})
}

func (parser *webmParser) parseTag(start, end int64) {
	parser.walkChildren(start, end, func(element ebmlElement) {
		if element.id == idSimpleTag {
			parser.parseSimpleTag(element.dataOffset, element.end)
		}
	})
}

func (parser *webmParser) parseSimpleTag(start, end int64) {
	var name string
	var value string
	parser.walkChildren(start, end, func(element ebmlElement) {
		switch element.id {
		case idTagName:
			name = parser.readText(element)
		case idTagString:
			value = parser.readText(element)
		case idSimpleTag:
			parser.parseSimpleTag(element.dataOffset, element.end)
		case idTagBinary:
		}
	})
	if name != "" && value != "" {
		parser.metadata.setWebMTag(name, value)
	}
}

func (parser *webmParser) parseAttachments(start, end int64) {
	parser.walkChildren(start, end, func(element ebmlElement) {
		if element.id == idAttachedFile {
			parser.parseAttachedFile(element.dataOffset, element.end)
		}
	})
}

func (parser *webmParser) parseAttachedFile(start, end int64) {
	var name string
	var mimeType string
	var description string
	var data []byte
	parser.walkChildren(start, end, func(element ebmlElement) {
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
	})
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
