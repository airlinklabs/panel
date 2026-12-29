import { msg } from './i18n.ts'

export interface Cause {
  title: string
  help: string
  params: Record<string, string>
  page?: 'startup' | 'files' | 'content' | 'network' | 'worlds'
}
/** Well-known reasons for crashes, most specific first. `$1` of the pattern fills {name}. */
const known: [RegExp, string, string, Cause['page']?][] = [
  [
    /UnsupportedClassVersionError.*?class file version (\d+)|has been compiled by a more recent version of the Java Runtime.*?class file version (\d+)/i,
    msg('Java is too old'),
    msg('The server or a plugin needs Java {java} or newer. Choose a newer runtime.'),
    'startup',
  ],
  [
    /OutOfMemoryError|Exit code 137|because it ran out of memory|insufficient memory for the Java Runtime/i,
    msg('Not enough memory'),
    msg(
      'The server used all its memory. Remove heavy plugins or mods, lower the view distance, or raise the memory limit.',
    ),
    'startup',
  ],
  [
    /You need to agree to the EULA/i,
    msg('The EULA is not accepted'),
    msg('Minecraft servers only start after you accept the EULA.'),
  ],
  [
    /FAILED TO BIND TO PORT|Address already in use|EADDRINUSE|bind: address already/i,
    msg('The port is already in use'),
    msg('Another program uses this port, or the port in the config differs from the one of this server.'),
    'network',
  ],
  [
    /Could not load ['"]?([^'"\s]+\.jar)['"]? in folder|Error occurred while enabling ([^\s(]+)/i,
    msg('The plugin {name} failed'),
    msg(
      'It may not fit this version of the server or another plugin is missing. Update, disable or remove it.',
    ),
    'content',
  ],
  [
    /UnknownDependencyException: (?:Unknown\/missing dependency plugins: \[)?([\w, -]+)|Unknown dependency ([\w-]+)/i,
    msg('The plugin {name} is missing'),
    msg('Another plugin needs it. Install it or remove the plugin that needs it.'),
    'content',
  ],
  [
    /requires (?:any version|version .+?) of (?:mod )?['"]?([\w -]+)['"]?.*?(?:missing|not installed)|Mod \S*?([\w-]+)\S* requires|Missing or unsupported mandatory dependencies/i,
    msg('A mod is missing'),
    msg('Install the mods that the log names, or remove the mod that needs them.'),
    'content',
  ],
  [
    /Incompatible mods? (?:set|found)|Some of your mods are incompatible/i,
    msg('Mods do not fit together'),
    msg('The log lists the versions that are needed. Update or remove the named mods.'),
    'content',
  ],
  [
    /Unable to access jarfile (\S+)|Error: Invalid or corrupt jarfile (\S+)/i,
    msg('The file {name} is missing or damaged'),
    msg('Check the name in the startup settings, or install the software again.'),
    'startup',
  ],
  [
    /ServerMain has been compiled|Could not find or load main class/i,
    msg('The start file is wrong'),
    msg('Check the name of the start file, or install the software again.'),
    'startup',
  ],
  [
    /session\.lock.*(?:another|already locked)|Failed to check session lock/i,
    msg('The world is still in use'),
    msg('Another process uses this world. Stop the server completely, then start it again.'),
  ],
  [
    /ChunkLoadError|Failed to read (?:chunk|level)|level\.dat.*(?:corrupt|invalid)|RegionFile.*corrupt/i,
    msg('The world is damaged'),
    msg('Restore the world from a backup.'),
    'worlds',
  ],
  [
    /A single server tick took|Considering it to be crashed/i,
    msg('The server stopped responding'),
    msg('One tick took too long. A plugin, mod or farm may block the server. Record a profile to find it.'),
  ],
  [
    /No space left on device|disk quota exceeded/i,
    msg('The disk is full'),
    msg('Delete files or old backups, or raise the disk limit.'),
    'files',
  ],
  [
    /(?:MalformedInputException|InvalidConfigurationException|ParserException|mapping values are not allowed|TomlParse\w*Exception).*?(?:([\w-]+\.(?:ya?ml|toml|json)))?/i,
    msg('A config file has a mistake'),
    msg('The log names the file and line. Fix it or restore an earlier version of the file.'),
    'files',
  ],
  [
    /Cannot find module ['"]([^'"]+)['"]|ModuleNotFoundError: No module named ['"]([^'"]+)['"]/i,
    msg('The package {name} is missing'),
    msg('Add it to the dependencies and install them again.'),
    'files',
  ],
  [
    /(\S+): (?:command )?not found$/i,
    msg('The program {name} does not exist'),
    msg('The start command uses a program that this runtime does not have.'),
    'startup',
  ],
  [
    /Permission denied|EACCES|AccessDeniedException/i,
    msg('A file cannot be opened'),
    msg('Check the permissions of the file that the log names.'),
    'files',
  ],
  [
    /error while loading shared libraries: (\S+?):/i,
    msg('The library {name} is missing'),
    msg('Choose another runtime image that contains it.'),
    'startup',
  ],
  [
    /SIGSEGV|segmentation fault/i,
    msg('The program crashed'),
    msg('This comes from the game itself or a native library. Update it, or try another runtime.'),
    'startup',
  ],
]
/** Looks at the end of the log. The last match wins, because it is closest to the crash. */
export function explain(lines: string[]): Cause | null {
  const tail = lines.slice(-600)
  for (let i = tail.length - 1; i >= 0; i--)
    for (const [re, title, help, page] of known) {
      const m = re.exec(tail[i]!)
      if (!m) continue
      const v = m.slice(1).find(Boolean) ?? ''
      return {
        title,
        help,
        params: { name: v, java: /^\d+$/.test(v) ? String(Number(v) - 44) : '' },
        ...(page ? { page } : {}),
      }
    }
  return null
}
