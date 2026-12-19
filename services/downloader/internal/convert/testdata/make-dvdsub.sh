#!/bin/sh
# Remakes dvdsub.mks, which holds only one English DVD picture subtitle track, from text
# written here. ffmpeg cannot draw text subtitles as pictures, so spumux from dvdauthor draws
# them first. Run it in Docker from this folder:
#   docker run --rm -v "$PWD":/work -w /work debian:bookworm-slim sh make-dvdsub.sh
set -eu
apt-get update -qq
apt-get install -y -qq --no-install-recommends ffmpeg dvdauthor fonts-dejavu-core >/dev/null
tmp=$(mktemp -d)
cat >"$tmp/in.srt" <<'SRT'
1
00:00:00,500 --> 00:00:02,000
Hello from the test

2
00:00:02,500 --> 00:00:04,000
The second line reads well
SRT
cat >"$tmp/subs.xml" <<XML
<subpictures><stream><textsub filename="$tmp/in.srt" characterset="UTF-8" fontsize="28.0"
font="DejaVuSans.ttf" horizontal-alignment="center" vertical-alignment="bottom"
bottom-margin="40" subtitle-fps="29.97" movie-fps="29.97" movie-width="720" movie-height="480"/></stream></subpictures>
XML
mkdir -p "$HOME/.spumux"
ln -sf /usr/share/fonts/truetype/dejavu/DejaVuSans.ttf "$HOME/.spumux/DejaVuSans.ttf"
ffmpeg -v error -f lavfi -i color=black:s=720x480:r=30000/1001:d=5 -target ntsc-dvd -an "$tmp/video.mpg"
VIDEO_FORMAT=NTSC spumux -s0 "$tmp/subs.xml" <"$tmp/video.mpg" >"$tmp/subbed.mpg"
# Re-encoding the pictures with dvdsub stores a palette, as a real DVD rip has.
ffmpeg -v error -y -canvas_size 720x480 -i "$tmp/subbed.mpg" -map 0:s -c:s dvdsub \
	-metadata:s:s:0 language=eng -f matroska dvdsub.mks
