package bittorrent

import (
	"slices"
	"testing"
)

func TestSidecarsOfTheOnlyVideoAreEverySubtitle(t *testing.T) {
	paths := []string{"Movie.mkv", "Subs/2_English.srt", "Subs/French.ass", "Sample/movie-sample.mkv", "cover.jpg", "notes.txt"}
	if got := sidecarIndexes(paths, 0); !slices.Equal(got, []int{1, 2}) {
		t.Errorf("sidecars = %v, want both subtitle files", got)
	}
}

func TestSidecarsInAPackMatchTheEpisodeName(t *testing.T) {
	paths := []string{
		"S01/Show.S01E01.mkv", "S01/Show.S01E01.en.srt", "S01/Show.S01E01.forced.ass",
		"S01/Show.S01E02.mkv", "S01/Show.S01E02.en.srt", "S01/Show.S01E010.en.srt", "Subs/Show.S01E01.de.srt",
	}
	if got := sidecarIndexes(paths, 0); !slices.Equal(got, []int{1, 2}) {
		t.Errorf("sidecars = %v, want the episode's own files beside it", got)
	}
}
