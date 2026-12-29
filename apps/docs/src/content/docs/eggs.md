---

title: Eggs
description: Import, update and write descriptions of games.
---

An egg says how a game is installed, how it starts, and which settings it has. Airlink reads the formats of Pterodactyl (`PTDL_v1`, `PTDL_v2`) and Pelican (`PLCN_v1` to `PLCN_v3`), as JSON or YAML.

## From the store

**Administration → Extensions → Eggs** has ready eggs: Paper, Purpur, Fabric, Vanilla Minecraft, Velocity, Minecraft Bedrock, Node.js and Python. One click adds them.

## Import

**Administration → Servers → Eggs → Import** takes a file or an address. Airlink shows the install script and everything it cannot translate exactly before you confirm. The script runs in a container of its own that sees only the folder of the server. Import eggs only from sources you trust anyway.

## Update

If the egg came from an address, Airlink looks for new versions. An update shows what changes. If the install script changed, you have to read and accept it. Existing servers keep the old version until you update them, one by one or all together. Values that people set stay.

## Editor

You can write eggs in the panel. The parts are:

| Part           | Meaning                                                               |
| :------------- | :-------------------------------------------------------------------- |
| Images         | Docker images people can choose                                       |
| Startup        | The command. `{{NAME}}` is replaced with a variable                   |
| Ready          | Text or regular expression in the output that means the game is ready |
| Stop           | A command, or a signal such as `^C`                                   |
| Variables      | Settings with rules, and whether people can see or change them        |
| Config files   | Values that Airlink writes into files before every start              |
| Install script | Runs once, in a separate container                                    |

These names work everywhere: `{{SERVER_MEMORY}}`, `{{SERVER_IP}}`, `{{SERVER_PORT}}`, and `{{server.build.default.port}}` in config files.

**Export** writes the egg in Airlink's own format, so you can use it in another Airlink panel.

## Which eggs work

Airlink was checked with 766 public eggs. All can be read except two whose files are damaged. Eggs that need a privileged container do not work, because Airlink never gives a server those rights.
