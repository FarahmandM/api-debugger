/**
 * Control characters that a terminal would act on rather than print: C0
 * controls (except tab and newline), DEL, C1 controls, and the Unicode
 * bidirectional overrides used to make text read differently than it is.
 */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;

/**
 * Makes untrusted text (URLs, headers, bodies from a server or a client) safe
 * to print to a terminal: escape sequences such as `ESC]52;...` (clipboard
 * writes) or `ESC[2J` (clear screen) are shown as `\x1b]52;...` instead of
 * being executed.
 */
export function sanitizeForTerminal(text: string): string {
  // CRLF is an ordinary line ending; a lone CR could overwrite the line.
  return text.replace(/\r\n/g, '\n').replace(CONTROL, (ch) => {
    const code = ch.charCodeAt(0);
    return code > 0xff ? `\\u${code.toString(16).padStart(4, '0')}` : `\\x${code.toString(16).padStart(2, '0')}`;
  });
}

/** The same, one for one: for text with a cursor in it, whose length matters. */
export const maskControls = (text: string): string => text.replace(CONTROL, '\ufffd');

/**
 * Stops CI systems from running commands that are hidden in printed text.
 * Azure Pipelines (`##vso[...]`), TeamCity and GitHub (`##[...]`) find them
 * anywhere in a line; GitHub's `::name::` counts at the start of one.
 */
export const withoutCommands = (text: string): string =>
  text.replace(/##(?=[\w-]{0,50}\[)/g, '# #').replace(/^([^\S\n]*):(?=:[\w-]{1,50}(?: [^\n]*)?::)/gm, '$1: ');

/** Untrusted text of several lines, such as an error or a response, for output that a CI system may read. */
export const safeLines = (text: string): string => withoutCommands(sanitizeForTerminal(text));

/**
 * Untrusted text for one line of a report: it can't add lines that look like
 * results, or start a line with a command for the CI system (`::error::`).
 */
export function oneLine(text: string): string {
  const line = sanitizeForTerminal(text).replace(/[\n\u2028\u2029]+/g, ' ').trim();
  return (/^(?:::|##)/.test(line) ? `> ${line}` : line).replace(/##(?=[\w-]{0,50}\[)/g, '# #');
}
