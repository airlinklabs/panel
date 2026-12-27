/**
 * Game cover pictures for images (eggs) in the API.
 *
 * Real game artwork lives in the frontend at `/assets/game-covers/<slug>.jpg`.
 * A custom picture URL can be stored as `icon` inside the image `meta` JSON.
 */

type CoverRule = { slug: string; pattern: RegExp };

// First match wins, so put specific names before short ones.
const COVER_RULES: CoverRule[] = [
  { slug: 'sons-of-the-forest', pattern: /sons of the forest/i },
  { slug: 'the-forest', pattern: /(^|[^a-z])the forest/i },
  { slug: 'counter-strike-2', pattern: /counter[- ]?strike|cs2|cs:?go|cs 1\.6|source engine/i },
  { slug: 'ark-survival-evolved', pattern: /(^|[^a-z])ark([^a-z]|$)|ark survival|ark ascended/i },
  { slug: 'minecraft', pattern: /minecraft|spigot|bukkit|purpur|bungeecord|paper server|paper 1\.|fabric|forge/i },
  { slug: 'grand-theft-auto-v', pattern: /grand theft auto|gta|fivem|five m|ragemp|redm/i },
  { slug: 'euro-truck-simulator-2', pattern: /euro truck|ets2/i },
  { slug: 'american-truck-simulator', pattern: /american truck|(^|[^a-z])ats([^a-z]|$)/i },
  { slug: 'garrys-mod', pattern: /garry'?s mod/i },
  { slug: 'team-fortress-2', pattern: /team fortress|tf2/i },
  { slug: 'left-4-dead-2', pattern: /left 4 dead|left-4-dead|l4d2/i },
  { slug: 'dont-starve-together', pattern: /don'?t starve/i },
  { slug: 'project-zomboid', pattern: /zomboid/i },
  { slug: '7-days-to-die', pattern: /7 days to die|7-days-to-die|7d2d/i },
  { slug: 'space-engineers', pattern: /space engineers/i },
  { slug: 'conan-exiles', pattern: /conan exiles/i },
  { slug: 'v-rising', pattern: /v[ -]rising/i },
  { slug: 'rust', pattern: /(^|[^a-z])rust([^a-z]|$)|rust dedicated/i },
  { slug: 'terraria', pattern: /terraria|tmodloader/i },
  { slug: 'valheim', pattern: /valheim/i },
  { slug: 'palworld', pattern: /palworld/i },
  { slug: 'factorio', pattern: /factorio/i },
  { slug: 'satisfactory', pattern: /satisfactory/i },
  { slug: 'unturned', pattern: /unturned/i },
  { slug: 'dayz', pattern: /dayz/i },
  { slug: 'enshrouded', pattern: /enshrouded/i },
  { slug: 'eco', pattern: /(^|[^a-z])eco([^a-z]|$)|eco global survival/i },
];

export function coverForImageName(name?: string | null): string | null {
  const value = String(name || '').trim();
  if (!value) return null;
  for (const rule of COVER_RULES) {
    if (rule.pattern.test(value)) return `/assets/game-covers/${rule.slug}.jpg`;
  }
  return null;
}

export function iconFromMeta(meta?: string | null): string | null {
  if (!meta) return null;
  try {
    const parsed = JSON.parse(meta) as Record<string, unknown>;
    return typeof parsed.icon === 'string' && parsed.icon.trim() ? parsed.icon.trim() : null;
  } catch {
    return null;
  }
}

/** Custom picture first, then the bundled cover for the game name. */
export function pictureForImage(image: { name?: string | null; meta?: string | null }): string | null {
  return iconFromMeta(image.meta) || coverForImageName(image.name);
}

/** Returns the meta JSON with `icon` set (or removed when empty). */
export function metaWithIcon(meta: string | null | undefined, icon: string | null | undefined): string {
  let parsed: Record<string, unknown> = {};
  if (meta) {
    try {
      const value = JSON.parse(meta);
      if (value && typeof value === 'object' && !Array.isArray(value)) parsed = value as Record<string, unknown>;
    } catch {
      parsed = {};
    }
  }
  const clean = String(icon || '').trim();
  if (clean) parsed.icon = clean;
  else delete parsed.icon;
  return JSON.stringify(parsed);
}
