# RemovePaper

[Signature background remover](https://removepaper.com/) · [Signature resizer](https://removepaper.com/signature-resizer/) · [Stamp background remover](https://removepaper.com/stamp-background-remover/)

A free, private tool that makes the white or light paper behind **signatures, company seals, logos and letterheads** transparent, so you can place them on documents, slides or websites.

## Design system

Open the [live reference](https://removepaper.com/design-system/) or [local reference](design-system/index.html) to inspect the palette, type, button hierarchy and form controls in both themes. It uses the same CSS as the tools. The reference is excluded from indexing.

- Start with the semantic variables in `foundation.css`. Use `--bg` for the page, `--panel` for working surfaces, `--ink` for text and `--muted` for instructions. Pair `--accent` with `--accent-ink`. Keep the preview checkerboard independent of the page theme.
- Use Geist for headings, instructions and controls. Reserve Caveat for handwritten hints. Keep tool titles to two or three lines and show one primary file action. Pair it with a working sample and a visible permission notice.
- Keep the initial, settings and editing states separate. The `configured` class opens controls before selection. The `editing` class brings the active file and controls together. Removing the last file restores the demonstration. Put real user images only in the editor.
- Test keyboard controls, 320px through desktop widths, both themes and reduced motion. The comparison responds to the arrow keys. The guide uses optional motion and the editor remains usable without GSAP.

## Stamp background remover

Open the [stamp remover](stamp-background-remover/index.html) and choose **Try a sample** to separate a blue seal from printed lines. Auto checks each image for coloured ink and keeps all ink when it finds no clear colour. Select an individual ink colour to isolate it, or choose **All ink** for a design containing colour and black. Existing transparent cutouts bypass the ink filters.

Lower **Paper cleanup** to reveal faint details and increase **Ink boost** to darken them. The filters cannot reconstruct hidden strokes or distinguish two marks of the same colour. **Trim blank edges** crops the PNG after filtering. **Resize** has its own crop control and defaults to a 400 × 400 transparent PNG with no file size limit.

## Signature resizer

Open [Signature resizer](signature-resizer/index.html) or choose **Resize** on a background removal result. The second option uses the original image and your current cleanup and background settings. No intermediate download is needed.

- Choose the width and height in pixels. The signature is centred without stretching. Auto-crop uses the visible ink on a reduced preview, so check for faint strokes and stray marks. Switch it off to keep the original framing.
- Choose JPG for a white background or PNG for transparency. A solid colour selected in the background remover takes precedence. Turn off paper removal to keep the original paper.
- Set either or both file size limits. Choose a 10–20 KB or 20–50 KB range, a maximum of 10, 20 or 50 KB, or enter custom whole KB values. Clear both for unrestricted size. The default is a 20 KB maximum. A download stays disabled if the output cannot fit.
- Sizes use decimal KB (1 KB = 1,000 bytes). When possible, the minimum also covers forms using 1,024 bytes per KB. With a minimum set, the encoder tries full JPG quality first. If needed, the tool adds JPEG comment segments or private PNG ancillary chunks before the end marker and reports the padding. This leaves the encoded pixels unchanged. Re-encoding the file can remove the padding.
- Check the preview and actual file size against your form. The presets are examples. Output is limited to 4,096 pixels per side and 4,194,304 pixels in total.

## Privacy and permitted use

See the [privacy policy](https://removepaper.com/privacy/) and [terms of use](https://removepaper.com/terms/). Only edit and reproduce images with the necessary permission. These tools do not verify identity, certify seals or sign documents.

- Images are processed locally in your browser. The tool does not upload them and contains no upload code.
- All scripts and fonts are served locally. The tools use `connect-src 'none'` to block outgoing script connections. The only preference saved in session storage is a manual colour theme choice.
- The site host may collect standard visit logs, such as IP addresses.
- Review the notices before changing hosting, adding tracking, accepting uploads or introducing accounts or payments. Anyone deploying a separate copy should replace the operator details and describe their own data handling.

## How it works

1. The tool measures the paper colour from the image border (or, if the border is dark, from the lightest part of the image), so cream or slightly grey paper also works. Set **Paper colour** to *Pure white* to skip detection.
   Images that already have a transparent background are kept as they are.
2. Each pixel's opacity comes from how far it is from that paper colour. The ink colour is separated from the paper, so blue ink stays blue and edges stay smooth.
3. **Cleanup strength** treats slightly darker shades as paper too, which removes shadows and scan texture. Lower it if faint ink starts to disappear.

It is designed for documents on light paper. It is not a general photo background remover: very pale colours in a design can be mistaken for paper.

## Files

| File | Purpose |
|---|---|
| `index.html` | Page markup and security policy |
| `signature-resizer/index.html` | Standalone signature resizer |
| `stamp-background-remover/index.html`, `stamp.js` | Stamp editor, ink filters, sample seal and trimming |
| `privacy/index.html`, `terms/index.html` | Privacy policy, permitted uses, limitations and contact details |
| `foundation.css`, `studio.css` | Theme tokens, type, shared navigation, tool layouts and guides |
| `style.css`, `resize.css`, `stamp.css` | Controls, previews, editor and dialog styles |
| `studio.js`, `motion.js` | Theme switch, sample artwork, before/after controls and optional guide animation |
| `design-system/` | Interactive component reference |
| `image.js` | Local decoding and paper removal shared by all tools |
| `links.js` | Resolve folder links when opening files directly from disk |
| `app.js` | Background remover, batch previews and exports |
| `resizer.js` | Cropping, resizing, compression and resizer controls |
| `favicon.svg` | Site icon |
| `robots.txt`, `sitemap.xml` | Search crawler instructions and public URLs |
| `vercel.json` | Permanent redirects to the preferred domain and paths |
| `signature-background-remover.png`, `signature-resizer.png`, `stamp-background-remover.png` | Link previews made with fictional samples |

## Running locally

Serve the folder with any static server, for example `python -m http.server`, then open the address it prints. Opening `index.html` directly from disk also works in most browsers.

## Licence

RemovePaper source code is available under the [MIT licence](LICENSE). Bundled third-party assets retain their own terms. Geist and Caveat are supplied through Fontsource under the [Geist](assets/geist-LICENSE.txt) and [Caveat](assets/caveat-LICENSE.txt) SIL Open Font Licences. GSAP and ScrollTrigger 3.15.1 are distributed with this site under the [GSAP standard licence](https://gsap.com/standard-license/). Keep the notices in the distributed files.
