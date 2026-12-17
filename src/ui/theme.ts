/**
 * The whole palette. Amber means "you need to decide", red means blocked or
 * dangerous, green/red are for diffs, dim is for metadata. Nothing else.
 * Color is never the only signal: every state also has a word.
 */
export interface Theme {
  dim(text: string): string;
  amber(text: string): string;
  red(text: string): string;
  green(text: string): string;
}

const wrap = (code: string) => (text: string) => `\x1b[${code}m${text}\x1b[0m`;

const colorTheme: Theme = {
  dim: wrap("2"),
  amber: wrap("38;5;214"),
  red: wrap("31"),
  green: wrap("32"),
};

const identity = (text: string) => text;
export const plainTheme: Theme = { dim: identity, amber: identity, red: identity, green: identity };

/** Colors are used only on a TTY and never when NO_COLOR is set (no-color.org). */
export function shouldUseColor(isTTY: boolean, env: NodeJS.ProcessEnv = process.env): boolean {
  return isTTY && !env.NO_COLOR;
}

export function createTheme(useColor: boolean): Theme {
  return useColor ? colorTheme : plainTheme;
}
