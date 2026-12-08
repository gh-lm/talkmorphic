# Notice

## Who wrote Talkmorphic

Talkmorphic is written by Lightmorphic Ltd (registered in England and
Wales, company number 17423646). Apart from the files listed below, every
line of the program, its pages, its style sheet and its scripts is
Lightmorphic's own work.

It is released under the GNU Affero General Public License v3
(`LICENSE`). Because Lightmorphic owns the copyright in its own code, it
may also use that code under other terms. That takes nothing away from
the AGPL grant you have here, which is permanent.

## Bundled third-party material

### The noise clean-up (RNNoise)

`studio/web/vendor/noise-worklet.js` is fetched by a browser only when
Clean is turned on for somebody. It holds `@jitsi/rnnoise-wasm` 0.2.1
(8x8 Inc, Apache License 2.0), the RNNoise library it is built from
(Xiph.Org and Mozilla, BSD 3-Clause), and the Emscripten runtime (MIT).
Their license texts are in `studio/web/vendor/LICENSE-noise-worklet.txt`,
which is also served beside it at `/studio/assets/noise-worklet-license.txt`.

### The MP3 encoder (LAME)

`ui/vendor/lame.js` is fetched by a browser only when MP3 is pressed on
Recordings. It is lamejs 1.2.1 (https://github.com/zhuker/lamejs), a
JavaScript port of LAME (https://lame.sourceforge.net), unmodified, under
the GNU Lesser General Public License v3. That license and the GNU
General Public License v3 it builds on are in `ui/vendor/LICENSE-lame.txt`,
which is also served at `/ui/vendor/lame-license.txt`. It stays a separate
file, so it can be swapped for another build of lamejs.

### Manrope

`ui/fonts/Manrope-Variable.woff2` is by the Manrope Project Authors,
under the SIL Open Font License 1.1, in `ui/fonts/OFL-Manrope.txt`.
