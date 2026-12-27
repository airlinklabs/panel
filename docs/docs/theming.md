# Classic theme system (v2)

The v2 UI deliberately renders the **same classic design as panel v1**: the
compiled Tailwind stylesheet, General Sans, the fixed left sidebar, the
top-right light/dark toggle, and the `--theme-*` CSS variable contract. Themes
only restyle that markup; no component changes are needed to install one.

## Layout contract

`frontend/src/components/Layout.tsx` reproduces the v1 document shell:

- `<html class="h-full js-loading" lang="...">`
- `body.bg-neutral-50.dark:bg-[#141414].h-full.text-neutral-800.dark:text-white`
- `#pc-sidebar` / `#pc-sidebar2`, `nav-link` items, `#colcont`, `#page-content`
- theme toggle `#theme-toggle` (fixed top-right), persisted in `localStorage.theme`
- theme `<link>` ids `light-theme-css` / `dark-theme-css`; the toggle disables the
  inactive sheet, exactly like v1
- small composed classes live in `public/v2.css`; utility classes come from the
  copied `public/styles.css`

Guests (login, register, setup, error pages) get v1's split-screen auth panel
with the wallpaper on the right; authenticated pages get the sidebar/topbar.

## Theme package format

Each package is a directory under `frontend/public/themes/` with `theme.json`,
`info.json`, and an `images/` directory:

```text
solarized-light/
├── theme.json     # id, name, mode, css filename
├── theme.css      # --theme-* variables + classic Tailwind overrides
├── info.json      # store copy + preview image paths
└── images/
    ├── cover.svg  # first image is the tile cover
    ├── servers.svg
    └── settings.svg
```

```json
{
  "id": "solarized-light",
  "name": "Solarized Light",
  "author": "Ethan Schoonover (palette), Airlink",
  "version": "1.0.0",
  "description": "Use as the light theme.",
  "mode": "light",
  "css": "theme.css",
  "source": "builtin"
}
```

`info.json` supplies the gallery and the longer store description:

```json
{
  "name": "Solarized Light",
  "version": "1.0.0",
  "author": "Ethan Schoonover (palette), Airlink",
  "description": "The classic Solarized light palette, ported from panel v1.",
  "longDescription": "Longer copy shown in the detail popup.",
  "images": ["images/cover.svg", "images/servers.svg", "images/settings.svg"],
  "updatedAt": "2026-11-22"
}
```

`id` must be filename-safe (`[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}`). `mode` is
`light`, `dark` or `both`. `css` is a CSS file in the same directory; the
default theme omits it. CSS files use the v1 variables (`--theme-bg`,
`--theme-text`, `--theme-accent`, `--theme-border`, …) and may override Tailwind
classes with `!important` as the solarized themes do. Image paths in `info.json`
are relative to the package root and may use `png`, `jpg`, `jpeg`, `webp`, `gif`
or `svg`; the first entry is the cover shown on the tile.

Built-ins currently shipped: `default`, `solarized-light`, `solarized-dark`.
All three include `info.json` and preview images.

## Admin flow

`GET /admin/settings?tab=appearance` (admin only; the old `/admin/settings/themes` URL redirects here) shows two compact card grids:

1. **Installed themes** - full-bleed cover cards built from `info.json`, with
   the name and mode at the bottom and a check mark over the image when active.
   Open a card to see a centered popup with a hero preview, arrow/dot/thumbnail
   controls and the description at the bottom, then choose **Use for light** /
   **Use for dark** (only the modes the theme supports). Uninstall is available
   for community packages. **View more** jumps to the community grid.
2. **Community themes** - entries from the configured index, shown the same
   way. Each popup has **Install** (or an installed badge) and a **GitHub**
   link when the entry supplies one.

The old base/light/dark selector form, **Store source** field and **Install from
a URL** field are no longer shown. Their POST actions remain in
`frontend/src/app.tsx` for API/tooling compatibility; selection still calls
`PUT /api/settings/appearance`, which writes `settings.lightTheme` and
`settings.darkTheme` (`settings.theme` remains the base default). The index
source can still be set with `COMMUNITY_THEMES_INDEX` or
`frontend/data/theme-sources.json`.

Installed packages are written to
`frontend/public/themes/installed/<id>/` with every file in the index `files`
map: `theme.json`, CSS, `info.json`, and all preview images. They are served
statically by the frontend. Uninstalling resets any appearance slot that used
that id back to `default`. Built-in packages cannot be uninstalled.

## Community index format

`frontend/public/themes/community-index.json` (or a remote `themes.json`)
looks like:

```json
{
  "updatedAt": "2026-11-22",
  "themes": [
    {
      "id": "midnight",
      "name": "Midnight",
      "mode": "dark",
      "files": {
        "theme.json": "/themes/community-packages/midnight/theme.json",
        "theme.css": "/themes/community-packages/midnight/theme.css",
        "info.json": "/themes/community-packages/midnight/info.json",
        "images/cover.svg": "/themes/community-packages/midnight/images/cover.svg",
        "images/servers.svg": "/themes/community-packages/midnight/images/servers.svg"
      },
      "sourceUrl": "https://github.com/AirlinkLabs/community-themes"
    }
  ]
}
```

Paths beginning with `/` are read from `frontend/public/` on the frontend
server. `http(s)://` values are downloaded on install (10s timeout, 1MB for
text files, 5MB for images/binaries). The store also fetches `info.json` when
loading the index so gallery images and descriptions can be shown before the
theme is installed. This means a GitHub theme repo only needs to publish a
`themes.json` index of file URLs; admins point the store at it and install
without a frontend rebuild.

The `airlinklabs/themes` repository has a `panel-v2` branch with two ready
packages (`pterolink-light`, `midnight`). Use this index URL in the admin theme
store:

```
https://cdn.jsdelivr.net/gh/airlinklabs/themes@c2a922c/themes.json
```

The URL is pinned to a commit so the index cannot drift or be served from a
stale branch cache. When the community repo publishes a new index, update the
SHA in this URL and in `COMMUNITY_THEMES_INDEX` (or
`frontend/data/theme-sources.json`) if you are not using the local seed index.

Validation on install: safe ids, CSS filenames and relative file paths,
`theme.json` and `info.json` must parse, index id must match the manifest id,
CSS must be non-empty, and image paths must use a supported extension. Only
theme files are written, only into `themes/installed/<id>/`, and path traversal
is rejected.

## API endpoints

| Route | Access | Purpose |
| --- | --- | --- |
| `GET /api/settings/public` | public | Includes the three active theme ids for SSR. |
| `GET /api/settings/appearance` | public | `{ theme, lightTheme, darkTheme }` only. |
| `PUT /api/settings/appearance` | admin | Validates ids and upserts the settings row. |
