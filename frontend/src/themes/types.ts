/** Shared theme shapes. A theme is a directory under public/themes with theme.json. */
export type ThemeMode = 'light' | 'dark' | 'both';

export type ThemeManifest = {
  id: string;
  name: string;
  author?: string;
  version?: string;
  description?: string;
  mode: ThemeMode;
  /** File name inside the theme directory. Omitted by the default theme. */
  css?: string;
  source?: string;
};

/** `info.json` supplies the store text and preview gallery for a package. */
export type ThemeInfo = {
  name: string;
  version?: string;
  author?: string;
  description?: string;
  longDescription?: string;
  /** Paths relative to the package root, e.g. `images/cover.png`. */
  images: string[];
  updatedAt?: string;
};

/** Media/metadata shared by installed and community themes. */
export type ThemeMedia = {
  info?: ThemeInfo;
  /** First image from info.json, ready for an `<img src>`. */
  coverUrl: string | null;
  /** Every preview image from info.json, in display order. */
  imageUrls: string[];
};

/** An entry in the community index, i.e. a package that can be installed. */
export type CommunityTheme = ThemeManifest &
  ThemeMedia & {
    sourceUrl?: string;
    /** Path (local `/themes/...`) or https URL for each file in the package. */
    files?: Record<string, string>;
  };

export type CommunityIndex = {
  updatedAt?: string;
  source?: string;
  note?: string;
  themes: CommunityTheme[];
};

export type ThemeListItem = ThemeManifest &
  ThemeMedia & {
    origin: 'builtin' | 'installed';
    /** Relative URL of theme.css for this package, or null for the base theme. */
    cssUrl: string | null;
  };

export type CommunityResult = {
  source: string;
  themes: CommunityTheme[];
  updatedAt?: string;
  error?: string;
};

export type AppearanceSelection = {
  theme: string;
  lightTheme: string;
  darkTheme: string;
};
