---

title: Use a server
description: The console, people, settings and your account.
---

## Dashboard

The dashboard shows your servers as cards or as a list. [Websites](../websites/) and [virtual machines](../virtual-machines/) have their own sections there. Sort them by name, by what you opened last, by status or by use, and put them into folders: create one with the folder button, then drag servers onto it. Selected servers move together. On a phone, use the menu of the card. **Tags** in that menu adds your own tags, and you can filter by them. The picture of a Minecraft server is its server icon.

The pages of a server are tabs at the top. What does not fit is under **More**. The server that you opened last stays at the top of the sidebar.

Administrators can switch to **Servers of others**.

## Search

<kbd>Ctrl</kbd>+<kbd>K</kbd> or the search field at the top finds servers, websites, machines, pages and single settings. You do not need the exact name: other words, small typing mistakes, English and German all work. If you open a setting, the page scrolls to it and marks it.

Inside a server, website or machine, its own pages come first, for example its files or backups. You only see what you have access to.

## Console

The first page of a server shows its output, its address and its use of CPU, memory, disk and network. Type a command at the bottom. The arrow up brings back earlier ones, and commands you need often can be saved.

- **Search** the output with Ctrl+F, or show only warnings or errors.
- **History** opens older logs, also from before the last restart.
- **Share log** creates a link that expires. Addresses, emails and passwords are removed from the text. An administrator has to allow this first.

**Start**, **Restart** and **Stop** are at the top. Stop asks the game to save first. If it does not react, **Kill** ends it at once, and what was not saved is lost.

On a computer, the button with the arrow opens the console in a window of its own. **More → Open on this PC** opens it in [the Airlink app](/panel/files/#open-files-on-your-pc).

## Tasks

Backups, installations and downloads run in the background. The button with the list at the top shows them with their progress.

## Notifications

The bell shows the newest messages. **Load more** shows older ones, **Mark all as read** and **Clear** tidy up the list. Under **Account → Notifications** you choose what else reaches you.

A server that you deleted is also in the bell until it is gone for good. You can restore it there.

## People

Under **People** you invite others with their email address. They do not get your password, and you choose what they can do:

| Role      | Can                                                                |
| :-------- | :----------------------------------------------------------------- |
| Viewer    | Read the console, players and activity                             |
| Operator  | Also start and stop, send commands, manage players, create backups |
| Developer | Also change files, startup, plugins and deployments                |
| Manager   | Everything except deleting the server and giving it away           |

You can also choose single rights and a date when the access ends. When you remove somebody, their open windows lose access at once. **Activity** shows who did what.

## Startup and settings

- **Startup**: the command and variables of the egg, and the Docker image. You can change the command only if an administrator allows it for your server. For Minecraft the image decides the Java version, and Airlink chooses it for you.
- **After a crash**: whether the server starts again. After several crashes in a row Airlink stops trying and tells you.
- **Sleep when empty**: the server stops when nobody has played for some minutes, and wakes up when a player joins. The first player has to wait for the start.
- **Reinstall** runs the install script again. **Delete server** can be undone for a day: the bell at the top has a button to restore it.

## Your account

- **Security**: password, passkeys, an authenticator app, recovery codes, and a list of devices that are signed in. Before sensitive actions, such as deleting a server, the panel asks once more that it is you. If you have no password because you sign in with Discord or a similar service, you confirm it there. With an authenticator app, you enter its code instead.
- **SSH keys**: for [SFTP](../files/#sftp) without a password.
- **API keys**: for scripts and [AI clients](../mcp/).
- **Notifications**: what reaches you, and where: in the panel, as a message of the browser, by email, in Discord, or at an address of your own (webhook).
- **Profile**: picture, language, time zone, colors and density. You can download your data or delete your account there.

## Support

Under **Support** you write to the people who run the panel. With **Give access** in a ticket they can open one of your servers. You choose the rights and how long it lasts, and you can end it at any time.

## Keyboard

Press <kbd>?</kbd> to see all shortcuts. <kbd>Ctrl</kbd>+<kbd>K</kbd> opens the [search](#search).
