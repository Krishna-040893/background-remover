# RemovePaper

[Signature background remover](https://removepaper.com/) · [Signature resizer](https://removepaper.com/signature-resizer/) · [Stamp background remover](https://removepaper.com/stamp-background-remover/)

A free, private tool that makes the white or light paper behind **signatures, company seals, logos and letterheads** transparent, so you can place them on documents, slides or websites.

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
- The page loads no third-party code. As an extra safeguard, its Content Security Policy blocks scripts from opening network connections (`connect-src 'none'`) and allows resources only from the site itself.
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
| `style.css`, `resize.css`, `stamp.css` | Layout, light and dark themes |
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

MIT. See [LICENSE](LICENSE).
