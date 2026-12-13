import path from "node:path";

export interface DestructiveVerdict {
  destructive: boolean;
  reasons: string[];
}

const RULES: Array<{ reason: string; pattern: RegExp }> = [
  { reason: "recursive or forced delete", pattern: /\brm\s+(?:-[A-Za-z]*[rR][A-Za-z]*[fF]?[A-Za-z]*|-[A-Za-z]*[fF][A-Za-z]*[rR][A-Za-z]*|--recursive|--force)\b/i },
  {
    reason: "recursive or forced delete",
    pattern:
      /\b(?:remove-item|ri|del|erase|rmdir|rd)\b[^\r\n]*(?:-(?:rec(?:urse)?|fo(?:rce)?|r|f)\b|-(?:rf|fr)\b)/i,
  },
  { reason: "recursive or forced delete", pattern: /\b(?:del|erase)\b[^\r\n]*\/[fsq]/i },
  { reason: "recursive or forced delete", pattern: /\b(?:rd|rmdir)\b[^\r\n]*\/s/i },
  { reason: "disk formatting or wiping", pattern: /\bformat(?:-volume)?\b[^\r\n]*(?:[A-Za-z]:|\\\\)/i },
  { reason: "disk formatting or wiping", pattern: /\b(?:format-volume|mkfs(?:\.[a-z0-9]+)?|diskpart|clear-disk)\b/i },
  { reason: "forced git push", pattern: /\bgit\s+push\b[^\r\n]*(?:--force\b|(?:^|\s)-f(?:\s|$))/i },
  { reason: "destructive git reset or clean", pattern: /\bgit\s+(?:reset\s+--hard|clean\s+-[a-z]*[fdx])/i },
  { reason: "database drop or truncate", pattern: /\b(?:drop\s+(?:database|schema|table)|truncate\s+table)\b/i },
  { reason: "registry deletion", pattern: /\b(?:reg\s+delete|remove-item(?:property)?\b[^\r\n]*\bHK(?:LM|CU|CR|U|CC)\b)/i },
  { reason: "privilege escalation", pattern: /\b(?:sudo|doas|runas|start-process\b[^\r\n]*-verb\s+runas|takeown|icacls\b[^\r\n]*\/grant)\b/i },
  {
    reason: "forced process termination",
    pattern:
      /\b(?:taskkill\b[^\r\n]*\/f|(?:stop-process|spps)\b[^\r\n]*-(?:force|fo|f)\b|kill\s+-9)\b/i,
  },
  { reason: "system shutdown or boot modification", pattern: /\b(?:shutdown|restart-computer|stop-computer|bcdedit)\b/i },
  { reason: "dangerous permission change", pattern: /\b(?:chmod\s+-R\s+777|chown\s+-R)\b/i },
];

export function classifyDestructiveCommand(command: string): DestructiveVerdict {
  const normalized = command.replace(/\r\n/g, "\n");
  const reasons: string[] = [];
  for (const rule of RULES) {
    if (rule.pattern.test(normalized) && !reasons.includes(rule.reason)) reasons.push(rule.reason);
  }
  return { destructive: reasons.length > 0, reasons };
}

export function shellApprovalScope(command: string): string {
  const trimmed = command.trim();
  const match = /^(?:&\s*)?(?:"([^"]+)"|'([^']+)'|([^\s]+))/.exec(trimmed);
  const executable = (match?.[1] ?? match?.[2] ?? match?.[3] ?? "").trim();
  if (!executable) return "shell";
  const base = path.basename(executable.replace(/^["']|["']$/g, "").replace(/\\/g, "/"));
  const stripped = base.replace(/\.exe$/i, "");
  return process.platform === "win32" ? stripped.toLowerCase() : stripped;
}
