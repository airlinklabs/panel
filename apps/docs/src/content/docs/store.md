---

title: Run a store
description: Offer plugins, themes and eggs from your own list.
---

The store under **Administration → Extensions** reads lists called registries. The official one comes with Airlink. You can add others, or run your own. It is only a folder with files, so any web server or GitHub Pages is enough.

```bash
node packages/extension-cli/airlink-ext.mjs pack ../hello --out ../registry/com.example.hello-1.0.0.tgz
node packages/extension-cli/airlink-ext.mjs index ../registry --name "My registry"
```

This writes `index.json` with checksums. Put the folder on a web server and add its address under **Sources of the store**.

## Sign it

```bash
node packages/extension-cli/airlink-ext.mjs keygen ../registry.key
node packages/extension-cli/airlink-ext.mjs sign ../registry/index.json --key ../registry.key
```

The first command prints a public key. Whoever adds the registry enters it, and Airlink then refuses a list that somebody else changed. Never publish `registry.key`.

A published version cannot change. If the file for a version is suddenly different, Airlink refuses to install it.

## Without internet

Upload the `.tgz` file under **Administration → Extensions**.
