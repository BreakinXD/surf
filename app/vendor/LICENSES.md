# Third-party code and models used by the mixer

**Signalsmith Stretch** 1.3.2 (`vendor/signalsmith-stretch-wasm.mjs`), https://signalsmith-audio.co.uk/code/stretch/
Taken from the npm package `signalsmith-stretch` (declared licence: MIT). Only the generated WebAssembly module is used; the AudioWorklet
wrapper around it was removed, and the module is exported under the name `SignalsmithWasm`.
Copyright (c) Geraint Luff / Signalsmith Audio Ltd.

> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the
> "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish,
> distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to
> the following conditions: The above copyright notice and this permission notice shall be included in all copies or substantial portions of
> the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
> WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS
> BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
> CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

**Spleeter** models (`../ml/vocals.json`, `accompaniment.json`, `drums.json`, `bass.json`), Deezer, MIT licence.
Vocals and accompaniment are ONNX files from the sherpa-onnx project; drums and bass were converted for SURF.

**ONNX Runtime Web** (`../ml/ort*`), Microsoft, MIT licence.

**lamejs** (`../ml/lame.min.js`), a JavaScript port of LAME, LGPL. Loaded as a separate, replaceable file.
