# v86 Windows Launcher

v86 compiled from https://github.com/copy/v86 (libv86.js + v86.wasm + SeaBIOS) in `v86/`.
Styled with Pico CSS v2.1.1 (MIT), stored locally in `css/pico.min.css`; small extras are in `style.css`.

## Disk images
Images are loaded only from https://dl.bobpony.com/.86imgs/ (set as `IMAGE_BASE` in `emulator.js`).
Each page's `window.OS_CONFIG.image` is a plain file name inside that folder:

| Button        | URL                                              | RAM     | ACPI |
|---------------|--------------------------------------------------|---------|------|
| Windows XP    | https://dl.bobpony.com/.86imgs/winxp.img         | 512 MB  | off  |
| Windows Vista | https://dl.bobpony.com/.86imgs/winvista.img      | 1024 MB | on   |
| Windows 7     | https://dl.bobpony.com/.86imgs/win7.img          | 1024 MB | on   |
| Windows 8     | https://dl.bobpony.com/.86imgs/win8.img          | 1536 MB | on   |
| Windows 8.1   | https://dl.bobpony.com/.86imgs/win81.img         | 1536 MB | on   |
| Windows 10    | https://dl.bobpony.com/.86imgs/win10.img         | 2048 MB | on   |

Two locks keep it to that path:
- `emulator.js` only accepts plain file names and builds the URL under `IMAGE_BASE`.
- Each OS page has a Content-Security-Policy (`connect-src 'self' https://dl.bobpony.com/.86imgs/`),
  so the browser blocks requests to any other host or path.

### What dl.bobpony.com must send
The site runs on a different origin, so the image server needs CORS, including for OPTIONS preflights:

    Access-Control-Allow-Origin: <your site's origin, or *>
    Access-Control-Allow-Methods: GET, OPTIONS
    Access-Control-Allow-Headers: Range, X-Accept-Encoding
    Access-Control-Expose-Headers: Content-Range, Content-Length

It must also answer `Range: bytes=...` requests with `206 Partial Content` (Cloudflare and most hosts do),
and serve the files uncompressed.

## Run
    python3 serve.py
Then open http://localhost:8000. Any static web server works for the site itself.
