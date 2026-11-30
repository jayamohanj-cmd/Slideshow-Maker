# Slideshow Maker

Drop in a folder of photos and a few songs, and get a slideshow that **cuts on the beat**. Play it full screen on a loop for a campus screen, or export an MP4 for an end-of-year event.

**Open it:** https://jayamohanj-cmd.github.io/Slideshow-Maker/ (Chrome or Edge on a laptop works best).

## How to use it

1. **Photos:** drop a folder of photos onto the page (JPG, PNG or iPhone HEIC).
2. **Music:** drop one or more songs (MP3, M4A or WAV), or press **Try a free song**. The tool finds the beat. If the cuts sound off, press **Check the beat** and tap along.
3. **Look:** choose a style (Clean & Calm or Bold Pop), how often the photo changes (Auto, every beat, every bar…), how quick the transitions are, and add a title card and an end card.
4. **Play or export:** press Play to preview, **Play full screen** for a looping screen, or **Export video** to save a 1080p MP4.

## Privacy and safety

This tool was made so teachers can use student photos safely.

- **Nothing is uploaded.** Photos and songs are opened by your own browser and stay on your computer. There's no server behind this page. GitHub Pages only hands your browser the page's files.
- **The video is made on your computer** and saved where you choose.
- **No account, no cookies, no analytics.**
- **It's locked so it can't send data anywhere.** `index.html` sets a Content-Security-Policy (`connect-src 'self'`, `default-src 'self'`), so the browser blocks the page from contacting any other website.
- **You can check it yourself:**
  - open your browser's DevTools → Network, use the tool, and see that nothing is sent;
  - or load the page, turn off Wi-Fi, and keep working;
  - the full source code is in this repository.

Please only share videos of students who have photo permission.

## Free music

*Wanderlust Groove* (`music/wanderlust-groove.mp3`, 2:29) is included so anyone can try the tool. It is dedicated to the public domain under **CC0 1.0**: use it in anything, change it, share it; no credit needed. See `music/LICENSE.txt`.

## Built with

- [Mediabunny](https://mediabunny.dev/) for making MP4 files in the browser (MPL-2.0; `vendor/MEDIABUNNY-LICENSE.txt`)
- [libheif-js](https://github.com/catdad-experiments/libheif-js) for opening iPhone HEIC photos (LGPL-3.0; unmodified, in `vendor/libheif/`)
- [Bricolage Grotesque](https://fonts.google.com/specimen/Bricolage+Grotesque) and [Work Sans](https://fonts.google.com/specimen/Work+Sans) fonts (SIL Open Font License; `fonts/`)

The tool's own code is under the MIT License (see `LICENSE`). It was written with help from Claude Code.
