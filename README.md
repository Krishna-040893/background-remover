# Background Remover

A free, private tool that makes the white or light paper behind **signatures, company seals, logos and letterheads** transparent, so you can place them on documents, slides or websites.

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
| `style.css` | Styles, light and dark themes |
| `app.js` | All processing logic (no dependencies) |
| `favicon.svg` | Site icon |

## Running locally

Serve the folder with any static server, for example `python -m http.server`, then open the address it prints. Opening `index.html` directly from disk also works in most browsers.

## Licence

MIT. See [LICENSE](LICENSE).
