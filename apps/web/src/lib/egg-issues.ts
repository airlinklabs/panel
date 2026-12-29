import { msg, t } from './i18n.ts'

const texts: Record<string, string> = {
  duplicate_variable: msg('The variable {detail} exists twice.'),
  reserved_variable: msg('Airlink sets {detail} itself. Choose another name.'),
  unsupported_rule: msg('This rule is not supported and is ignored: {detail}'),
  default_breaks_rule: msg('The default value breaks its own rule: {detail}'),
  required_without_default: msg('{detail} has to be filled in for every server.'),
  editable_but_hidden: msg('{detail} can be changed by people who cannot see it.'),
  unknown_placeholder: msg('Nothing provides the placeholder {detail}.'),
  path_outside_server: msg('The file {detail} is outside of the server folder.'),
  bad_regex: msg('This is not a valid regular expression: {detail}'),
  no_done_pattern: msg(
    'Nothing says when the server is ready. It counts as running as soon as the process starts.',
  ),
  bad_image: msg('This is not a valid container image: {detail}'),
  image_without_tag: msg('{detail} has no tag, so it can change at any time.'),
  unknown_signal: msg('Unknown signal: {detail}'),
  empty_stop: msg('Enter the command that stops the server.'),
  empty_install_script: msg('The install script is empty.'),
  windows_line_endings: msg('The script had Windows line endings. Airlink converts them.'),
  no_install_script: msg('There is no install script, so new servers start empty.'),
  unknown_version: msg('The format {detail} is unknown. Check the result carefully.'),
  malformed_config: msg('A part of the config could not be read: {detail}'),
  multiple_startup_commands: msg('Only the first start command is used. Others: {detail}'),
  unknown_parser: msg('The config parser {detail} is not supported, so this file is skipped.'),
  bad_variable_name: msg('The variable name {detail} is not valid, so it is skipped.'),
  invalid: msg('{at}: {detail}'),
}
export const issueText = (i: { code: string; at: string; detail: string }) =>
  texts[i.code] ? t(texts[i.code]!, i) : `${i.code} ${i.detail}`
