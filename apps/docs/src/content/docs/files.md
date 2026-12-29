---

title: Files and SFTP
description: The file manager, versions, the recycle bin, SFTP and Git.
---

## File manager

Drop files or whole folders into the window to upload them. Big uploads continue after the connection was lost. Folders with 50,000 entries open in about a second.

- In config files, Minecraft colors are shown as in the game: `&c`, `§c`, hex colors and MiniMessage.
- On a computer the editor opens in a window of its own, one for each file. **Show changes** compares with the saved file. If somebody else changed the file in the meantime, Airlink asks instead of overwriting it.
- Every save keeps the **earlier version**, by default the last 20.
- Deleted files go to the **recycle bin** for seven days and count toward your disk space.
- Archives can be created and extracted on the server: `zip`, `tar.gz`, `tar.zst` and others.
- **Upload → Download from an address** lets the server fetch a file itself, so your own connection does not matter.

## SFTP

Click **Connect with SFTP** in the file manager to see the address, port and username. The username is your name, a dot and the short ID of the server, for example `anna.1a2b3c4d`:

```text
sftp -P 2022 anna.1a2b3c4d@node1.example.com
```

Your account password does **not** work there. Create a password for this server in the same window, or add an SSH key to your account. This way a node never sees the password of your account.

Programs such as FileZilla, WinSCP and VS Code work too. Uploads that would exceed the disk space of the server are refused.

## Deploy from Git

Under **Settings → Git** of a server you connect a repository. Airlink copies its files to the server when you press **Deploy**, or after each push with the webhook address shown there.

- Addresses with `https://` and SSH addresses such as `git@github.com:name/project.git` work. For private repositories use a token or deploy key that may only read.
- **Never touch** lists files that a deployment must not change.
- If a file was changed on the server, you choose whether the server or the repository wins.

## Use the editor of your PC

On Windows, files can open in VS Code, Notepad++, Sublime Text or Notepad instead of the browser, and the console in a terminal window.

1. Open **More → Open files in the editor of this PC** in the file manager.
2. Download the setup and open it. It builds a small helper with tools that are part of Windows and needs no administrator rights.
3. Press **Turn on**, and allow the browser to open Airlink.

The helper does not update itself. When there is a newer one it tells you: choose **More → Install the PC program again**, open the file, then close console windows that are still open and open them again.

Every time you save, the file is saved on the server. If somebody else changed it in the meantime, you are asked. A symbol next to the clock shows the file while it is watched. Right-click it and choose **Stop syncing** when you are done.

To use another editor, write its full path into `%LOCALAPPDATA%\Airlink\editor.txt`. The helper gets access for 12 hours, only to files or the console. You can end it earlier under **Account → API keys**. To remove the helper, delete `%LOCALAPPDATA%\Airlink` and the registry key `HKEY_CURRENT_USER\Software\Classes\airlink`.
