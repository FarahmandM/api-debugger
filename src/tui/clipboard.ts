import { spawn } from 'node:child_process';
import path from 'node:path';

/** `copied`: a clipboard program took it. `sent`: the terminal was asked to, which it may ignore. */
export type CopyResult = 'copied' | 'sent';

/** Clipboard programs worth trying on this machine. */
export function clipboardCommands(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string[][] {
  // Over SSH the programs would fill the remote machine's clipboard.
  if (env.SSH_CONNECTION || env.SSH_TTY) return [];
  if (platform === 'darwin') return [['/usr/bin/pbcopy']];
  // Full path: Windows would otherwise look in the current folder first.
  if (platform === 'win32') return [[path.win32.join(env.SystemRoot ?? 'C:\\Windows', 'System32', 'clip.exe')]];
  const commands: string[][] = [];
  if (env.WAYLAND_DISPLAY) commands.push(['wl-copy']);
  if (env.DISPLAY) commands.push(['xclip', '-selection', 'clipboard'], ['xsel', '--input', '--clipboard']);
  return commands;
}

function run([file, ...args]: string[], input: Buffer): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(file, args, { stdio: ['pipe', 'ignore', 'ignore'], timeout: 3000, windowsHide: true });
    child.once('error', () => resolve(false));
    child.once('exit', (code) => resolve(code === 0));
    child.stdin.on('error', () => undefined); // it may exit without reading
    child.stdin.end(input);
  });
}

/** Copies text with the system's clipboard program, or else through the terminal (OSC 52, works over SSH). */
export async function copyToClipboard(text: string, write: (s: string) => void = (s) => void process.stdout.write(s)): Promise<CopyResult> {
  // clip.exe recognises UTF-16 by its byte order mark.
  const input = process.platform === 'win32' ? Buffer.from(`\ufeff${text}`, 'utf16le') : Buffer.from(text);
  for (const command of clipboardCommands()) if (await run(command, input)) return 'copied';
  write(`\x1b]52;c;${Buffer.from(text).toString('base64')}\x07`);
  return 'sent';
}
