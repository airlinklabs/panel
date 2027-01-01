# Design direction

Open [`design/prototype.html`](design/prototype.html) in a browser. It is a clickable sketch with invented data, not production code. It shows login, dashboard, console, files with task tray, admin overview and node connection, in dark and light mode and at phone width.

## Idea: quiet until something matters

V1's recognizable parts stay: neutral near-black surfaces, a fixed left sidebar, a split login with a picture. The interface itself has no accent color. **Color only ever means state**, so a crashed server is the most visible thing on a page of forty.

| Color | Meaning                             |
| :---- | :---------------------------------- |
| Green | Running, healthy, succeeded         |
| Amber | Starting, stopping, needs attention |
| Red   | Crashed, failed, destructive        |
| Blue  | Work in progress, links, focus      |

Status always has a text label or a distinct shape as well. Primary buttons use the ink color: white on dark, black on light. Admins can set a brand color for these.

## Foundations

- **Type:** Geist for interface text and Geist Mono for console, addresses and code. Both use the SIL Open Font License and are self-hosted. V1's General Sans cannot be freely redistributed.
- **Sizes:** 12, 13, 14 (body), 16, 20, 28 px. Numbers are tabular.
- **Spacing:** 4 px grid. Controls are 32 px high, and at least 44 px on touch.
- **Radius:** 6 px controls, 10 px panels. Borders separate surfaces; only floating layers have shadows.
- **Motion:** 120 ms for feedback, 180 ms for layers, ease-out. Nothing waits for an animation. With reduced motion, only opacity changes.
- **Density:** comfortable and compact.

## Structure

- **Sidebar:** a short list for the area you are in. Opening a server adds its pages below. The admin part can be closed.
- **Server header:** name, state, address and power controls stay in place on every server page.
- **Phones:** a bottom bar with Servers, Search, Admin and _More_. The console keeps its input above the keyboard. Tables become lists.
- **Command palette:** `Ctrl/Cmd+K` for servers, pages and actions. `?` lists shortcuts.
- Plans, checklists and addresses in the chat are cards. Everything else the assistant does is one line that opens.
- The assistant opens at the end side and moves the page instead of covering it. Below 1280 px it lies above the page, on a phone it fills the screen.

## Rules

1. One primary action per view.
2. Common settings first; the rest under _Advanced_.
3. Undo beats confirmation. Typed confirmation only for what cannot be undone.
4. Buttons say what happens: "Delete 3 files", not "OK".
5. Errors say what happened and what to do next.
6. Every view defines loading (skeleton after 200 ms), empty, error, offline and no-permission states.
7. Updates never move what the user is about to click.

## Privacy Blur

A `<Sensitive>` component wraps IPs, emails, tokens and keys. When on, the values are **replaced**, not only visually blurred, so they are also absent from the page and from screen readers. Copy buttons still work. Console output is masked by pattern, and the UI says this is best effort.

## Accessibility

WCAG 2.2 AA. Text contrast of at least 4.5:1 and 3:1 for controls in both modes, checked on tokens in CI. Everything works by keyboard. The console offers a screen reader mode, and drag and drop always has a menu alternative.
