# SURF

Hear how two songs mix before you play them. Drop in your songs, press play, and SURF plays the transition or the mashup, lined up on the beat, in several versions you can flip between while it runs.

Live: https://breakinxd.github.io/surf/

## What it does

- **Transition:** bass swap, drop swap, echo out, slam cut and more, each with a verdict on what works or clashes in that mix, and the moves to make on real decks.
- **Mashup:** vocals, drums, bass and music of both songs on pads you can switch while it plays. The first one downloads about 64 to 90 MB of splitting models.
- **What to play after A:** all your songs ranked against the one that's playing. One click plays the transition.
- **Keep** the mixes you like, put them in order, copy them as a cue sheet, or save a mix as MP3.

Keys: space plays, 1 to 7 change the version, up and down plus Enter try another song.

Your audio stays in your browser. Nothing is uploaded.

## Run it on your computer

Install [Python 3](https://www.python.org/downloads/), then double-click `start-windows.bat`, or run `python3 serve.py` on a Mac. SURF opens at http://localhost:8420.

## Good to know

Beat, key and vocals are estimates. If a mix sounds off, use **Fix the beat** or drag a wave. Trust your ears over the verdict.

## Parts made by others

- Song splitting: [Spleeter](https://github.com/deezer/spleeter) (MIT) on [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) (MIT)
- Tempo and pitch: [Signalsmith Stretch](https://github.com/Signalsmith-Audio/signalsmith-stretch) (MIT)
- MP3 export: [lamejs](https://github.com/zhuker/lamejs) (LGPL)
- Demo songs: Software-Entwicklungskit, [Everything is Free](https://github.com/ichbinsoftware/everythingisfree) (CC0)
