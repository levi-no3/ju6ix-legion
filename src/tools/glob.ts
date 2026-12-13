function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function expandBraces(pattern: string): string[] {
  const match = /\{([^{}]*)\}/.exec(pattern);
  if (!match) return [pattern];
  const options = match[1].split(",");
  const results: string[] = [];
  for (const option of options) {
    const expanded = `${pattern.slice(0, match.index)}${option}${pattern.slice(match.index + match[0].length)}`;
    for (const result of expandBraces(expanded)) {
      if (!results.includes(result)) results.push(result);
      if (results.length >= 64) return results;
    }
  }
  return results;
}

export function globToRegExp(pattern: string): RegExp {
  let value = pattern.replace(/\\/g, "/");
  while (value.startsWith("./")) value = value.slice(2);
  value = value.replace(/^\/+/, "");

  let source = "^";
  for (let index = 0; index < value.length; index++) {
    const character = value[index];
    if (character === "*") {
      if (value[index + 1] === "*") {
        index++;
        if (value[index + 1] === "/") {
          index++;
          source += "(?:.*/)?";
        } else {
          source += ".*";
        }
      } else {
        source += "[^/]*";
      }
    } else if (character === "?") {
      source += "[^/]";
    } else if (character === "[") {
      const end = value.indexOf("]", index + 1);
      if (end === -1) {
        source += "\\[";
      } else {
        let contents = value.slice(index + 1, end);
        if (contents.startsWith("!")) contents = `^${contents.slice(1)}`;
        source += `[${contents}]`;
        index = end;
      }
    } else {
      source += escapeRegExp(character);
    }
  }
  source += "$";
  return new RegExp(source, process.platform === "win32" ? "i" : "");
}

export interface CompiledGlob {
  regex: RegExp;
  basenameOnly: boolean;
}

export function compileGlobs(pattern: string): CompiledGlob[] {
  return expandBraces(pattern).map((expanded) => {
    const normalized = expanded.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
    return { regex: globToRegExp(expanded), basenameOnly: !normalized.includes("/") };
  });
}

export function matchesGlob(pattern: string, relativePath: string): boolean {
  const normalized = relativePath.replace(/\\/g, "/");
  const basename = normalized.slice(normalized.lastIndexOf("/") + 1);
  return compileGlobs(pattern).some((matcher) =>
    matcher.regex.test(matcher.basenameOnly ? basename : normalized),
  );
}
