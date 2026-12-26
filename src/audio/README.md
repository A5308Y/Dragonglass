# Horizon soundtrack

These original instrumentals and ambience were made with Sound for Dragonglass. The build embeds the MP3s into the plugin, so playback needs no network or separate asset installation.

| File | Length | Playback |
| --- | ---: | --- |
| horizon.mp3 | 92 s | Intro once, then crossfade into the first downbeat |
| under-the-ice.mp3 | 147 s | Projects and reviews |
| pulse.mp3 | 27 s | 60 BPM percussion with three seconds of overlap |
| lake.mp3 | 31 s | Shoreline ambience |
| resolution.mp3 | 6 s | A full phrase and shorter excerpts for transitions |

The MP3s are stereo at 24 kHz. The gain adjustments before encoding were 0, +4, +18, +30 and −2 dB respectively. Keep the 3 s overlap when editing a loop. The music mixer in `src/ui/horizon-music.ts` controls the final blend.

## Shelter

The recordings in `shelter/` were made with Sound and are embedded alongside Horizon. The same 24 kHz stereo player uses a three-second crossfade. The two instrumentals loop over 80 and 64 seconds. The Inbox reuses Horizon’s 60 BPM percussion.

| File | Length | Playback |
| --- | ---: | --- |
| lamplight.mp3 | 83 s | Today and the board, −3 dB before encoding |
| timber.mp3 | 67 s | Projects and reviews, −6 dB |
| rain.mp3 | 31 s | Independent ambience in the mixer’s lake slot, +25 dB |
| hearth.mp3 | 6 s | Project completion and transition cues |
| select.mp3, open.mp3, confirm.mp3 | 0.34 / 0.54 / 1.10 s | Trimmed wooden taps from one recording, −4 dB |
