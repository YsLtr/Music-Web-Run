package library

import "strings"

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
