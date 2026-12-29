---

title: Websites
description: Host static pages, React apps, PHP, WordPress, Node.js and Python sites under own domains with HTTPS.
---

Websites are separate from servers and virtual machines. They have their own place on the dashboard and in the administration. Each one runs in its own container on a node, with its own limits.

## Create a website

Only administrators create websites. The owner then manages files, domains and settings. With the plugin [Free hosting](../free-hosting/#free-websites), people can also create their own with a fixed size.

1. Open **Administration → Websites** and click **New website**.
2. Choose what kind it is, or leave **Automatic**.
3. Enter a name and an address.
4. Choose where the files come from: you upload them, or they come from a Git repository.
5. Choose the owner and the limits, and click **Create website**.

## What can run

| Kind                  | Airlink picks it when it finds                      | What happens                                                                    |
| :-------------------- | :-------------------------------------------------- | :------------------------------------------------------------------------------ |
| Static pages          | nothing of the below                                | The files are served by nginx                                                   |
| React, Vue and others | a `package.json` with Vite, Astro, Svelte, Angular… | Packages are installed, `npm run build` runs, and the finished pages are served |
| PHP                   | `index.php`, `composer.json` or `artisan`           | Runs with Apache. Composer packages are installed.                              |
| WordPress             | the files of WordPress                              | Downloaded and set up with the login that you chose                             |
| Node.js               | a `package.json` with Next.js, Express and similar  | Packages are installed, built if there is a build, and started                  |
| Python                | `requirements.txt`, `manage.py`, `app.py`…          | Packages are installed. Django, Flask and FastAPI are started by themselves.    |

Use **Servers** for bots and other programs without a website.

A website with an own program has to listen on the port in the variable `PORT`, which is 8080. Version, folder, build command, start command and environment variables are in the **Settings** of the website.

## Publish

Upload the files under **Files** or with SFTP. Static pages and PHP are online at once. After a change to anything that is built or has packages, click **Publish now** on the overview. If it fails, the overview shows the log.

With Git, connect the repository in the settings. Every push can publish the website: enter the address for push events at GitHub, GitLab or wherever the repository is.

The overview also shows a small preview of the page. It needs a domain, because your browser opens the website itself for it.

## Domains

Open **Domains** in the website and click **Add domain**. Every domain gets HTTPS by itself, and the certificate renews by itself.

- **Subdomain:** a name below a domain that an administrator connected under **Administration → Nodes → Domains**. It works at once.
- **Own domain:** the panel shows the DNS records to create. An `A` or `AAAA` record leads to the panel. Everybody but administrators also needs a `TXT` record as proof that the domain is theirs.

The panel can connect domains in two ways:

- **Cloudflare:** Airlink creates each record.
- **Wildcard record:** for any other provider. Create one record `*.example.com` that points to the panel. This works only for websites, not for servers.

With several domains, **Send visitors to the main domain** makes the others lead there.

## WordPress and databases

If a MySQL host is connected under **Administration → Nodes → Database hosts**, WordPress uses it. Otherwise it keeps its data in a file. That is fine for most small sites. Open the administration of WordPress at `/wp-admin`.

Backups contain the files. A MySQL database is not part of them, so export it under **Databases**.

## Manage websites

Under **Administration → Websites** you change the owner and limits, suspend, move and delete websites, the same way as servers. Radar scans them for malware together with the servers.

## Good to know

- Visitors reach a website through the panel. While the panel restarts, its websites cannot be reached for a moment.
- Ports 80 and 443 of the panel must be reachable from the internet. The panel itself needs no domain for that. Only with `--self-signed`, which never asks a certificate authority, domains for websites do not work.
- Let's Encrypt gives out a limited number of certificates for each domain and week.
- Websites cannot receive mail, and sending it needs an outside mail service.
- The images for Node.js and Python are small. Packages that have to be compiled can fail.
- Update the daemon of a node before you put websites on it: `airlink update`.
