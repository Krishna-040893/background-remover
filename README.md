# RemovePaper

[Signature background remover](https://removepaper.com/) · [Signature resizer](https://removepaper.com/signature-resizer/)

A free, private tool that makes the white or light paper behind **signatures, company seals, logos and letterheads** transparent, so you can place them on documents, slides or websites.

## Signature resizer

Open [Signature resizer](signature-resizer/index.html) or choose **Resize** on a background removal result. The second option uses the original image and your current cleanup and background settings. No intermediate download is needed.

- Choose the width and height in pixels. The signature is centred without stretching. Auto-crop uses the visible ink on a reduced preview, so check for faint strokes and stray marks. Switch it off to keep the original framing.
- Choose JPG for a white background or PNG for transparency. A solid colour selected in the background remover takes precedence. Turn off paper removal to keep the original paper.
- Enter the maximum size in decimal KB (1 KB = 1,000 bytes), or leave it blank. JPG quality adjusts to fit. PNG is lossless. When the limit cannot be met, the download stays disabled and the dimensions stay fixed.
- Check the preview and actual file size against your form. The presets are examples. The tool does not pad files to meet a minimum size. Output is limited to 4,096 pixels per side and 4,194,304 pixels in total.

## Privacy

- Images are processed locally in your browser. The tool does not upload them and contains no upload code.
- The page loads no third-party code. As an extra safeguard, its Content Security Policy blocks scripts from opening network connections (`connect-src 'none'`) and allows resources only from the site itself.
- The site host may collect standard visit logs, such as IP addresses.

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
| `style.css`, `resize.css` | Layout, light and dark themes |
| `image.js` | Local decoding and paper removal shared by both tools |
| `app.js` | Background remover, batch previews and exports |
| `resizer.js` | Cropping, resizing, compression and resizer controls |
| `favicon.svg` | Site icon |
| `robots.txt`, `sitemap.xml` | Search crawler instructions and the two public URLs |
| `vercel.json` | Permanent redirects to the preferred domain and paths |
| `signature-background-remover.png`, `signature-resizer.png` | Link previews made with the fictional sample |

## Running locally

Serve the folder with any static server, for example `python -m http.server`, then open the address it prints. Opening `index.html` directly from disk also works in most browsers.

## Licence

MIT. See [LICENSE](LICENSE).
