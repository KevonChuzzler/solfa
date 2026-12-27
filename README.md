# solfa2xml

Converts Tonic Solfa (typed text, or OCR'd from PDFs/photos) to MusicXML, which MuseScore, Finale, Sibelius, Dorico and Noteflight import. Runs entirely client-side, so it can be hosted free as a static site.

## Use
- **CLI:** `node cli.js examples/sample.txt -o out.musicxml` (Node 18+)
- **Web:** serve the folder statically (`npm run serve`, or push to GitHub Pages / Cloudflare Pages / Netlify) and open `index.html`. The site is a guided flow: welcome page → upload (the file is read automatically; your original, the extracted text and a piano player with seek bar, speed and loop are shown side by side) → Convert → loading screen → download page (MusicXML, audio of all or single voices, preview) → thank-you page → convert another.
- **Tests:** `npm test`

## Staff PDF to solfa

For direct recognition of a printed PDF, install [Audiveris](https://audiveris.github.io/audiveris/) and start the local service with `npm run serve:omr`, then open the displayed address, choose **Staff PDF → solfa**, select a PDF and click **Recognise PDF locally**. If Audiveris is not on your PATH, set the `AUDIVERIS` environment variable to its executable path before starting the service (PowerShell example: `$env:AUDIVERIS = 'C:\Program Files\Audiveris\Audiveris.exe'`). The server listens only on 127.0.0.1, accepts one PDF at a time (up to 20 MiB), and deletes its temporary files after recognition. Audiveris is a separate local application and may maintain its own configuration and logs.

Alternatively, recognise and correct the score in Audiveris and import its MusicXML in the browser. Audiveris usually creates a compressed `.mxl` file: unzip it and select the score's `.xml` file, not `META-INF\container.xml`. The regular static site supports this manual workflow but not direct PDF recognition. Review and correct the resulting solfa before downloading it or sending it to the existing MusicXML converter.

The conversion uses movable doh; minor signatures use their relative major for doh. It supports monophonic parts, a fixed key and meter, and rhythms on quarter-beat subdivisions, including full-beat pickups. It rejects chords, multiple voices on a part, transposing instruments, tuplets that do not fit this grid, key or meter changes, and unrepresentable pitches or incomplete measures. Lyrics, repeats, directions and other notation are omitted with a warning. A missing key signature is assumed to be C major/A minor and flagged. Handwritten and scanned notation recognition has not been verified. Always compare every pitch and rhythm to the original.

## Text format
```
Title: My Hymn
Doh = G                 # or Lah = E, Key: Bb
Time: 4/4               Tempo: 90
S: | d : r . m | s : - |
w: Glo-ry to _ God
A: | ...
```
- `|` bar, `:` beat, `.` half beat, `,` quarter beat (when spaced), `-` hold, empty beat = rest
- `d'` octave up, `d,` octave down (marks attached to the syllable)
- Chromatics: `di ri fi si li` / `de re fe se le` sharps; `ra ma me sa ba ta` flats
- Lines starting with a part name (`S:`, `A:`, `T:`, `B:`, any name) append bars, so multi-page/multi-system pieces just continue. `# comments`, `--- page 2 ---` ignored.
- `w:` lines give lyrics for the preceding part line (several = verses); `-` splits syllables, `_` skips a note.
- `Octave T = -1` shifts a voice (T and B default to -1). Clef is chosen from range.
- Bars whose lengths do not match the time signature produce warnings, which is the main way OCR mistakes are caught.

## Logging and troubleshooting
- **Web:** a Log panel at the bottom of the page records events and audit entries (files selected, extract/convert/download clicks, PDF text-layer size per page, OCR confidence, per-bar warnings, errors, CDN load failures). Tick **Debug detail** to also log the raw extracted text and why every line was accepted or rejected, then **Save log**. The log stays in the browser; with debug on it contains your file's text.
- **CLI:** `node cli.js in.txt -v --log run.log` (`-v` = debug detail).
- If extraction finds nothing, the log shows `visibleChars` per PDF page (0 means a scanned image, so OCR runs) and a "no music lines recognised" warning with per-line reasons.

## Limitations
- OCR of photos/handwriting is imperfect; always review the text. Layout is assumed to be one line per voice per system, in voice order.
- Quarter-beat `,` after a syllable is read as a low-octave mark; put a space before it.
- Repeats, key changes within a bar and multi-voice-per-staff are not supported.

## Newer features
- **PDFs with a text layer** are read by position: voices are aligned by barlines, lyrics sit under their notes, small subscript/superscript digits become low/high octave marks (`d₁`, `d¹`), and `sop tutti`/`alto`/`tenor`/`bass` labels name the parts.
- **Keys written in solfa**: `Doh ke ma`, `Doh is me`, `Doh = mi` (a/e endings = flat, so `Doh ke ma` is E♭; type `Doh = E` to override). **Tempo words** like `moderato` work.
- **Time signature** is inferred from beats per bar when there is no `Time:` line (including 6/8-style compound time).
- Text format additions: `Parts: S A T B`, `0` = whole-bar rest, `||:` / `:||` repeats, `₁ ¹` octave marks. A bar broken across two lines is joined automatically.
- Not yet done: image preprocessing/OCR review for photos (photos still use the plain text OCR path).
## Multi-box PDFs (v3)

The PDF reader now finds the printed bar-number columns over all pages and treats each column as one cell, so parts stay aligned. Parts map to a fixed list (S, S2, A, A2, T, T2, B, B2; solos as TS/BS). Key lines such as `Doh ke ma` and `Doh e ba Soh` (doh moves to the old soh) and tempo words are placed where they appear. Bar-number jumps are reported as warnings. Fermatas, accents, rit./cresc. are not yet converted.


## Performance directions

Type `Direction: Reverently` (or `Direction: rit.`, `Direction: mf`) on its own line before the bar it applies to. It becomes italic text above the first voice, and dynamics such as `mf` become real dynamic marks. PDFs are read automatically: words such as Reverently, cresc., rit., a tempo, "with feeling", dolce and dynamics found outside the music become directions. Tempo words (Moderato, Allegro…) still set the playback speed.

## Playback

After converting, use the Voice picker to play all voices or a single voice on a synthesized piano, download a .wav of the selection, or download every voice as its own file. Repeats are not expanded yet.
