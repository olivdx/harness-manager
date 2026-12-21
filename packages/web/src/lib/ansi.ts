// Terminal escape sequences that a command's colourised output leaves in a run's stdout/stderr tail:
// OSC strings ended by BEL or ESC \ (titles, hyperlinks); CSI sequences (colours such as ESC[31m and
// ESC[0m, cursor moves, erases); and the remaining two-byte escapes.
const ANSI = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]|\u001b[@-Z\\-_]/g;

/** `text` without ANSI escape codes: "\u001b[31mFAIL\u001b[0m" → "FAIL". */
export function stripAnsi(text: string): string {
  return text.replace(ANSI, "");
}
