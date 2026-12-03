package server

import (
	"encoding/binary"
	"fmt"
	"io"
	"os"
)

type trimmedWAV struct {
	file     *os.File
	size     int64
	pos      int64
	riffSize [4]byte
}

func newTrimmedWAV(file *os.File, size int64) *trimmedWAV {
	stream := &trimmedWAV{
		file: file,
		size: size,
	}
	binary.LittleEndian.PutUint32(stream.riffSize[:], uint32(size-8))
	return stream
}

func (stream *trimmedWAV) Read(p []byte) (int, error) {
	if stream.pos >= stream.size {
		return 0, io.EOF
	}
	if remaining := stream.size - stream.pos; int64(len(p)) > remaining {
		p = p[:remaining]
	}

	n, err := stream.file.Read(p)
	if n > 0 {
		start := int64(4) - stream.pos
		if start < 0 {
			start = 0
		}
		end := int64(8) - stream.pos
		if end > int64(n) {
			end = int64(n)
		}
		for i := start; i < end; i++ {
			p[i] = stream.riffSize[i-(int64(4)-stream.pos)]
		}
		stream.pos += int64(n)
	}
	return n, err
}

func (stream *trimmedWAV) Seek(offset int64, whence int) (int64, error) {
	var target int64
	switch whence {
	case io.SeekStart:
		target = offset
	case io.SeekCurrent:
		target = stream.pos + offset
	case io.SeekEnd:
		target = stream.size + offset
	default:
		return 0, fmt.Errorf("invalid seek whence %d", whence)
	}
	if target < 0 {
		return 0, fmt.Errorf("invalid seek offset %d", target)
	}
	if target > stream.size {
		target = stream.size
	}

	position, err := stream.file.Seek(target, io.SeekStart)
	if err != nil {
		return position, err
	}
	stream.pos = position
	return position, nil
}

func wavPlayableSize(file *os.File, fileSize int64) (int64, bool) {
	if fileSize < 12 {
		return 0, false
	}

	var header [12]byte
	if _, err := file.ReadAt(header[:], 0); err != nil {
		return 0, false
	}
	if string(header[0:4]) != "RIFF" || string(header[8:12]) != "WAVE" {
		return 0, false
	}

	var dataEnd int64
	dataChunks := 0
	for offset := int64(12); offset+8 <= fileSize; {
		var chunk [8]byte
		if _, err := file.ReadAt(chunk[:], offset); err != nil {
			return 0, false
		}

		chunkID := string(chunk[0:4])
		chunkSize := int64(binary.LittleEndian.Uint32(chunk[4:8]))
		dataOffset := offset + 8
		if chunkSize == 0xFFFFFFFF || chunkSize > fileSize-dataOffset {
			return 0, false
		}

		next := dataOffset + chunkSize
		if chunkSize&1 == 1 {
			next++
		}
		if next <= offset {
			return 0, false
		}

		if chunkID == "data" {
			dataChunks++
			if dataChunks > 1 {
				return 0, false
			}
			dataEnd = dataOffset + chunkSize
			if chunkSize&1 == 1 && dataEnd < fileSize {
				dataEnd++
			}
		}
		offset = next
	}

	if dataEnd <= 0 || dataEnd >= fileSize || dataEnd-8 > int64(^uint32(0)) {
		return 0, false
	}
	return dataEnd, true
}
