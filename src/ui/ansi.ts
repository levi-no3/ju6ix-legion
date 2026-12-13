export interface Colors {
  bold(text: string): string;
  dim(text: string): string;
  red(text: string): string;
  green(text: string): string;
  yellow(text: string): string;
  blue(text: string): string;
  magenta(text: string): string;
  cyan(text: string): string;
  gray(text: string): string;
}

function wrap(code: string, enabled: boolean): (text: string) => string {
  return (text: string) => (enabled ? `\x1b[${code}m${text}\x1b[0m` : text);
}

export function makeColors(enabled: boolean): Colors {
  return {
    bold: wrap("1", enabled),
    dim: wrap("2", enabled),
    red: wrap("31", enabled),
    green: wrap("32", enabled),
    yellow: wrap("33", enabled),
    blue: wrap("34", enabled),
    magenta: wrap("35", enabled),
    cyan: wrap("36", enabled),
    gray: wrap("90", enabled),
  };
}

export function stripAnsi(value: string): string {
  return value.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
}
