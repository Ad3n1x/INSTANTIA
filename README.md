# URL2VIDEO

A browser-based URL-to-video studio. Paste a webpage, article, YouTube video, social link, or direct video URL, choose a visual template and aspect ratio, then render and download a real `.webm` video.

## Run locally

```bash
npm install
npm run dev
```

The Vite server listens on `0.0.0.0:5173`.

## Build

```bash
npm run build
npm run preview
```

## How it works

- `src/lib/urlTools.ts` normalizes URLs, detects link types, and fetches metadata through Microlink.
- `src/lib/videoEngine.ts` builds a storyboard and renders it with Canvas + MediaRecorder.
- The frontend stores recent conversion settings in `localStorage`; links and generated files are not uploaded to a project backend.

Video rendering requires a browser with Canvas `captureStream()` and MediaRecorder support. Metadata and image availability depend on the external sites and Microlink being reachable; the renderer falls back to styled title cards when images cannot be loaded.
