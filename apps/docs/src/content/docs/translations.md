---

title: Translate
description: Add a language or improve a text.
---

Texts are in `apps/web/locales`, one JSON file per language. The English text is the key:

```json
{
  "Create backup": "Backup erstellen",
  "{n, plural, one {# file} other {# files}}": "{n, plural, one {# Datei} other {# Dateien}}"
}
```

Keep names in braces as they are. Your language can have more plural forms than English, such as `few` and `many`. Text after `##` in a key is a hint for you and is not shown.

## Add a language

1. Copy `en.json` to the code of your language, for example `fr.json`.
2. Translate the values. An empty value shows the English text.
3. `pnpm --filter @airlink/web i18n --check` finds missing texts and broken placeholders.

Languages that are written from right to left work too. The whole interface is mirrored then.
