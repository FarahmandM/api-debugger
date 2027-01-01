export type KeyName =
  | 'text'
  | 'return'
  | 'tab'
  | 'shift-tab'
  | 'backspace'
  | 'delete'
  | 'escape'
  | 'up'
  | 'down'
  | 'left'
  | 'right'
  | 'pageup'
  | 'pagedown'
  | 'home'
  | 'end'
  | 'f1' | 'f2' | 'f3' | 'f4' | 'f5' | 'f6' | 'f7' | 'f8' | 'f9' | 'f10' | 'f11' | 'f12'
  | 'unknown';

export interface Key {
  name: KeyName;
  /** The typed character(s) for `text`, the letter for ctrl combos. */
  input: string;
  ctrl: boolean;
  /** Arrived together with other text, so it was pasted rather than typed. */
  pasted?: boolean;
}

const SEQUENCES: Record<string, KeyName> = {
  // arrows (normal and application cursor mode)
  '\x1b[A': 'up', '\x1b[B': 'down', '\x1b[C': 'right', '\x1b[D': 'left',
  '\x1bOA': 'up', '\x1bOB': 'down', '\x1bOC': 'right', '\x1bOD': 'left',
  '\x1b[5~': 'pageup', '\x1b[6~': 'pagedown',
  '\x1b[H': 'home', '\x1b[F': 'end', '\x1bOH': 'home', '\x1bOF': 'end',
  '\x1b[1~': 'home', '\x1b[4~': 'end', '\x1b[7~': 'home', '\x1b[8~': 'end',
  '\x1b[3~': 'delete',
  '\x1b[Z': 'shift-tab',
  // function keys: xterm, vt100, rxvt and the Linux console
  '\x1bOP': 'f1', '\x1bOQ': 'f2', '\x1bOR': 'f3', '\x1bOS': 'f4',
  '\x1b[11~': 'f1', '\x1b[12~': 'f2', '\x1b[13~': 'f3', '\x1b[14~': 'f4',
  '\x1b[[A': 'f1', '\x1b[[B': 'f2', '\x1b[[C': 'f3', '\x1b[[D': 'f4', '\x1b[[E': 'f5',
  '\x1b[15~': 'f5', '\x1b[17~': 'f6', '\x1b[18~': 'f7', '\x1b[19~': 'f8',
  '\x1b[20~': 'f9', '\x1b[21~': 'f10', '\x1b[23~': 'f11', '\x1b[24~': 'f12',
};

const ESCAPE_RE = /^\x1b(?:\[\[[A-E]|\[[\d;]*[~A-Za-z]|O[A-Za-z])/;

/**
 * Reads keys from a stream of chunks. On a slow connection, the sequence of a
 * key such as F10 can arrive in two parts: its start is kept for the next
 * chunk, because the rest alone (`21~`) would look like typed digits.
 */
export function createKeyReader(): (data: string) => Key[] {
  let start = '';
  return (data) => {
    const text = start + data;
    start = /\x1b(?:\[\[?[\d;]*|O)$/.exec(text.slice(-32))?.[0] ?? '';
    const keys = parseKeys(text.slice(0, text.length - start.length));
    // A key that is held down can arrive several times at once.
    const typed = keys.filter((k) => (k.name === 'text' && !k.ctrl) || k.name === 'return');
    const pasted = typed.some((k) => k.input !== typed[0].input || k.name !== typed[0].name);
    return pasted ? keys.map((k) => ({ ...k, pasted })) : keys;
  };
}

/** Splits a raw stdin chunk into keys. A chunk may hold several keys or a paste. */
export function parseKeys(data: string): Key[] {
  const keys: Key[] = [];
  let i = 0;
  while (i < data.length) {
    const rest = data.slice(i);
    if (rest[0] === '\x1b') {
      const match = ESCAPE_RE.exec(rest);
      if (match) {
        // Strip xterm modifier parameters (e.g. \x1b[1;5A = ctrl+up) for lookup.
        const seq = match[0];
        const plain = seq.replace(/^\x1b\[1;\d+([A-Z])$/, '\x1b[$1').replace(/^\x1b\[(\d+);\d+~$/, '\x1b[$1~');
        keys.push({ name: SEQUENCES[plain] ?? 'unknown', input: '', ctrl: seq !== plain });
        i += seq.length;
      } else if (rest.length > 1 && rest[1] !== '\x1b') {
        // Alt/Meta + key: treat as the key itself.
        i += 1;
      } else {
        keys.push({ name: 'escape', input: '', ctrl: false });
        i += 1;
      }
      continue;
    }

    const ch = rest[0];
    const code = ch.charCodeAt(0);
    i += 1;
    if (ch === '\r' || ch === '\n') {
      keys.push({ name: 'return', input: '', ctrl: false });
      if (ch === '\r' && data[i] === '\n') i += 1;
    } else if (ch === '\t') keys.push({ name: 'tab', input: '', ctrl: false });
    else if (ch === '\x7f' || ch === '\b') keys.push({ name: 'backspace', input: '', ctrl: false });
    else if (code > 0 && code < 27) {
      keys.push({ name: 'text', input: String.fromCharCode(code + 96), ctrl: true });
    } else if (code < 32) {
      keys.push({ name: 'unknown', input: '', ctrl: false });
    } else {
      // Keep surrogate pairs (emoji) together.
      let text = ch;
      if (code >= 0xd800 && code <= 0xdbff && i < data.length) {
        text += data[i];
        i += 1;
      }
      keys.push({ name: 'text', input: text, ctrl: false });
    }
  }
  return keys;
}
