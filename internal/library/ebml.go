package library

import (
	"errors"
	"io"
)

const maxEBMLHeaderBytes = 12

var errInvalidEBML = errors.New("invalid EBML element")

type ebmlElement struct {
	id          uint64
	dataOffset  int64
	dataSize    int64
	end         int64
	sizeUnknown bool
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
