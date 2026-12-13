import { Key } from './keys.js';

export interface TextState {
  value: string;
  cursor: number;
}

/**
 * Applies a key to a text field. Returns null when the key is not an editing
 * key (so the caller can use it, e.g. for navigation).
 */
export function editText(state: TextState, key: Key, multiline: boolean): TextState | null {
  const { value, cursor } = state;
  const lineStart = value.lastIndexOf('\n', cursor - 1) + 1;
  const nextBreak = value.indexOf('\n', cursor);
  const lineEnd = nextBreak === -1 ? value.length : nextBreak;

  if (key.ctrl && key.name === 'text') {
    switch (key.input) {
      case 'a':
        return { value, cursor: lineStart };
      case 'e':
        return { value, cursor: lineEnd };
      case 'u':
        return { value: value.slice(0, lineStart) + value.slice(cursor), cursor: lineStart };
      case 'k':
        return { value: value.slice(0, cursor) + value.slice(lineEnd), cursor };
      case 'w': {
        const before = value.slice(lineStart, cursor);
        const trimmed = before.replace(/\S+\s*$/, '');
        const start = lineStart + trimmed.length;
        return { value: value.slice(0, start) + value.slice(cursor), cursor: start };
      }
      default:
        return null;
    }
  }

  switch (key.name) {
    case 'text': {
      const text = multiline ? key.input : key.input.replace(/[\r\n]+/g, ' ');
      return { value: value.slice(0, cursor) + text + value.slice(cursor), cursor: cursor + text.length };
    }
    case 'return':
      if (!multiline) return null;
      return { value: value.slice(0, cursor) + '\n' + value.slice(cursor), cursor: cursor + 1 };
    case 'backspace':
      if (cursor === 0) return state;
      return { value: value.slice(0, cursor - 1) + value.slice(cursor), cursor: cursor - 1 };
    case 'delete':
      return { value: value.slice(0, cursor) + value.slice(cursor + 1), cursor };
    case 'left':
      return { value, cursor: Math.max(0, cursor - 1) };
    case 'right':
      return { value, cursor: Math.min(value.length, cursor + 1) };
    case 'home':
      return { value, cursor: lineStart };
    case 'end':
      return { value, cursor: lineEnd };
    case 'up':
    case 'down': {
      if (!multiline) return null;
      const column = cursor - lineStart;
      if (key.name === 'up') {
        if (lineStart === 0) return null; // first line: let the caller move to the previous field
        const prevStart = value.lastIndexOf('\n', lineStart - 2) + 1;
        return { value, cursor: Math.min(prevStart + column, lineStart - 1) };
      }
      if (nextBreak === -1) return null; // last line
      const nextStart = nextBreak + 1;
      const after = value.indexOf('\n', nextStart);
      const nextEnd = after === -1 ? value.length : after;
      return { value, cursor: Math.min(nextStart + column, nextEnd) };
    }
    default:
      return null;
  }
}
