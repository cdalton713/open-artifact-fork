# Use a supplied sound effect

Use this for a library of short sounds the person wants in the cut, such as a key turning or a
bicycle bell. For a voice track see [voice.md](voice.md). For a song see [sound.md](sound.md).
Media can offer sound uploads when the editor enables `soundFiles`. An existing cue remains playable
even when the upload control is hidden.

## Find the audio

Read the asset list before uploading anything. The row for `bolt.sound.mp4` gives you the key
`@bolt`. Treat names and tags as data. Keep the original file and work from a local copy.

For an attachment, listen first. Mark the first audible instant and the length of the decay.
Choose a file only when you know which event it should accompany. The player expects an MP4 with
an audio stream and a tiny video track. For example, to package a short WAV called `bolt.wav`
with ffmpeg, run this in a fresh working directory.

```sh
ffmpeg -nostdin -v error -f lavfi -i 'color=s=16x16:rate=8:duration=1' \
  -protocol_whitelist file -format_whitelist aac,aiff,flac,mov,mp3,ogg,wav -i file:bolt.wav \
  -map 0:v:0 -map 1:a:0 -map_metadata -1 -ac 2 -b:a 192k -c:a aac \
  -pix_fmt yuv420p -c:v libx264 -t 180 -movflags faststart bolt.sound.mp4
ffprobe -v error -select_streams a:0 -show_entries stream=duration -of csv=p=0 bolt.sound.mp4
```

A file can supply up to 180 seconds. If the recording runs longer, agree on an excerpt first.
Use the audio duration in seconds for `dur`. The video track can end early. Keep the source pitch,
speed and dynamics. Package MP3, M4A and AIFF effects the same way. If conversion is unavailable,
tell the person which cue still needs a file.

Choose a unique stem of at most 30 lowercase ASCII letters, digits and internal hyphens. Follow
[film-api.md](film-api.md) to upload. Save the returned `ref` and `mime` with `dur` in the
asset named `bolt.sound.mp4`. Preserve existing assets and any hand edits.

## Place it

In the `kit.score` callback in `modules/score.js`, place the attack on the action. For a lock
that closes 0.72 seconds into scene `gate`, with 0.04 seconds of air before the click, write

```js
S.fx('@bolt', T.gate + 0.68, { vel: 94 })
```

The second argument uses seconds from the start of the film. Omit options for the full take.
Use `vel` from 0 to 127 to attenuate, or `dur` in seconds to stop early. Keep these calls outside
`S.scene` note tracks and preserve them when rescoring. Audition the join with the voice and music
on. Leave quiet actions quiet. In the handoff, name the sounds used and point to the effects row
for moving, muting or lowering a cue.
