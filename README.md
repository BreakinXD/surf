# SURF

A DJ workspace that runs in your browser. Drop in MP3 or WAV files and it finds BPM, key and Camelot code, suggests transitions and mashups, splits vocals from the beat, and orders your sets. Your audio stays on your computer.

## Run it on your computer

You need [Python 3](https://www.python.org/downloads/).

1. On the GitHub page, press **Code**, then **Download ZIP**, and unzip it.
2. Start it:
   - **Windows:** double-click `start-windows.bat`.
   - **Mac:** open Terminal in the folder and run `python3 serve.py`. Double-clicking `start-mac.command` does the same, but macOS may ask you to allow it first.
3. SURF opens at http://localhost:8420. Keep the window open while you use it.

Opening `index.html` directly does not work fully, because browsers block vocal splitting and MP3 export for pages opened as files.

## Good to know

- Your library is saved in the browser you use, for that address. Use **Save a backup** to move the list and sets to another browser. Backups don't contain audio.
- Two features only work in the version inside Claude: the online BPM, key and genre lookup, and the cloud copy.
- Fonts load from Google Fonts. Without internet, SURF uses a standard font.
- BPM and key are estimates. On 199 Beatport previews with a known BPM, 89% were within 4%. On 200 with a known key, 64% were exact. Check by ear.

## Parts made by others

Vocal, drum and bass splitting uses [Spleeter](https://github.com/deezer/spleeter) models (MIT) and [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) (MIT). MP3 export uses [lamejs](https://github.com/zhuker/lamejs) (LGPL).
