export interface Track {
  id: string;
  title: string;
  artist?: string;
  album?: string;
  albumArtist?: string;
  year?: number;
  trackNumber?: number;
  discNumber?: number;
  format: string;
  bytes: number;
  hasCover: boolean;
  hasLyrics: boolean;
  revision: string;
  coverRevision?: string;
}

export interface LibraryResponse {
  app: string;
  version: string;
  generatedAt: string;
  count: number;
  totalBytes: number;
  tracks: Track[];
}

export type CoverSize = "thumb" | "large";
export type ViewMode = "library" | "lyrics";

export interface LyricLine {
  id: string;
  time: number;
  text: string;
  translation?: string;
}

export interface LyricDocument {
  lines: LyricLine[];
  synced: boolean;
}
