---

title: Write themes
description: Change colors, the layout, or single parts of the panel.
---

A theme can do as little or as much as you like:

1. **Colors**, corners and the font. No code.
2. **Layout**: navigation at the side or on top, width, density, servers as a list or cards. No code.
3. **Components**: replace parts such as the server card or the whole navigation with React components. This is code that runs in the browser of everyone who uses the panel, so install such themes only from people you trust.

## Start

```bash
node packages/extension-cli/airlink-ext.mjs init theme com.example.sea ../sea
AIRLINK_TOKEN=alk_… node packages/extension-cli/airlink-ext.mjs dev ../sea --panel https://panel.example.com
```

The panel shows changes at once. [Write plugins](../plugins/#start) explains how to get the tool. [`examples/themes/harbor`](https://github.com/airlinklabs/panel/tree/main/examples/themes/harbor) uses all three levels.

```json title="airlink.json"
{
  "schema": 1,
  "kind": "theme",
  "id": "com.example.sea",
  "name": "Sea",
  "version": "1.0.0",
  "airlink": ">=0.1.0",
  "theme": {
    "dark": {
      "bg": "#0f1720",
      "panel": "#16202b",
      "ink": "#eef4fa",
      "brand": "#8fd0ff",
      "brand-ink": "#08131d"
    },
    "light": {
      "bg": "#f4f8fb",
      "panel": "#ffffff",
      "ink": "#12202e",
      "brand": "#0d4f7c",
      "brand-ink": "#ffffff"
    },
    "radius": 12,
    "layout": { "nav": "top", "width": "centered", "dashboard": "grid" }
  }
}
```

| Color                          | For                                    |
| :----------------------------- | :------------------------------------- |
| `bg`, `side`, `panel`, `raise` | Page, navigation, areas, things on top |
| `line`, `ctl`                  | Lines, borders of inputs               |
| `ink`, `dim`                   | Text, less important text              |
| `brand`, `brand-ink`           | Main buttons and their text            |
| `ok`, `warn`, `bad`, `info`    | States                                 |
| `term`                         | Background of the console              |

Text needs a contrast of 4.5:1 to its background, and borders of inputs 3:1.

## Components

```tsx title="src/theme.tsx"
import { defineTheme } from '@airlink/theme-sdk'

export default defineTheme({
  EmptyState: ({ title, hint, action }) => (
    <div style={{ padding: 48, textAlign: 'center' }}>
      <h2>{title}</h2>
      <p style={{ color: 'var(--dim)' }}>{hint}</p>
      {action}
    </div>
  ),
})
```

Add `"components": "ui/theme.js"` and `"replaces": ["EmptyState"]` to `theme`. You can replace `Shell`, `Sidebar`, `Topbar`, `ServerCard`, `StatusBadge`, `EmptyState`, `PageHeader`, `Button`, `DashboardPage` and `ServerOverviewPage`.

If a component fails, the panel shows its own instead. The login page and the page for themes always look like the original, so you can never lock yourself out.
