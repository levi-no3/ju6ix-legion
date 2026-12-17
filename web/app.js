"use strict";

const TOKEN = document.querySelector('meta[name="harness-token"]')?.getAttribute("content") || "";
const VERSION = document.querySelector('meta[name="harness-version"]')?.getAttribute("content") || "";
const BRAND = "Ju6ix Legion 1.0";

const $ = (id) => document.getElementById(id);
const els = {
  app: $("app"),
  sidebar: $("sidebar"),
  sidebarScrim: $("sidebarScrim"),
  brandButton: $("brandButton"),
  collapseButton: $("collapseButton"),
  newChatButton: $("newChatButton"),
  paletteButton: $("paletteButton"),
  topbarPaletteButton: $("topbarPaletteButton"),
  sessionSearch: $("sessionSearch"),
  sessionCount: $("sessionCount"),
  sessionList: $("sessionList"),
  workspaceButton: $("workspaceButton"),
  workspaceLabel: $("workspaceLabel"),
  settingsButton: $("settingsButton"),
  sidebarVersion: $("sidebarVersion"),
  serverDot: $("serverDot"),
  serverStatusLabel: $("serverStatusLabel"),
  menuButton: $("menuButton"),
  topbarTitle: $("topbarTitle"),
  topbarContext: $("topbarContext"),
  sessionPulse: $("sessionPulse"),
  inspectorButton: $("inspectorButton"),
  inspector: $("inspector"),
  inspectorClose: $("inspectorClose"),
  inspectorScrim: $("inspectorScrim"),
  inspectTitle: $("inspectTitle"),
  inspectSessionId: $("inspectSessionId"),
  inspectStatus: $("inspectStatus"),
  inspectProvider: $("inspectProvider"),
  inspectEffort: $("inspectEffort"),
  inspectWorkspace: $("inspectWorkspace"),
  inspectAccess: $("inspectAccess"),
  inspectTokens: $("inspectTokens"),
  inspectTokensPct: $("inspectTokensPct"),
  inspectWindow: $("inspectWindow"),
  inspectTokenBar: $("inspectTokenBar"),
  inspectPlan: $("inspectPlan"),
  inspectPlanCount: $("inspectPlanCount"),
  inspectAgents: $("inspectAgents"),
  inspectAgentCount: $("inspectAgentCount"),
  inspectActivity: $("inspectActivity"),
  copySessionId: $("copySessionId"),
  inspectChangeWorkspace: $("inspectChangeWorkspace"),
  copyChatButton: $("copyChatButton"),
  exportChatButton: $("exportChatButton"),
  inspectorSettingsButton: $("inspectorSettingsButton"),
  inspectorNewChatButton: $("inspectorNewChatButton"),
  scrollBottomButton: $("scrollBottomButton"),
  welcomeWorkspaceCard: $("welcomeWorkspaceCard"),
  welcomeModelCard: $("welcomeModelCard"),
  welcomeAccessCard: $("welcomeAccessCard"),
  welcomeModel: $("welcomeModel"),
  welcomeProvider: $("welcomeProvider"),
  welcomeAccess: $("welcomeAccess"),
  welcomeAccessHint: $("welcomeAccessHint"),
  welcomeVersion: $("welcomeVersion"),
  composerModel: $("composerModel"),
  modelButton: $("modelButton"),
  modelLabel: $("modelLabel"),
  modelStatus: $("modelStatus"),
  modelMenu: $("modelMenu"),
  effortButton: $("effortButton"),
  effortLabel: $("effortLabel"),
  effortMenu: $("effortMenu"),
  autoApproveButton: $("autoApproveButton"),
  agentsButton: $("agentsButton"),
  agentsLabel: $("agentsLabel"),
  agentsMenu: $("agentsMenu"),
  themeButton: $("themeButton"),
  connectionBanner: $("connectionBanner"),
  scrollArea: $("scrollArea"),
  welcome: $("welcome"),
  welcomeCwd: $("welcomeCwd"),
  suggestions: $("suggestions"),
  thread: $("thread"),
  composer: $("composer"),
  composerBox: $("composerBox"),
  input: $("input"),
  composerWorkspace: $("composerWorkspace"),
  composerCwd: $("composerCwd"),
  attachButton: $("attachButton"),
  imageInput: $("imageInput"),
  attachmentStrip: $("attachmentStrip"),
  stopButton: $("stopButton"),
  sendButton: $("sendButton"),
  toasts: $("toasts"),
  tokenBadge: $("tokenBadge"),
  paletteLayer: $("paletteLayer"),
  paletteInput: $("paletteInput"),
  paletteResults: $("paletteResults"),
  settingsLayer: $("settingsLayer"),
  confirmLayer: $("confirmLayer"),
  confirmTitle: $("confirmTitle"),
  confirmMessage: $("confirmMessage"),
  confirmCancel: $("confirmCancel"),
  confirmOk: $("confirmOk"),
  settingsForm: $("settingsForm"),
  settingsClose: $("settingsClose"),
  settingsCancel: $("settingsCancel"),
  settingsSave: $("settingsSave"),
  quitButton: $("quitButton"),
  setProvider: $("setProvider"),
  setModels: $("setModels"),
  setModel: $("setModel"),
  addModelButton: $("addModelButton"),
  setBaseUrl: $("setBaseUrl"),
  setApiKey: $("setApiKey"),
  setKeyHint: $("setKeyHint"),
  setWorkspace: $("setWorkspace"),
  browseWorkspace: $("browseWorkspace"),
  setAllowedFolders: $("setAllowedFolders"),
  setAllowedFolder: $("setAllowedFolder"),
  setAllowEntirePc: $("setAllowEntirePc"),
  browseAllowedFolder: $("browseAllowedFolder"),
  addAllowedFolderButton: $("addAllowedFolderButton"),
  setContextWindow: $("setContextWindow"),
  setMaxTokens: $("setMaxTokens"),
  setTemperature: $("setTemperature"),
  setAutoApprove: $("setAutoApprove"),
  configPath: $("configPath"),
};

const state = {
  info: null,
  models: [],
  sessions: [],
  session: null,
  active: null,
  live: null,
  agents: [],
  pendingImages: [],
  busy: false,
  lastError: "",
  sse: null,
  reconnecting: false,
  wasDisconnected: false,
  settingsProvider: "ollama",
  settingsModels: [],
  settingsModel: "",
  settingsAllowedFolders: [],
  renderTimer: 0,
  sessionRefreshTimer: 0,
  sessionFilter: "",
  pinned: new Set(),
  inspectorOpen: false,
  paletteItems: [],
  paletteIndex: 0,
  paletteQuery: "",
};

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => {
    switch (character) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}

function inlineMarkdown(value) {
  let text = escapeHtml(value);
  const codeSpans = [];
  text = text.replace(/`([^`\n]+)`/g, (_match, code) => {
    const index = codeSpans.push(`<code>${code}</code>`) - 1;
    return `\u0000${index}\u0000`;
  });
  text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)/g, (_match, label, url) => {
    return `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  });
  text = text.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/__([^_\n]+)__/g, "<strong>$1</strong>");
  text = text.replace(/~~([^~\n]+)~~/g, "<del>$1</del>");
  text = text.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
  text = text.replace(/(^|[^_])_([^_\n]+)_/g, "$1<em>$2</em>");
  text = text.replace(/\u0000(\d+)\u0000/g, (_match, index) => codeSpans[Number(index)] ?? "");
  return text;
}

function codeBlock(code, language) {
  const label = language ? escapeHtml(language) : "code";
  return `<div class="code-block"><div class="code-head"><span>${label}</span><button class="copy-button" type="button">Copy</button></div><pre><code>${escapeHtml(code)}</code></pre></div>`;
}

function isBlockStart(line) {
  return (
    /^\s*```/.test(line) ||
    /^(#{1,4})\s+/.test(line) ||
    /^\s*([-*_])\s*\1\s*\1+\s*$/.test(line) ||
    /^\s*>/.test(line) ||
    /^\s*[-*+]\s+/.test(line) ||
    /^\s*\d+\.\s+/.test(line) ||
    /^\s*\|.*\|\s*$/.test(line)
  );
}

function splitTableRow(line) {
  let text = line.trim();
  if (text.startsWith("|")) text = text.slice(1);
  if (text.endsWith("|")) text = text.slice(0, -1);
  return text.split("|").map((cell) => cell.trim());
}

function renderMarkdown(value) {
  const lines = String(value ?? "").replace(/\r\n/g, "\n").split("\n");
  const output = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];

    if (/^\s*```/.test(line)) {
      const language = line.replace(/^\s*```/, "").trim();
      const code = [];
      index++;
      while (index < lines.length && !/^\s*```/.test(lines[index])) {
        code.push(lines[index]);
        index++;
      }
      if (index < lines.length) index++;
      output.push(codeBlock(code.join("\n"), language));
      continue;
    }

    if (!line.trim()) {
      index++;
      continue;
    }

    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      output.push(`<h${level}>${inlineMarkdown(heading[2])}</h${level}>`);
      index++;
      continue;
    }

    if (/^\s*(?:---|\*\*\*|___)\s*$/.test(line)) {
      output.push("<hr>");
      index++;
      continue;
    }

    if (/^\s*>/.test(line)) {
      const quote = [];
      while (index < lines.length && /^\s*>/.test(lines[index])) {
        quote.push(lines[index].replace(/^\s*>\s?/, ""));
        index++;
      }
      output.push(`<blockquote>${inlineMarkdown(quote.join("\n")).replace(/\n/g, "<br>")}</blockquote>`);
      continue;
    }

    if (/^\s*[-*+]\s+/.test(line)) {
      const items = [];
      while (index < lines.length && /^\s*[-*+]\s+/.test(lines[index])) {
        items.push(lines[index].replace(/^\s*[-*+]\s+/, ""));
        index++;
      }
      output.push(`<ul>${items.map((item) => `<li>${inlineMarkdown(item)}</li>`).join("")}</ul>`);
      continue;
    }

    if (/^\s*\d+\.\s+/.test(line)) {
      const items = [];
      while (index < lines.length && /^\s*\d+\.\s+/.test(lines[index])) {
        items.push(lines[index].replace(/^\s*\d+\.\s+/, ""));
        index++;
      }
      output.push(`<ol>${items.map((item) => `<li>${inlineMarkdown(item)}</li>`).join("")}</ol>`);
      continue;
    }

    if (/^\s*\|.*\|\s*$/.test(line) && index + 1 < lines.length) {
      const header = splitTableRow(line);
      const separator = splitTableRow(lines[index + 1]);
      const isTable =
        header.length > 0 &&
        separator.length === header.length &&
        separator.every((cell) => /^:?-{2,}:?$/.test(cell.trim()));
      if (isTable) {
        const aligns = separator.map((cell) => {
          const value = cell.trim();
          if (value.startsWith(":") && value.endsWith(":")) return "center";
          if (value.endsWith(":")) return "right";
          return "left";
        });
        const rows = [];
        index += 2;
        while (index < lines.length && /^\s*\|.*\|\s*$/.test(lines[index])) {
          rows.push(splitTableRow(lines[index]));
          index++;
        }
        const alignAttr = (column) =>
          aligns[column] && aligns[column] !== "left" ? ` style="text-align:${aligns[column]}"` : "";
        const head = header
          .map((cell, column) => `<th${alignAttr(column)}>${inlineMarkdown(cell)}</th>`)
          .join("");
        const body = rows
          .map(
            (row) =>
              `<tr>${row
                .map((cell, column) => `<td${alignAttr(column)}>${inlineMarkdown(cell)}</td>`)
                .join("")}</tr>`,
          )
          .join("");
        output.push(
          `<div class="table-wrap"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`,
        );
        continue;
      }
    }

    const paragraph = [line];
    index++;
    while (index < lines.length && lines[index].trim() && !isBlockStart(lines[index])) {
      paragraph.push(lines[index]);
      index++;
    }
    output.push(`<p>${inlineMarkdown(paragraph.join("\n")).replace(/\n/g, "<br>")}</p>`);
  }

  return output.join("\n");
}

function truncate(value, length) {
  const text = String(value ?? "");
  return text.length > length ? `${text.slice(0, length)}…` : text;
}

function shortPath(value) {
  const text = String(value ?? "");
  if (text.length <= 46) return text;
  return `${text.slice(0, 20)}…${text.slice(-24)}`;
}

function sameWorkspacePath(left, right) {
  const normalize = (value) =>
    String(value ?? "").replace(/\\/g, "/").replace(/\/+$/g, "").toLowerCase();
  return normalize(left) === normalize(right);
}

function workspaceName(value) {
  const clean = String(value ?? "").replace(/[\\/]+$/, "");
  if (!clean) return "Workspace";
  const parts = clean.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || clean;
}

function accessSummary() {
  if (state.info?.allowEntirePc) return "Entire PC";
  const extra = Array.isArray(state.info?.allowOutsideRoots) ? state.info.allowOutsideRoots.length : 0;
  if (extra > 0) return `Workspace + ${extra} folder${extra === 1 ? "" : "s"}`;
  return "Workspace only";
}

function loadPinnedSessions() {
  try {
    const raw = JSON.parse(localStorage.getItem("harness.pinnedSessions") || "[]");
    return new Set(Array.isArray(raw) ? raw.filter((value) => typeof value === "string") : []);
  } catch {
    return new Set();
  }
}

function persistPinnedSessions() {
  localStorage.setItem("harness.pinnedSessions", JSON.stringify([...state.pinned]));
}

function togglePinSession(id) {
  if (!id) return;
  if (state.pinned.has(id)) {
    state.pinned.delete(id);
    showToast("Chat unpinned.");
  } else {
    state.pinned.add(id);
    showToast("Chat pinned.");
  }
  persistPinnedSessions();
  renderSessions();
}

function sessionGroup(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Older";
  const now = new Date();
  if (date.toDateString() === now.toDateString()) return "Today";
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return "Yesterday";
  const days = (now.getTime() - date.getTime()) / 86_400_000;
  if (days < 7) return "Previous 7 days";
  return "Older";
}

function setServerStatus(connected, label) {
  if (!els.serverDot || !els.serverStatusLabel) return;
  els.serverDot.classList.toggle("offline", !connected);
  els.serverStatusLabel.textContent = label || (connected ? "Connected" : "Reconnecting…");
}

function updateScrollButton() {
  if (!els.scrollBottomButton) return;
  const messages = state.session?.messages || [];
  const hasConversation = Boolean(state.live) || messages.length > 0;
  els.scrollBottomButton.hidden = !hasConversation || isNearBottom();
}

function updateInspectorButton() {
  if (!els.inspectorButton) return;
  els.inspectorButton.classList.toggle("active", state.inspectorOpen);
  els.inspectorButton.setAttribute("aria-pressed", state.inspectorOpen ? "true" : "false");
}

function estimateTextTokens(value) {
  const text = String(value || "");
  let ascii = 0;
  let other = 0;
  for (let index = 0; index < text.length; index++) {
    if (text.charCodeAt(index) < 128) ascii++;
    else other++;
  }
  return Math.ceil(ascii / 4 + other * 0.75);
}

function currentSessionTokens() {
  let total = 0;
  const messages = state.session?.messages || [];
  for (const message of messages) {
    total += estimateTextTokens(message.content) + 4;
    if (message.role === "user" && Array.isArray(message.images)) {
      total += message.images.length * 800;
    }
    if (message.role === "assistant" && Array.isArray(message.toolCalls)) {
      for (const call of message.toolCalls) {
        total += estimateTextTokens(call.name) + estimateTextTokens(call.arguments) + 8;
      }
    }
  }
  if (state.live) {
    for (const block of state.live.blocks || []) {
      if (block.type === "text") {
        total += estimateTextTokens(block.text);
      } else if (block.type === "tool") {
        total += estimateTextTokens(block.preview) + estimateTextTokens(block.display) + 10;
      }
    }
  }
  return total;
}

function formatTokens(count) {
  if (count < 1000) return `${count} token${count === 1 ? "" : "s"}`;
  const thousands = count / 1000;
  if (thousands < 10) {
    return `${thousands.toFixed(1).replace(/\.0$/, "")}k tokens`;
  }
  return `${Math.round(thousands)}k tokens`;
}

function updateTokenBadge() {
  if (!els.tokenBadge) return;
  const messages = state.session?.messages || [];
  const visible = Boolean(state.session && (messages.length > 0 || state.live));
  els.tokenBadge.hidden = !visible;
  if (!visible) return;
  const count = currentSessionTokens();
  els.tokenBadge.textContent = formatTokens(count);
  els.tokenBadge.title = `${count.toLocaleString()} estimated tokens in this session`;
}

function relativeTime(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const diff = now.getTime() - date.getTime();
  if (diff < 60_000) return "just now";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return "yesterday";
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function toolIcon(name) {
  const icons = {
    read_file: '<path d="M6.5 3.5h8L18 7v13.5H6.5v-17Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M14 4v3.5h3.5" stroke="currentColor" stroke-width="1.5"/>',
    write_file: '<path d="M6.5 3.5h8L18 7v13.5H6.5v-17Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M9 16v-4l4-4 2 2-4 4H9Z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"/>',
    edit_file: '<path d="M4 20h16M6.5 16.5 16 7l2.5 2.5-9.5 9.5H6.5v-2.5Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>',
    list_dir: '<path d="M3.5 7.5A2.5 2.5 0 0 1 6 5h3l2 2h7a2.5 2.5 0 0 1 2.5 2.5v7A2.5 2.5 0 0 1 18 19H6a2.5 2.5 0 0 1-2.5-2.5v-9Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>',
    glob: '<circle cx="10.5" cy="10.5" r="5.5" stroke="currentColor" stroke-width="1.6"/><path d="m15 15 4.5 4.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
    grep: '<circle cx="10.5" cy="10.5" r="5.5" stroke="currentColor" stroke-width="1.6"/><path d="m15 15 4.5 4.5M8 10.5h5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
    shell: '<path d="m5 7 5 5-5 5M12.5 17H20" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>',
    webfetch: '<circle cx="12" cy="12" r="8.5" stroke="currentColor" stroke-width="1.5"/><path d="M3.8 12h16.4M12 3.5c2.2 2.4 3.3 5.2 3.3 8.5S14.2 18.1 12 20.5C9.8 18.1 8.7 15.3 8.7 12S9.8 5.9 12 3.5Z" stroke="currentColor" stroke-width="1.3"/>',
    todo_write: '<path d="M5 6.5h2M9 6.5h10M5 12h2M9 12h10M5 17.5h2M9 17.5h10" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><path d="m4.2 9.6 1.2 1.2 2-2.4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>',
  };
  const body = icons[name] || '<path d="M14.5 4.5 19.5 9.5 9 20H4v-5L14.5 4.5Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>';
  return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">${body}</svg>`;
}

function parseArgs(raw) {
  if (!raw) return {};
  if (typeof raw === "object") return raw;
  try {
    const value = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

function toolPreview(name, argumentsText) {
  const args = parseArgs(argumentsText);
  if (name === "todo_write" && Array.isArray(args.todos)) {
    return `${args.todos.length} task${args.todos.length === 1 ? "" : "s"}`;
  }
  if (name === "shell") return args.command || "command";
  if (name === "grep") return [args.pattern, args.path].filter(Boolean).join("  ·  ") || "search";
  if (name === "glob") return [args.pattern, args.path].filter(Boolean).join("  ·  ") || "files";
  if (name === "webfetch") return args.url || "url";
  if (name === "list_dir") return args.path || ".";
  if (name === "read_file" || name === "write_file" || name === "edit_file") return args.path || "file";
  const values = Object.values(args).filter((value) => typeof value === "string" || typeof value === "number");
  return values.length ? String(values[0]) : "";
}

function copyText(text) {
  if (navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text).catch(() => fallbackCopy(text));
  }
  return Promise.resolve(fallbackCopy(text));
}

function fallbackCopy(text) {
  const area = document.createElement("textarea");
  area.value = text;
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  try {
    document.execCommand("copy");
  } catch {
    // ignore
  }
  area.remove();
}

async function api(path, options = {}) {
  const headers = { "X-Harness-Token": TOKEN };
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(path, {
    ...options,
    headers: { ...headers, ...(options.headers || {}) },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}

let confirmResolver = null;
let confirmRestoreFocus = null;

function confirmAction(options) {
  const title = options.title || "Confirm";
  const message = options.message || "";
  const confirmLabel = options.confirmLabel || "Confirm";
  if (confirmResolver) finishConfirm(false);
  els.confirmTitle.textContent = title;
  els.confirmMessage.textContent = message;
  els.confirmOk.textContent = confirmLabel;
  els.confirmLayer.hidden = false;
  confirmRestoreFocus = document.activeElement;
  setTimeout(() => els.confirmCancel.focus(), 30);
  return new Promise((resolve) => {
    confirmResolver = resolve;
  });
}

function finishConfirm(value) {
  if (!confirmResolver) return;
  const resolve = confirmResolver;
  confirmResolver = null;
  els.confirmLayer.hidden = true;
  if (confirmRestoreFocus && typeof confirmRestoreFocus.focus === "function") {
    confirmRestoreFocus.focus();
  }
  confirmRestoreFocus = null;
  resolve(value);
}

function showToast(message, kind = "info") {
  const toast = document.createElement("div");
  toast.className = `toast${kind === "error" ? " error" : ""}`;
  const title = kind === "error" ? "Something went wrong" : BRAND;
  toast.innerHTML = `<div class="toast-title">${escapeHtml(title)}</div><div>${escapeHtml(message)}</div>`;
  els.toasts.appendChild(toast);
  const timeout = kind === "error" ? 9000 : 4500;
  setTimeout(() => {
    toast.classList.add("leaving");
    setTimeout(() => toast.remove(), 180);
  }, timeout);
}

function sessionMarkdown() {
  const session = state.session;
  if (!session) return "";
  const messages = session.messages || [];
  const provider = session.provider || state.info?.provider || "";
  const model = session.model || state.info?.model || "";
  const cwd = session.cwd || state.info?.cwd || "";
  const results = new Map();
  for (const message of messages) {
    if (message.role === "tool") results.set(message.toolCallId, message);
  }
  const lines = [
    `# ${session.title || "New chat"}`,
    "",
    `- Workspace: \`${cwd}\``,
    `- Model: \`${provider}/${model}\``,
    `- Exported: ${new Date().toLocaleString()}`,
    "",
  ];
  for (const message of messages) {
    if (message.role === "user") {
      lines.push("## You", "", String(message.content || ""));
      if (Array.isArray(message.images) && message.images.length > 0) {
        lines.push("", `_${message.images.length} image${message.images.length === 1 ? "" : "s"} attached._`);
      }
      lines.push("");
      continue;
    }
    if (message.role !== "assistant") continue;
    lines.push(`## ${BRAND}`, "");
    if (message.content) lines.push(String(message.content), "");
    if (Array.isArray(message.toolCalls)) {
      for (const call of message.toolCalls) {
        const result = results.get(call.id);
        const stateText = result?.isError ? "failed" : "done";
        lines.push(
          `- Tool \`${call.name}\` (${stateText}): ${toolPreview(call.name, call.arguments) || "call"}`,
        );
      }
      lines.push("");
    }
  }
  return lines.join("\n").replace(/\n{4,}/g, "\n\n\n").trimEnd() + "\n";
}

function exportSessionMarkdown() {
  const markdown = sessionMarkdown();
  if (!markdown) {
    showToast("Start a chat before exporting.", "error");
    return;
  }
  const title = (state.session?.title || "ju6ix-chat")
    .replace(/[^a-z0-9._-]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  const stamp = new Date().toISOString().slice(0, 10);
  const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${title || "ju6ix-chat"}-${stamp}.md`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast("Chat exported as Markdown.");
}

function copyChatTranscript() {
  const markdown = sessionMarkdown();
  if (!markdown) {
    showToast("Start a chat before copying.", "error");
    return;
  }
  copyText(markdown);
  showToast("Chat copied as Markdown.");
}

function paletteIcon(path) {
  return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">${path}</svg>`;
}

const PALETTE_ICONS = {
  plus: paletteIcon('<path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>'),
  chat: paletteIcon('<path d="M5.5 6.5h13v9.5H10l-4 3v-3H5.5V6.5Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>'),
  gear: paletteIcon('<circle cx="12" cy="12" r="3.2" stroke="currentColor" stroke-width="1.5"/><path d="M19 13.2v-2.4l-1.8-.6a5.5 5.5 0 0 0-.6-1.4l.8-1.8-1.7-1.7-1.8.8a5.5 5.5 0 0 0-1.4-.6L12 3.7H9.6l-.6 1.8a5.5 5.5 0 0 0-1.4.6l-1.8-.8L4.1 7l.8 1.8a5.5 5.5 0 0 0-.6 1.4l-1.8.6v2.4l1.8.6c.14.5.34.96.6 1.4l-.8 1.8 1.7 1.7 1.8-.8c.44.26.9.46 1.4.6l.6 1.8H12l.6-1.8c.5-.14.96-.34 1.4-.6l1.8.8 1.7-1.7-.8-1.8c.26-.44.46-.9.6-1.4l1.8-.6Z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>'),
  moon: paletteIcon('<path d="M19.2 14.4A7.8 7.8 0 0 1 9.6 4.8 8 8 0 1 0 19.2 14.4Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>'),
  sun: paletteIcon('<circle cx="12" cy="12" r="4" stroke="currentColor" stroke-width="1.6"/><path d="M12 2.8v2M12 19.2v2M2.8 12h2M19.2 12h2M5.5 5.5l1.4 1.4M17.1 17.1l1.4 1.4M18.5 5.5l-1.4 1.4M6.9 17.1l-1.4 1.4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>'),
  folder: paletteIcon('<path d="M3.5 7.5A2.5 2.5 0 0 1 6 5h3l2 2h7a2.5 2.5 0 0 1 2.5 2.5v7A2.5 2.5 0 0 1 18 19H6a2.5 2.5 0 0 1-2.5-2.5v-9Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>'),
  shield: paletteIcon('<path d="M12 3.5 20 7v5.4c0 4.2-2.9 7.1-8 8.1-5.1-1-8-3.9-8-8.1V7l8-3.5Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="m8.5 12 2.4 2.4 4.6-5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>'),
  copy: paletteIcon('<rect x="8" y="8" width="12" height="12" rx="2" stroke="currentColor" stroke-width="1.5"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" stroke="currentColor" stroke-width="1.5"/>'),
  download: paletteIcon('<path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19h14" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>'),
  panel: paletteIcon('<rect x="3.5" y="4.5" width="17" height="15" rx="2.5" stroke="currentColor" stroke-width="1.5"/><path d="M14.5 4.5v15" stroke="currentColor" stroke-width="1.5"/>'),
  bolt: paletteIcon('<path d="m13.5 3.5-8 10h5l-1 7 8-10h-5l1-7Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>'),
  search: paletteIcon('<circle cx="10.5" cy="10.5" r="5.6" stroke="currentColor" stroke-width="1.6"/><path d="m15 15 4.5 4.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>'),
  power: paletteIcon('<path d="M12 3.5v8M7.2 6.3a7 7 0 1 0 9.6 0" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>'),
  model: paletteIcon('<path d="M12 3.5 20 7v5.4c0 4.2-2.9 7.1-8 8.1-5.1-1-8-3.9-8-8.1V7l8-3.5Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>'),
  clock: paletteIcon('<circle cx="12" cy="12" r="8.2" stroke="currentColor" stroke-width="1.5"/><path d="M12 7.5V12l3 2" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>'),
};

function paletteCommandItems() {
  const effort = effortMeta(state.info?.effort);
  const dark = document.documentElement.dataset.theme === "dark";
  const items = [
    {
      group: "Actions",
      label: "New chat",
      hint: "Ctrl ⇧ K",
      keywords: "new chat create session",
      icon: PALETTE_ICONS.plus,
      run: () => newChat(),
    },
    {
      group: "Actions",
      label: "Search chats",
      hint: "Ctrl F",
      keywords: "search find chats sidebar",
      icon: PALETTE_ICONS.search,
      run: () => {
        els.app.classList.remove("sidebar-collapsed");
        localStorage.setItem("harness.sidebar", "open");
        setTimeout(() => els.sessionSearch?.focus(), 40);
      },
    },
    {
      group: "Actions",
      label: state.inspectorOpen ? "Close inspector" : "Open inspector",
      hint: "Ctrl ⇧ I",
      keywords: "inspector panel details session",
      icon: PALETTE_ICONS.panel,
      run: () => setInspectorOpen(!state.inspectorOpen),
    },
    {
      group: "Actions",
      label: dark ? "Switch to light theme" : "Switch to dark theme",
      hint: "Appearance",
      keywords: "theme dark light appearance",
      icon: dark ? PALETTE_ICONS.sun : PALETTE_ICONS.moon,
      run: () => applyTheme(dark ? "light" : "dark"),
    },
    {
      group: "Actions",
      label: state.info?.autoApprove ? "Disable auto-approve" : "Enable auto-approve",
      hint: state.info?.autoApprove ? "Currently on" : "Currently off",
      keywords: "auto approve permission yolo safety",
      icon: PALETTE_ICONS.shield,
      run: () => void toggleAutoApprove(),
    },
    {
      group: "Actions",
      label: "Change workspace",
      hint: shortPath(state.session?.cwd || state.info?.cwd || ""),
      keywords: "workspace folder directory cwd",
      icon: PALETTE_ICONS.folder,
      run: () => void chooseWorkspace(),
    },
    {
      group: "Actions",
      label: "Open settings",
      hint: "Ctrl ,",
      keywords: "settings preferences provider api key configuration",
      icon: PALETTE_ICONS.gear,
      run: () => openSettings(),
    },
    {
      group: "Actions",
      label: "Copy chat as Markdown",
      hint: "Transcript",
      keywords: "copy transcript export clipboard",
      icon: PALETTE_ICONS.copy,
      run: () => copyChatTranscript(),
    },
    {
      group: "Actions",
      label: "Export chat as Markdown",
      hint: "Save .md",
      keywords: "export download transcript markdown file",
      icon: PALETTE_ICONS.download,
      run: () => exportSessionMarkdown(),
    },
    {
      group: "Actions",
      label: "Scroll to latest",
      hint: "Bottom of chat",
      keywords: "scroll bottom latest jump",
      icon: PALETTE_ICONS.clock,
      run: () => scrollToBottom(),
    },
    {
      group: "Actions",
      label: `Quit ${BRAND}`,
      hint: "Stop local server",
      keywords: "quit exit shutdown close",
      icon: PALETTE_ICONS.power,
      run: () => void quitHarness(),
    },
  ];
  for (const option of EFFORT_OPTIONS) {
    const selected = option.level === (state.info?.effort || "medium");
    items.push({
      group: "Effort",
      label: `Effort: ${option.label}`,
      hint: selected ? `Current · ${effort.label}` : option.description,
      keywords: `effort reasoning depth ${option.level}`,
      icon: PALETTE_ICONS.bolt,
      run: () => void setEffort(option.level),
    });
  }
  return items;
}

function paletteChatItems() {
  return state.sessions.slice(0, 60).map((session) => ({
    group: "Chats",
    label: session.title || "Untitled chat",
    hint: `${session.model || "unknown model"} · ${relativeTime(session.updatedAt)}`,
    keywords: `${session.title || ""} ${session.model || ""} ${session.cwd || ""}`,
    icon: PALETTE_ICONS.chat,
    run: () => void openSession(session.id, { scroll: true }),
  }));
}

function paletteModelItems() {
  const current = currentProviderModel();
  return state.models.map((option) => {
    const selected = option.provider === current.provider && option.model === current.model;
    return {
      group: "Models",
      label: selected ? `${option.label} · current` : option.label,
      hint: option.provider,
      keywords: `${option.label} ${option.model} ${option.provider} model`,
      icon: PALETTE_ICONS.model,
      run: () => void chooseModel(option.provider, option.model),
    };
  });
}

function matchesPaletteQuery(item, terms) {
  if (terms.length === 0) return true;
  const haystack = `${item.label} ${item.hint || ""} ${item.keywords || ""}`.toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

function filteredPaletteItems() {
  const query = state.paletteQuery.trim().toLowerCase();
  const terms = query.split(/\s+/).filter(Boolean);
  const commands = paletteCommandItems();
  const chats = paletteChatItems();
  const models = paletteModelItems();
  let items;
  if (terms.length === 0) {
    items = [...commands, ...chats.slice(0, 5), ...models.slice(0, 4)];
  } else {
    items = [...commands, ...chats, ...models].filter((item) => matchesPaletteQuery(item, terms));
    const scored = items.map((item) => {
      const label = item.label.toLowerCase();
      let score = 0;
      if (label.startsWith(query)) score += 4;
      else if (label.includes(query)) score += 2;
      if (terms.every((term) => label.includes(term))) score += 1;
      return { item, score };
    });
    scored.sort((a, b) => b.score - a.score);
    items = scored.map((entry) => entry.item);
  }
  return items.slice(0, 40);
}

function renderPalette() {
  if (els.paletteLayer.hidden) return;
  const items = filteredPaletteItems();
  state.paletteItems = items;
  if (state.paletteIndex >= items.length) {
    state.paletteIndex = Math.max(0, items.length - 1);
  }
  if (items.length === 0) {
    els.paletteResults.innerHTML =
      '<div class="palette-empty"><strong>No matches</strong><span>Try a different command, chat title, or model.</span></div>';
    return;
  }
  const groups = new Map();
  items.forEach((item, index) => {
    if (!groups.has(item.group)) groups.set(item.group, []);
    groups.get(item.group).push({ item, index });
  });
  const blocks = [];
  for (const [group, entries] of groups) {
    blocks.push(`<div class="palette-group-label">${escapeHtml(group)}</div>`);
    for (const { item, index } of entries) {
      const selected = index === state.paletteIndex;
      blocks.push(
        `<button class="palette-item${selected ? " selected" : ""}" type="button" data-palette-index="${index}">
          <span class="palette-item-icon">${item.icon || PALETTE_ICONS.bolt}</span>
          <span class="palette-item-copy"><span class="palette-item-label">${escapeHtml(item.label)}</span><span class="palette-item-hint">${escapeHtml(item.hint || "")}</span></span>
          ${selected ? '<span class="palette-item-enter">↵</span>' : ""}
        </button>`,
      );
    }
  }
  els.paletteResults.innerHTML = blocks.join("");
  const selected = els.paletteResults.querySelector(".palette-item.selected");
  selected?.scrollIntoView({ block: "nearest" });
}

function openPalette() {
  closeModelMenu();
  closeAgentsMenu();
  closeEffortMenu();
  closeMobileSidebar();
  els.paletteLayer.hidden = false;
  els.paletteInput.value = "";
  state.paletteQuery = "";
  state.paletteIndex = 0;
  renderPalette();
  setTimeout(() => els.paletteInput.focus(), 20);
}

function closePalette() {
  if (els.paletteLayer.hidden) return;
  els.paletteLayer.hidden = true;
}

function movePalette(delta) {
  if (!state.paletteItems.length) return;
  const count = state.paletteItems.length;
  state.paletteIndex = (state.paletteIndex + delta + count) % count;
  renderPalette();
}

function runPaletteSelection() {
  const item = state.paletteItems[state.paletteIndex];
  if (!item) return;
  closePalette();
  item.run();
}

function setInspectorOpen(open, options = {}) {
  const { persist = true } = options;
  state.inspectorOpen = Boolean(open);
  if (els.inspector) els.inspector.hidden = !state.inspectorOpen;
  if (els.inspectorScrim) els.inspectorScrim.hidden = !state.inspectorOpen;
  els.app.classList.toggle("inspector-open", state.inspectorOpen);
  updateInspectorButton();
  if (persist) {
    localStorage.setItem("harness.inspector", state.inspectorOpen ? "open" : "closed");
  }
  if (state.inspectorOpen) renderInspector();
}

function initInspector() {
  const saved = localStorage.getItem("harness.inspector");
  const open = saved ? saved === "open" : window.innerWidth >= 1280;
  setInspectorOpen(open, { persist: false });
}

function inspectorActivityEntries() {
  const messages = state.session?.messages || [];
  const results = new Map();
  for (const message of messages) {
    if (message.role === "tool") results.set(message.toolCallId, message);
  }
  const entries = [];
  for (const message of messages) {
    if (message.role !== "assistant" || !Array.isArray(message.toolCalls)) continue;
    for (const call of message.toolCalls) {
      const result = results.get(call.id);
      entries.push({
        name: call.name,
        preview: toolPreview(call.name, call.arguments),
        status: result?.isError ? "error" : "ok",
      });
    }
  }
  for (const block of state.live?.blocks || []) {
    if (block.type !== "tool") continue;
    entries.push({
      name: block.name,
      preview: block.preview || "",
      status: block.status || "ok",
    });
  }
  return entries.slice(-6).reverse();
}

function renderInspector() {
  if (!state.inspectorOpen || !els.inspectTitle) return;
  const session = state.session;
  const current = currentProviderModel();
  const cwd = session?.cwd || state.info?.cwd || "";
  const todos = Array.isArray(session?.todos) ? session.todos : [];
  const contextWindow =
    state.info?.providers?.[current.provider]?.contextWindow || state.info?.contextWindow || 0;
  const tokens = currentSessionTokens();
  const pct = contextWindow > 0 ? Math.min(100, Math.round((tokens / contextWindow) * 100)) : 0;

  els.inspectTitle.textContent = session?.title || "New chat";
  els.inspectSessionId.textContent = session?.id
    ? `${session.id.slice(0, 8)}…${session.id.slice(-4)}`
    : "Not started";
  els.inspectSessionId.title = session?.id || "";
  els.inspectStatus.textContent = state.busy
    ? state.live?.status || "Working"
    : state.lastError
      ? "Attention needed"
      : "Ready";
  els.inspectStatus.classList.toggle("busy", Boolean(state.busy));
  els.inspectStatus.classList.toggle("error", Boolean(state.lastError) && !state.busy);
  els.inspectProvider.textContent = current.provider || "—";
  els.inspectEffort.textContent = effortMeta(state.info?.effort).label;
  els.inspectWorkspace.textContent = cwd || "No workspace selected";
  els.inspectWorkspace.title = cwd;
  els.inspectAccess.textContent = accessSummary();
  els.inspectAccess.classList.toggle("warning", Boolean(state.info?.allowEntirePc));
  els.inspectTokens.textContent = formatTokens(tokens);
  els.inspectWindow.textContent = contextWindow > 0 ? formatTokens(contextWindow) : "Unknown";
  els.inspectTokensPct.textContent = `${pct}%`;
  els.inspectTokenBar.style.width = `${pct}%`;
  els.inspectTokenBar.classList.toggle("hot", pct >= 80);

  els.inspectPlanCount.textContent = String(todos.length);
  els.inspectPlan.innerHTML = todos.length
    ? todos
        .map((todo) => {
          const status = ["completed", "in_progress", "pending"].includes(todo.status)
            ? todo.status
            : "pending";
          return `<div class="inspect-task ${status}"><span class="inspect-task-check"></span><span>${escapeHtml(todo.content)}</span></div>`;
        })
        .join("")
    : '<div class="inspect-empty">No plan yet.</div>';

  const agents = state.agents.slice(-5).reverse();
  els.inspectAgentCount.textContent = String(state.agents.length);
  els.inspectAgents.innerHTML = agents.length
    ? agents
        .map((agent) => {
          const duration = agentDuration(agent);
          return `<div class="inspect-agent">
            <span class="inspect-agent-dot" data-state="${escapeHtml(agent.status || "pending")}"></span>
            <div class="inspect-agent-copy"><strong>${escapeHtml(agent.label)}</strong><span>${escapeHtml(agent.status || "pending")}${duration ? ` · ${escapeHtml(duration)}` : ""}</span></div>
          </div>`;
        })
        .join("")
    : '<div class="inspect-empty">None deployed.</div>';

  const activity = inspectorActivityEntries();
  els.inspectActivity.innerHTML = activity.length
    ? activity
        .map(
          (entry) => `<div class="inspect-tool" data-status="${escapeHtml(entry.status)}">
            <span class="inspect-tool-icon">${toolIcon(entry.name)}</span>
            <span class="inspect-tool-copy"><strong>${escapeHtml(entry.name)}</strong><span>${escapeHtml(truncate(entry.preview || "call", 56))}</span></span>
          </div>`,
        )
        .join("")
    : '<div class="inspect-empty">No tool calls yet.</div>';
}

function isNearBottom() {
  const area = els.scrollArea;
  return area.scrollHeight - area.scrollTop - area.clientHeight < 100;
}

function scrollToBottom() {
  requestAnimationFrame(() => {
    els.scrollArea.scrollTop = els.scrollArea.scrollHeight;
    updateScrollButton();
  });
}

function resizeInput() {
  els.input.style.height = "auto";
  els.input.style.height = `${Math.min(200, els.input.scrollHeight)}px`;
}

const BRAND_ICON = '<img class="brand-icon" src="/brand-icon.png" alt="">';
const SUN_SVG =
  '<svg viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="4" stroke="currentColor" stroke-width="1.6"/><path d="M12 2.8v2M12 19.2v2M2.8 12h2M19.2 12h2M5.5 5.5l1.4 1.4M17.1 17.1l1.4 1.4M18.5 5.5l-1.4 1.4M6.9 17.1l-1.4 1.4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
const MOON_SVG =
  '<svg viewBox="0 0 24 24" fill="none"><path d="M19.2 14.4A7.8 7.8 0 0 1 9.6 4.8 8 8 0 1 0 19.2 14.4Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>';

function initialTheme() {
  const saved = localStorage.getItem("harness.theme");
  if (saved === "light" || saved === "dark") return saved;
  return window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  localStorage.setItem("harness.theme", theme);
  els.themeButton.innerHTML = theme === "dark" ? SUN_SVG : MOON_SVG;
  els.themeButton.title = theme === "dark" ? "Use light theme" : "Use dark theme";
}

function currentProviderModel() {
  if (state.session) {
    return { provider: state.session.provider, model: state.session.model };
  }
  if (state.info) {
    return { provider: state.info.provider, model: state.info.model };
  }
  return { provider: "", model: "" };
}

function providerHasKey(provider) {
  if (provider === "ollama" || provider === "gpt2") return true;
  return Boolean(state.info?.providers?.[provider]?.apiKeySet);
}

function currentModelOption() {
  const current = currentProviderModel();
  return state.models.find(
    (option) => option.provider === current.provider && option.model === current.model,
  );
}

function currentModelSupportsImages() {
  return currentModelOption()?.supportsImages;
}

function textOnlyModelMessage() {
  const current = currentProviderModel();
  const label = current.model || "This model";
  const candidate =
    state.models.find(
      (option) =>
        option.provider === current.provider &&
        option.model !== current.model &&
        option.supportsImages === true,
    ) || state.models.find((option) => option.supportsImages === true);
  const suggestion = candidate ? ` Try ${candidate.model}.` : "";
  return `${label} accepts text only. Switch to a vision-capable model to attach images.${suggestion}`;
}

function paintChrome() {
  const current = currentProviderModel();
  const sessionCwd = state.session?.cwd || state.info?.cwd || "";
  const title = state.session?.title || "New chat";

  els.topbarTitle.textContent = title;
  els.topbarTitle.title = title;
  document.title = title === "New chat" ? BRAND : `${title} · ${BRAND}`;
  els.modelLabel.textContent = current.model || "Select model";
  els.modelButton.title = `${current.provider}/${current.model}${providerHasKey(current.provider) ? "" : " — API key missing"}`;
  els.modelStatus.classList.toggle("offline", Boolean(current.provider) && !providerHasKey(current.provider));
  els.input.placeholder = current.model ? `Ask ${current.model} anything…` : "Ask anything…";
  const effort = effortMeta(state.info?.effort);
  els.effortLabel.textContent = effort.label;
  els.effortButton.title = `Effort: ${effort.label}`;
  const autoApprove = Boolean(state.info?.autoApprove);
  els.autoApproveButton.classList.toggle("on", autoApprove);
  els.autoApproveButton.setAttribute("aria-pressed", autoApprove ? "true" : "false");
  els.autoApproveButton.title = autoApprove
    ? "Auto-approve all calls: on"
    : "Auto-approve all calls: off";

  const activeAgents = state.agents.filter((agent) => agent.status === "running").length;
  if (activeAgents > 0) {
    els.agentsButton.hidden = false;
    els.agentsButton.dataset.state = "active";
    els.agentsLabel.textContent = `${activeAgents} active`;
    els.agentsButton.title = `${activeAgents} subagent${activeAgents === 1 ? "" : "s"} running`;
  } else if (state.agents.length > 0) {
    els.agentsButton.hidden = false;
    els.agentsButton.dataset.state = "done";
    els.agentsLabel.textContent = `${state.agents.length} done`;
    els.agentsButton.title = "View subagent results";
  } else {
    els.agentsButton.hidden = true;
    els.agentsLabel.textContent = "0 active";
    delete els.agentsButton.dataset.state;
  }

  els.workspaceLabel.textContent = shortPath(sessionCwd || "Workspace");
  els.workspaceLabel.title = sessionCwd;
  els.workspaceButton.title = sessionCwd;
  els.composerCwd.textContent = shortPath(sessionCwd || "Workspace");
  els.composerWorkspace.title = sessionCwd;
  els.welcomeCwd.textContent = sessionCwd || "your home folder";
  if (els.topbarContext) {
    els.topbarContext.textContent = `${current.provider || "local"} · ${workspaceName(sessionCwd)}`;
  }
  if (els.sessionPulse) {
    els.sessionPulse.dataset.state = state.busy ? "busy" : state.lastError ? "error" : "idle";
  }
  els.app.classList.toggle("is-busy", Boolean(state.busy));
  if (els.composerModel) {
    els.composerModel.textContent = current.model || "Select model";
    els.composerModel.title = `${current.provider || "provider"}/${current.model || "model"}`;
  }
  if (els.welcomeModel) {
    els.welcomeModel.textContent = current.model || "Select model";
    els.welcomeProvider.textContent = `${current.provider || "local"} · ${effort.label} effort`;
    els.welcomeAccess.textContent = accessSummary();
    els.welcomeAccessHint.textContent = state.info?.autoApprove
      ? "Auto-approve is on"
      : "Approval required";
  }
  if (state.info) {
    els.sidebarVersion.textContent = `v${state.info.version}`;
    if (els.welcomeVersion) els.welcomeVersion.textContent = `${BRAND} · v${state.info.version}`;
  }

  els.stopButton.hidden = !state.busy;
  els.sendButton.hidden = state.busy;
  updateSendButton();

  updateTokenBadge();
  updateInspectorButton();
  renderInspector();
  if (!els.modelMenu.hidden) renderModelMenu();
  if (!els.agentsMenu.hidden) renderAgentsMenu();
  if (!els.effortMenu.hidden) renderEffortMenu();
}

function renderSessions() {
  if (!els.sessionList) return;
  const filter = state.sessionFilter.trim().toLowerCase();
  const matches = state.sessions.filter((session) => {
    if (!filter) return true;
    const haystack = `${session.title || ""} ${session.model || ""} ${session.provider || ""} ${session.cwd || ""}`.toLowerCase();
    return filter.split(/\s+/).every((term) => haystack.includes(term));
  });
  if (els.sessionCount) {
    els.sessionCount.textContent = state.sessions.length
      ? filter
        ? `${matches.length}/${state.sessions.length}`
        : String(state.sessions.length)
      : "";
  }
  if (!state.sessions.length) {
    els.sessionList.innerHTML = '<div class="session-empty">No chats yet. Start a conversation below.</div>';
    return;
  }
  if (!matches.length) {
    els.sessionList.innerHTML = `<div class="session-empty">No chats match “${escapeHtml(state.sessionFilter.trim())}”.<button class="session-clear-search" type="button" data-clear-search>Clear search</button></div>`;
    return;
  }

  const currentId = state.session?.id;
  const row = (session) => {
    const title = escapeHtml(session.title || "Untitled chat");
    const model = escapeHtml(truncate(session.model || "no model", 28));
    const active = session.active ? '<span class="session-live" title="Generating"></span>' : "";
    const pinned = state.pinned.has(session.id);
    const deleteButton = session.active
      ? ""
      : `<button class="session-action session-delete" type="button" data-delete-session="${escapeHtml(session.id)}" title="Delete chat" aria-label="Delete chat">
            <svg viewBox="0 0 24 24" fill="none"><path d="M5 7h14M9.5 7V5h5v2M7.5 7l.7 12h7.6l.7-12M10 10.5v5M14 10.5v5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </button>`;
    return `<div class="session-row${session.id === currentId ? " active" : ""}${pinned ? " pinned" : ""}">
      <button class="session-item" type="button" data-session-id="${escapeHtml(session.id)}" title="${escapeHtml(session.cwd || "")}">
        <span class="session-icon"><svg viewBox="0 0 24 24" fill="none"><path d="M5.5 6.5h13v9.5H10l-4 3v-3H5.5V6.5Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg></span>
        <span class="session-main"><span class="session-title">${title}</span><span class="session-meta"><span class="session-model">${model}</span><span class="session-meta-dot">·</span>${escapeHtml(relativeTime(session.updatedAt))}</span></span>
        ${active}
      </button>
      <div class="session-actions">
        <button class="session-action session-pin${pinned ? " active" : ""}" type="button" data-pin-session="${escapeHtml(session.id)}" title="${pinned ? "Unpin chat" : "Pin chat"}" aria-label="${pinned ? "Unpin chat" : "Pin chat"}" aria-pressed="${pinned ? "true" : "false"}">
          <svg viewBox="0 0 24 24" fill="none"><path d="M9 3.8h6l-1 4.7 3.2 3.1v1.1H6.8v-1.1L10 8.5 9 3.8Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M12 12.7V20" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
        </button>
        ${deleteButton}
      </div>
    </div>`;
  };

  const pinned = matches.filter((session) => state.pinned.has(session.id));
  const rest = matches.filter((session) => !state.pinned.has(session.id));
  const groups = new Map([
    ["Today", []],
    ["Yesterday", []],
    ["Previous 7 days", []],
    ["Older", []],
  ]);
  for (const session of rest) {
    const group = sessionGroup(session.updatedAt);
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(session);
  }

  const blocks = [];
  if (pinned.length) {
    blocks.push(`<div class="session-group"><div class="session-group-head"><span>Pinned</span><span>${pinned.length}</span></div>${pinned.map(row).join("")}</div>`);
  }
  for (const [group, sessions] of groups) {
    if (!sessions.length) continue;
    blocks.push(`<div class="session-group"><div class="session-group-head"><span>${escapeHtml(group)}</span><span>${sessions.length}</span></div>${sessions.map(row).join("")}</div>`);
  }
  els.sessionList.innerHTML = blocks.join("");
}

function toolCard(block) {
  const status = block.status || "ok";
  const isError = status === "error";
  const summary = block.summary || (isError ? "failed" : status === "running" ? "running" : "done");
  const duration =
    typeof block.durationMs === "number" && block.durationMs > 0
      ? ` · ${block.durationMs < 1000 ? `${block.durationMs}ms` : `${(block.durationMs / 1000).toFixed(1)}s`}`
      : "";
  const resultText =
    status === "running"
      ? '<span class="tool-spinner"></span>'
      : isError
        ? "error"
        : `${escapeHtml(truncate(summary, 48))}${escapeHtml(duration)}`;
  const body = block.display
    ? `<div class="tool-body"><div class="tool-body-inner">${escapeHtml(truncate(block.display, 9000))}</div></div>`
    : "";
  return `<details class="tool-card" data-status="${escapeHtml(status)}"${isError ? " open" : ""}>
    <summary>
      <span class="tool-icon">${toolIcon(block.name)}</span>
      <span class="tool-name">${escapeHtml(block.name)}</span>
      <span class="tool-preview" title="${escapeHtml(block.preview || "")}">${escapeHtml(truncate(block.preview || "", 140))}</span>
      <span class="tool-result">${resultText}</span>
    </summary>
    ${body}
  </details>`;
}

function approvalCard(block) {
  const decision = block.decision;
  const destructive = Boolean(block.destructive);
  const resolved =
    decision === "deny"
      ? "Denied"
      : decision === "always"
        ? "Allowed for this run"
        : decision === "once"
          ? "Allowed once"
          : "";
  const warning = destructive
    ? `<div class="approval-warning">
        <svg viewBox="0 0 24 24" fill="none"><path d="M12 3.5 20 7v5.4c0 4.2-2.9 7.1-8 8.1-5.1-1-8-3.9-8-8.1V7l8-3.5Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M12 8v5M12 16.5h.01" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>
        <span>This action is destructive${block.reason ? `: ${escapeHtml(block.reason)}` : "."} Type <code>yes</code> to unlock approval.</span>
      </div>`
    : "";
  const confirmation = destructive
    ? `<label class="approval-confirm">
        <span>Type <code>yes</code> to confirm</span>
        <input class="approval-confirm-input" type="text" data-approval-confirm autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="yes" aria-label="Type yes to confirm this destructive action" />
      </label>`
    : "";
  const disabled = destructive ? " disabled" : "";
  return `<div class="approval-card${destructive ? " destructive" : ""}" data-request-id="${escapeHtml(block.requestId)}">
    <div class="approval-head">
      <svg viewBox="0 0 24 24" fill="none"><path d="M12 3.5 20 7v5.4c0 4.2-2.9 7.1-8 8.1-5.1-1-8-3.9-8-8.1V7l8-3.5Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M12 8v5M12 16.5h.01" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>
      Permission requested <code>${escapeHtml(block.tool)}</code>
    </div>
    <pre class="approval-preview">${escapeHtml(block.details || block.preview || "")}</pre>
    ${warning}
    ${
      resolved
        ? `<div class="approval-resolved">${escapeHtml(resolved)}</div>`
        : `${confirmation}<div class="approval-actions">
            <button class="danger-button" type="button" data-approval="deny" data-request-id="${escapeHtml(block.requestId)}">Deny</button>
            <button class="secondary-button" type="button" data-approval="always" data-request-id="${escapeHtml(block.requestId)}"${disabled}>Always allow</button>
            <button class="primary-button" type="button" data-approval="once" data-request-id="${escapeHtml(block.requestId)}"${disabled}>Allow once</button>
          </div>`
    }
  </div>`;
}

function reasoningCard(text) {
  if (!text?.trim()) return "";
  return `<details class="reasoning-card"><summary>Thought process</summary><div class="reasoning-text">${escapeHtml(text)}</div></details>`;
}

function planCard(todos) {
  if (!Array.isArray(todos) || todos.length === 0) return "";
  const items = todos
    .map((todo) => {
      const status = todo.status || "pending";
      return `<div class="plan-item ${escapeHtml(status)}"><span class="plan-check">${status === "completed" ? "✓" : ""}</span><span>${escapeHtml(todo.content)}</span></div>`;
    })
    .join("");
  return `<div class="plan-card"><div class="plan-title">Plan</div><div class="plan-list">${items}</div></div>`;
}

function assistantRow(content) {
  return `<div class="msg msg-assistant"><div class="assistant-avatar">${BRAND_ICON}</div><div class="assistant-body">${content}<div class="msg-actions"><button class="msg-action" type="button" data-copy-message title="Copy response" aria-label="Copy response"><svg viewBox="0 0 24 24" fill="none"><rect x="8" y="8" width="12" height="12" rx="2" stroke="currentColor" stroke-width="1.5"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" stroke="currentColor" stroke-width="1.5"/></svg><span>Copy</span></button></div></div></div>`;
}

function userRow(content, images) {
  const text = content ? `<div class="user-text">${escapeHtml(content)}</div>` : "";
  const attached = Array.isArray(images) && images.length > 0
    ? `<div class="bubble-images">${images
        .map(
          (image) =>
            `<img src="data:${escapeHtml(image.mimeType)};base64,${image.data}" alt="${escapeHtml(image.name || "Attached image")}">`,
        )
        .join("")}</div>`
    : "";
  return `<div class="msg msg-user"><div class="user-bubble">${text}${attached}</div></div>`;
}

function visibleMessages(messages) {
  if (state.busy && state.live) {
    let lastUser = -1;
    for (let index = 0; index < messages.length; index++) {
      if (messages[index].role === "user") lastUser = index;
    }
    if (lastUser >= 0) return messages.slice(0, lastUser + 1);
  }
  return messages;
}

function renderPersistedMessages(messages) {
  const toolResults = new Map();
  for (const message of messages) {
    if (message.role === "tool") toolResults.set(message.toolCallId, message);
  }

  const parts = [];
  for (const message of messages) {
    if (message.role === "user") {
      parts.push(userRow(message.content || "", message.images));
      continue;
    }
    if (message.role !== "assistant") continue;

    const content = [];
    if (message.content) {
      content.push(`<div class="markdown">${renderMarkdown(message.content)}</div>`);
    }
    if (Array.isArray(message.toolCalls) && message.toolCalls.length > 0) {
      content.push('<div class="tool-stack">');
      for (const call of message.toolCalls) {
        const result = toolResults.get(call.id);
        content.push(
          toolCard({
            name: call.name,
            preview: toolPreview(call.name, call.arguments),
            status: result?.isError ? "error" : "ok",
            summary: result?.isError ? "failed" : "done",
            display: result?.content || "",
          }),
        );
      }
      content.push("</div>");
    }
    if (content.length > 0) parts.push(assistantRow(content.join("")));
  }
  return parts.join("");
}

function renderLive() {
  if (!state.live) return "";
  const blocks = state.live.blocks || [];
  const content = [];

  if (state.live.reasoning) content.push(reasoningCard(state.live.reasoning));

  blocks.forEach((block, index) => {
    if (block.type === "text") {
      const streamingCursor = state.busy && index === blocks.length - 1 ? '<span class="stream-cursor"></span>' : "";
      content.push(`<div class="markdown">${renderMarkdown(block.text || "")}${streamingCursor}</div>`);
    } else if (block.type === "tool") {
      content.push(toolCard(block));
    } else if (block.type === "approval") {
      content.push(approvalCard(block));
    }
  });

  if (state.live.error) {
    content.push(`<div class="error-note">${escapeHtml(state.live.error)}</div>`);
  }

  const last = blocks[blocks.length - 1];
  const showStatus = state.busy && (!last || (last.type !== "text" && last.type !== "approval"));
  if (showStatus) {
    const label = state.live.status || "Working";
    content.push(
      `<div class="thinking-status">${escapeHtml(label)}<span class="thinking-dots"><i></i><i></i><i></i></span></div>`,
    );
  }

  if (!content.length && state.busy) {
    content.push('<div class="thinking-status">Thinking<span class="thinking-dots"><i></i><i></i><i></i></span></div>');
  }

  return assistantRow(content.join(""));
}

function renderThread(options = {}) {
  const session = state.session;
  const messages = session?.messages || [];
  const shown = visibleMessages(messages);
  const parts = [];

  if (state.live) {
    parts.push(renderPersistedMessages(shown));
    parts.push(renderLive());
  } else if (session) {
    parts.push(renderPersistedMessages(shown));
  }

  if (session?.todos?.length) parts.push(planCard(session.todos));
  if (state.lastError && !state.live?.error) {
    parts.push(`<div class="error-note">${escapeHtml(state.lastError)}</div>`);
  }

  const hasConversation = Boolean(state.live) || messages.length > 0;
  els.welcome.hidden = hasConversation;
  els.thread.innerHTML = hasConversation ? parts.join("") : "";

  if (options.scroll === "bottom") scrollToBottom();
  else updateScrollButton();
}

function scheduleRender() {
  if (state.renderTimer) return;
  state.renderTimer = setTimeout(() => {
    state.renderTimer = 0;
    const stick = isNearBottom();
    paintChrome();
    renderThread();
    if (stick) scrollToBottom();
  }, 45);
}

function renderAll(options = {}) {
  paintChrome();
  renderSessions();
  renderThread({ scroll: options.scroll });
}

function renderModelMenu() {
  const current = currentProviderModel();
  const groups = new Map();
  for (const model of state.models) {
    if (!groups.has(model.group)) groups.set(model.group, []);
    groups.get(model.group).push(model);
  }
  const blocks = [];
  for (const [group, models] of groups) {
    blocks.push(`<div class="model-group-label">${escapeHtml(group)}</div>`);
    for (const option of models) {
      const selected = option.provider === current.provider && option.model === current.model;
      blocks.push(
        `<button class="model-option${selected ? " selected" : ""}" type="button" data-provider="${escapeHtml(option.provider)}" data-model="${escapeHtml(option.model)}">
          <span>${escapeHtml(option.label)}</span>
          ${option.supportsImages === false ? '<span class="model-capability-tag">Text only</span>' : ""}
          <span class="provider-tag">${escapeHtml(option.provider)}</span>
          ${selected ? '<svg class="model-option-check" viewBox="0 0 24 24" fill="none"><path d="m5 12.5 4.2 4L19 7" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>' : ""}
        </button>`,
      );
    }
  }
  blocks.push(
    '<div class="model-menu-foot"><button class="model-menu-action" type="button" data-open-settings><svg viewBox="0 0 24 24" fill="none"><path d="M12 15.25A3.25 3.25 0 1 0 12 8.75a3.25 3.25 0 0 0 0 6.5Z" stroke="currentColor" stroke-width="1.6"/><path d="M19 13.2v-2.4l-1.8-.6a5.5 5.5 0 0 0-.6-1.4l.8-1.8-1.7-1.7-1.8.8a5.5 5.5 0 0 0-1.4-.6L12 3.7H9.6l-.6 1.8a5.5 5.5 0 0 0-1.4.6l-1.8-.8L4.1 7l.8 1.8a5.5 5.5 0 0 0-.6 1.4l-1.8.6v2.4l1.8.6c.14.5.34.96.6 1.4l-.8 1.8 1.7 1.7 1.8-.8c.44.26.9.46 1.4.6l.6 1.8H12l.6-1.8c.5-.14.96-.34 1.4-.6l1.8.8 1.7-1.7-.8-1.8c.26-.44.46-.9.6-1.4l1.8-.6Z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"/></svg> Configure providers</button></div>',
  );
  els.modelMenu.innerHTML = blocks.join("");
}

const EFFORT_OPTIONS = [
  { level: "low", label: "Low", description: "Fast, minimal exploration" },
  { level: "medium", label: "Medium", description: "Balanced depth and speed" },
  { level: "high", label: "High", description: "Thorough exploration and verification" },
  { level: "max", label: "Max", description: "Exhaustive work with the largest step budget" },
];

function effortMeta(level) {
  return EFFORT_OPTIONS.find((option) => option.level === level) ?? EFFORT_OPTIONS[1];
}

function renderEffortMenu() {
  const current = state.info?.effort || "medium";
  const options = EFFORT_OPTIONS.map((option) => {
    const selected = option.level === current;
    return `<button class="effort-option${selected ? " selected" : ""}" type="button" data-effort="${option.level}">
      <span class="effort-option-head">${escapeHtml(option.label)}${selected ? '<svg class="model-option-check" viewBox="0 0 24 24" fill="none"><path d="m5 12.5 4.2 4L19 7" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>' : ""}</span>
      <span class="effort-option-desc">${escapeHtml(option.description)}</span>
    </button>`;
  }).join("");
  els.effortMenu.innerHTML = `<div class="model-group-label">Effort</div>${options}<div class="effort-menu-foot">Higher effort gives the agent more steps and asks for deeper verification.</div>`;
}

function openEffortMenu() {
  closeModelMenu();
  closeAgentsMenu();
  els.effortMenu.hidden = false;
  els.effortButton.setAttribute("aria-expanded", "true");
  renderEffortMenu();
}

function closeEffortMenu() {
  els.effortMenu.hidden = true;
  els.effortButton.setAttribute("aria-expanded", "false");
}

function toggleEffortMenu() {
  if (els.effortMenu.hidden) openEffortMenu();
  else closeEffortMenu();
}

async function toggleAutoApprove() {
  if (!state.info) return;
  const next = !state.info.autoApprove;
  if (next) {
    const confirmed = await confirmAction({
      title: "Enable auto-approve?",
      message:
        "All tool calls that need permission will run without asking. File writes and shell commands can change or run anything your user account can access.",
      confirmLabel: "Enable",
    });
    if (!confirmed) return;
  }
  const wasBusy = state.busy;
  try {
    const data = await api("/api/settings", {
      method: "PUT",
      body: { autoApprove: next },
    });
    state.info = data.state;
    paintChrome();
    showToast(
      next
        ? `Auto-approve ON${wasBusy ? " for the next message" : ""} — all tool approvals will be skipped.`
        : "Auto-approve OFF — tool calls require approval again.",
      next ? "error" : "info",
    );
  } catch (error) {
    showToast(error.message, "error");
  }
}

async function setEffort(level) {
  if (!state.info || !EFFORT_OPTIONS.some((option) => option.level === level)) return;
  const wasBusy = state.busy;
  try {
    const data = await api("/api/settings", { method: "PUT", body: { effort: level } });
    state.info = data.state;
    closeEffortMenu();
    paintChrome();
    const label = effortMeta(level).label;
    showToast(`Effort set to ${label}${wasBusy ? " for the next message" : ""}.`);
  } catch (error) {
    showToast(error.message, "error");
  }
}

function agentDuration(agent) {
  const start = new Date(agent.startedAt).getTime();
  const end = agent.finishedAt ? new Date(agent.finishedAt).getTime() : Date.now();
  if (!Number.isFinite(start) || !Number.isFinite(end)) return "";
  const seconds = Math.max(0, Math.round((end - start) / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

function renderAgentsMenu() {
  const agents = state.agents || [];
  if (agents.length === 0) {
    els.agentsMenu.innerHTML =
      '<div class="model-group-label">Subagents</div><div class="agents-menu-foot">No subagents have been deployed in this chat.</div>';
    return;
  }
  const cards = agents
    .map((agent) => {
      const status =
        agent.status === "running"
          ? "active"
          : agent.status === "completed"
            ? "done"
            : agent.status === "failed"
              ? "failed"
              : "stopped";
      const duration = agentDuration(agent);
      const body = agent.result
        ? `<pre class="agent-result">${escapeHtml(truncate(agent.result, 900))}</pre>`
        : agent.error
          ? `<pre class="agent-result agent-error">${escapeHtml(truncate(agent.error, 500))}</pre>`
          : "";
      return `<div class="agent-card" data-status="${escapeHtml(agent.status)}">
        <div class="agent-head">
          <span class="agent-state-dot"></span>
          <strong>${escapeHtml(agent.label)}</strong>
          <span class="agent-status">${escapeHtml(status)}${duration ? ` · ${escapeHtml(duration)}` : ""}</span>
        </div>
        <div class="agent-task">${escapeHtml(truncate(agent.prompt || "", 220))}</div>
        ${body}
      </div>`;
    })
    .join("");
  els.agentsMenu.innerHTML = `<div class="model-group-label">Subagents</div>${cards}<div class="agents-menu-foot">Subagents are read-only and run with their own context.</div>`;
}

function openAgentsMenu() {
  closeModelMenu();
  closeEffortMenu();
  els.agentsMenu.hidden = false;
  els.agentsButton.setAttribute("aria-expanded", "true");
  renderAgentsMenu();
}

function closeAgentsMenu() {
  els.agentsMenu.hidden = true;
  els.agentsButton.setAttribute("aria-expanded", "false");
}

function toggleAgentsMenu() {
  if (els.agentsMenu.hidden) openAgentsMenu();
  else closeAgentsMenu();
}

async function refreshState() {
  try {
    state.info = await api("/api/state");
    paintChrome();
  } catch {
    // Keep the last known state.
  }
}

async function refreshModels() {
  try {
    const data = await api("/api/models");
    state.models = Array.isArray(data.models) ? data.models : [];
    if (!els.modelMenu.hidden) renderModelMenu();
  } catch {
    // Keep the last model list.
  }
}

async function refreshSessions() {
  try {
    const data = await api("/api/sessions");
    state.sessions = Array.isArray(data.sessions) ? data.sessions : [];
    renderSessions();
  } catch {
    // Keep the last list.
  }
}

function scheduleSessionsRefresh() {
  if (state.sessionRefreshTimer) return;
  state.sessionRefreshTimer = setTimeout(() => {
    state.sessionRefreshTimer = 0;
    refreshSessions();
  }, 180);
}

async function deleteChat(id) {
  const summary = state.sessions.find((session) => session.id === id);
  if (summary?.active) {
    showToast("Wait for this chat to finish before deleting it.", "error");
    return;
  }
  const label = summary?.title || "this chat";
  const confirmed = await confirmAction({
    title: "Delete chat?",
    message: `Delete "${label}"? This cannot be undone.`,
    confirmLabel: "Delete",
  });
  if (!confirmed) return;
  const wasCurrent = state.session?.id === id;
  try {
    await api(`/api/sessions/${encodeURIComponent(id)}`, { method: "DELETE" });
    await refreshSessions();
    if (wasCurrent) newChat();
    showToast("Chat deleted.");
  } catch (error) {
    showToast(error.message, "error");
  }
}

function updateSendButton() {
  els.sendButton.disabled =
    state.busy || (!els.input.value.trim() && state.pendingImages.length === 0);
}

function clearPendingImages() {
  state.pendingImages = [];
  renderAttachments();
}

function renderAttachments() {
  const images = state.pendingImages;
  els.attachmentStrip.hidden = images.length === 0;
  els.attachmentStrip.innerHTML = images
    .map(
      (image, index) =>
        `<div class="attachment-thumb"><img src="data:${escapeHtml(image.mimeType)};base64,${image.data}" alt="${escapeHtml(image.name || "Attached image")}"><button class="attachment-remove" type="button" data-remove-image="${index}" aria-label="Remove image" title="Remove image">×</button></div>`,
    )
    .join("");
  updateSendButton();
}

function readFileAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Could not read the image."));
    reader.readAsDataURL(file);
  });
}

function loadImageElement(source) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Could not decode the image."));
    image.src = source;
  });
}

async function prepareImageFile(file) {
  const mime = String(file.type || "").toLowerCase();
  if (!["image/png", "image/jpeg", "image/webp", "image/gif"].includes(mime)) {
    throw new Error("Only PNG, JPEG, WebP, and GIF images are supported.");
  }
  if (file.size > 25_000_000) throw new Error("Image is too large.");
  const source = await readFileAsDataURL(file);
  const image = await loadImageElement(source);
  const maxSide = 1600;
  const scale = Math.min(1, maxSide / Math.max(image.width, image.height));
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Could not prepare the image.");
  context.drawImage(image, 0, 0, width, height);
  let encoded = canvas.toDataURL(mime === "image/png" ? "image/png" : "image/jpeg", 0.9);
  if (encoded.length > 7_000_000) {
    encoded = canvas.toDataURL("image/jpeg", 0.82);
  }
  const match = /^data:([^;]+);base64,(.+)$/.exec(encoded);
  if (!match) throw new Error("Could not encode the image.");
  return {
    mimeType: match[1],
    data: match[2],
    name: file.name || "image",
  };
}

async function addImageFiles(fileList) {
  if (currentModelSupportsImages() === false) {
    showToast(textOnlyModelMessage(), "error");
    return;
  }
  const files = Array.from(fileList || []);
  const available = 4 - state.pendingImages.length;
  if (available <= 0) {
    showToast("You can attach up to 4 images per message.", "error");
    return;
  }
  if (files.length > available) {
    showToast(`Only the first ${available} image${available === 1 ? "" : "s"} were attached.`, "error");
  }
  for (const file of files.slice(0, available)) {
    try {
      const image = await prepareImageFile(file);
      state.pendingImages.push(image);
      renderAttachments();
    } catch (error) {
      showToast(error.message, "error");
    }
  }
  els.input.focus();
}

async function openSession(id, options = {}) {
  const { scroll = true, preserveError = false, requireCurrent = false, silent = false } = options;
  try {
    const data = await api(`/api/sessions/${encodeURIComponent(id)}`);
    if (requireCurrent && state.session?.id !== id) return;
    state.session = data.session;
    state.active = data.active || { running: false };
    const running = Boolean(data.active?.running);
    state.busy = running;
    if (running) {
      const snapshot = data.active?.snapshot || {};
      state.live = {
        blocks: Array.isArray(snapshot.blocks) ? snapshot.blocks : [],
        reasoning: snapshot.reasoning || "",
        status: "Working",
        approvals: Array.isArray(snapshot.approvals) ? snapshot.approvals : [],
      };
    } else {
      state.live = null;
    }
    state.agents = Array.isArray(data.subagents) ? data.subagents : [];
    state.pendingImages = [];
    renderAttachments();
    if (!preserveError) state.lastError = "";
    localStorage.setItem("harness.lastSession", state.session.id);
    closeModelMenu();
    closeAgentsMenu();
    if (!silent) closeMobileSidebar();
    renderAll({ scroll: scroll ? "bottom" : undefined });
    if (scroll) scrollToBottom();
  } catch (error) {
    if (!silent) showToast(error.message, "error");
  }
}

function newChat(options = {}) {
  const { focus = true } = options;
  state.session = null;
  state.active = null;
  state.live = null;
  state.agents = [];
  state.pendingImages = [];
  state.busy = false;
  state.lastError = "";
  renderAttachments();
  localStorage.removeItem("harness.lastSession");
  closeModelMenu();
  closeAgentsMenu();
  closeMobileSidebar();
  if (focus) {
    els.input.value = "";
    resizeInput();
  }
  renderAll();
  els.scrollArea.scrollTop = 0;
  updateScrollButton();
  if (focus) els.input.focus();
}

async function ensureSession() {
  if (state.session) return state.session;
  const data = await api("/api/sessions", {
    method: "POST",
    body: { cwd: state.info?.cwd },
  });
  state.session = data.session;
  state.active = { running: false };
  state.busy = false;
  state.live = null;
  localStorage.setItem("harness.lastSession", state.session.id);
  await refreshSessions();
  paintChrome();
  return state.session;
}

async function sendMessage() {
  const text = els.input.value.trim();
  const images = state.pendingImages.map(({ mimeType, data, name }) => ({
    mimeType,
    data,
    name,
  }));
  if ((!text && images.length === 0) || state.busy) return;
  if (images.length > 0 && currentModelSupportsImages() === false) {
    showToast(textOnlyModelMessage(), "error");
    return;
  }

  let session;
  try {
    session = await ensureSession();
  } catch (error) {
    showToast(error.message, "error");
    return;
  }

  const content = text || "Please look at the attached image.";
  if (!Array.isArray(session.messages)) session.messages = [];
  session.messages.push({
    role: "user",
    content,
    ...(images.length > 0 ? { images } : {}),
  });
  if (!session.title || session.title === "New session") {
    session.title = truncate(content.replace(/\s+/g, " "), 80);
    const summary = state.sessions.find((entry) => entry.id === session.id);
    if (summary) summary.title = session.title;
  }
  const summary = state.sessions.find((entry) => entry.id === session.id);
  if (summary) {
    summary.active = true;
    summary.updatedAt = new Date().toISOString();
  }

  state.lastError = "";
  state.live = { blocks: [], reasoning: "", status: "Thinking", approvals: [] };
  state.busy = true;
  state.pendingImages = [];
  renderAttachments();
  els.input.value = "";
  resizeInput();
  paintChrome();
  renderSessions();
  renderThread({ scroll: "bottom" });

  try {
    await api(`/api/sessions/${encodeURIComponent(session.id)}/messages`, {
      method: "POST",
      body: { text, ...(images.length > 0 ? { images } : {}) },
    });
  } catch (error) {
    state.busy = false;
    state.live = null;
    state.lastError = error.message;
    showToast(error.message, "error");
    await refreshSessions();
    await openSession(session.id, { scroll: false, preserveError: true, silent: true });
    state.pendingImages = images;
    if (!els.input.value) {
      els.input.value = text;
      resizeInput();
    }
    renderAttachments();
    state.lastError = error.message;
    renderThread();
    if (/api key|configure|provider/i.test(error.message)) openSettings();
  }
}

async function stopGeneration() {
  if (!state.session || !state.busy) return;
  if (state.live) state.live.status = "Stopping";
  scheduleRender();
  try {
    await api(`/api/sessions/${encodeURIComponent(state.session.id)}/abort`, { method: "POST" });
  } catch (error) {
    showToast(error.message, "error");
  }
}

async function respondApproval(requestId, decision, confirmation) {
  if (!state.session) return;
  const block = state.live?.blocks?.find(
    (entry) => entry.type === "approval" && entry.requestId === requestId,
  );
  if (block?.destructive && decision !== "deny" && confirmation !== "yes") {
    showToast('Destructive actions require typed confirmation: type "yes".', "error");
    return;
  }
  if (block) block.decision = decision;
  scheduleRender();
  try {
    await api(`/api/sessions/${encodeURIComponent(state.session.id)}/approvals`, {
      method: "POST",
      body: {
        requestId,
        decision,
        ...(confirmation === "yes" ? { confirmation: "yes" } : {}),
      },
    });
  } catch (error) {
    showToast(error.message, "error");
    await openSession(state.session.id, { scroll: false, preserveError: true, silent: true });
  }
}

async function chooseModel(provider, model) {
  if (state.busy) {
    showToast("Wait for the current response before changing models.", "error");
    return;
  }
  try {
    if (state.session) {
      const data = await api(`/api/sessions/${encodeURIComponent(state.session.id)}/model`, {
        method: "PUT",
        body: { provider, model },
      });
      state.session = data.session;
    } else {
      const data = await api("/api/settings", {
        method: "PUT",
        body: { provider, model },
      });
      state.info = data.state;
    }
    await Promise.all([refreshState(), refreshModels(), refreshSessions()]);
    closeModelMenu();
    paintChrome();
    renderThread();
    showToast(`Model set to ${model}.`);
  } catch (error) {
    showToast(error.message, "error");
  }
}

function openModelMenu() {
  closeAgentsMenu();
  closeEffortMenu();
  els.modelMenu.hidden = false;
  els.modelButton.setAttribute("aria-expanded", "true");
  renderModelMenu();
  refreshModels();
}

function closeModelMenu() {
  els.modelMenu.hidden = true;
  els.modelButton.setAttribute("aria-expanded", "false");
}

function toggleModelMenu() {
  if (els.modelMenu.hidden) openModelMenu();
  else closeModelMenu();
}

function closeMobileSidebar() {
  els.app.classList.remove("mobile-sidebar-open");
}

function openMobileSidebar() {
  els.app.classList.add("mobile-sidebar-open");
}

function renderSettingsModels() {
  if (!state.settingsModels.length) {
    els.setModels.innerHTML = '<span class="model-empty">No models saved yet. Add one below.</span>';
    return;
  }
  els.setModels.innerHTML = state.settingsModels
    .map((model, index) => {
      const active = model === state.settingsModel;
      return `<span class="model-chip${active ? " active" : ""}">
        <button class="model-chip-name" type="button" data-model-index="${index}" title="Make this the provider default">${escapeHtml(model)}</button>
        ${active ? '<span class="model-chip-default">Default</span>' : ""}
        <button class="model-chip-remove" type="button" data-remove-model="${index}" aria-label="Remove ${escapeHtml(model)}">&times;</button>
      </span>`;
    })
    .join("");
}

function addSettingsModel() {
  const model = els.setModel.value.trim();
  if (!model) return;
  if (model.length > 200) {
    showToast("Model name is too long.", "error");
    return;
  }
  if (state.settingsModels.includes(model)) {
    showToast("That model is already in the list.");
    els.setModel.value = "";
    return;
  }
  if (state.settingsModels.length >= 64) {
    showToast("At most 64 models can be saved per provider.", "error");
    return;
  }
  state.settingsModels.push(model);
  if (!state.settingsModel) state.settingsModel = model;
  els.setModel.value = "";
  renderSettingsModels();
}

function removeSettingsModel(index) {
  if (!Number.isInteger(index) || !state.settingsModels[index]) return;
  if (state.settingsModels.length <= 1) {
    showToast("Keep at least one model for this provider.", "error");
    return;
  }
  const [removed] = state.settingsModels.splice(index, 1);
  if (state.settingsModel === removed) state.settingsModel = state.settingsModels[0];
  renderSettingsModels();
}

function selectSettingsModel(index) {
  if (!Number.isInteger(index) || !state.settingsModels[index]) return;
  state.settingsModel = state.settingsModels[index];
  renderSettingsModels();
}

function renderSettingsAllowedFolders() {
  if (!state.settingsAllowedFolders.length) {
    els.setAllowedFolders.innerHTML = '<span class="model-empty">Only the workspace is allowed.</span>';
    return;
  }
  els.setAllowedFolders.innerHTML = state.settingsAllowedFolders
    .map((folder, index) => `<span class="model-chip folder-chip">
        <span class="folder-chip-path" title="${escapeHtml(folder)}">${escapeHtml(folder)}</span>
        <button class="model-chip-remove" type="button" data-remove-folder="${index}" aria-label="Remove ${escapeHtml(folder)}">&times;</button>
      </span>`)
    .join("");
}

function commitSettingsAllowedFolder(raw) {
  const folder = String(raw || "").trim();
  if (!folder) return true;
  if (folder.length > 1024) {
    showToast("Folder path is too long.", "error");
    return false;
  }
  if (state.settingsAllowedFolders.includes(folder)) {
    els.setAllowedFolder.value = "";
    showToast("That folder is already allowed.");
    return true;
  }
  if (state.settingsAllowedFolders.length >= 32) {
    showToast("At most 32 extra folders can be saved.", "error");
    return false;
  }
  state.settingsAllowedFolders.push(folder);
  els.setAllowedFolder.value = "";
  renderSettingsAllowedFolders();
  return true;
}

function addSettingsAllowedFolder() {
  commitSettingsAllowedFolder(els.setAllowedFolder.value);
}

function removeSettingsAllowedFolder(index) {
  if (!Number.isInteger(index) || !state.settingsAllowedFolders[index]) return;
  state.settingsAllowedFolders.splice(index, 1);
  renderSettingsAllowedFolders();
}

async function browseSettingsAllowedFolder() {
  try {
    const data = await api("/api/folder-dialog", { method: "POST" });
    if (data.path) commitSettingsAllowedFolder(data.path);
  } catch (error) {
    showToast(error.message, "error");
  }
}

function populateSettingsProvider(provider) {
  const profile = state.info?.providers?.[provider];
  if (!profile) return;
  const models = Array.isArray(profile.models) && profile.models.length > 0
    ? [...profile.models]
    : profile.model
      ? [profile.model]
      : [];
  state.settingsModels = models;
  state.settingsModel = models.includes(profile.model) ? profile.model : models[0] || "";
  els.setModel.value = "";
  renderSettingsModels();
  els.setBaseUrl.value = profile.baseUrl || "";
  els.setContextWindow.value = String(profile.contextWindow || "");
  els.setApiKey.value = "";
  els.setApiKey.placeholder = profile.apiKeySet
    ? "Saved — leave blank to keep"
    : provider === "ollama" || provider === "gpt2"
      ? "Not required for local models"
      : "Enter API key";
  els.setKeyHint.textContent = profile.apiKeySet
    ? "A key is saved locally in config.json."
    : provider === "ollama" || provider === "gpt2"
      ? "Local models do not need an API key."
      : "No key is saved yet.";
}

function openSettings() {
  if (!state.info) return;
  closeModelMenu();
  closeMobileSidebar();
  state.settingsProvider = state.info.provider;
  els.setProvider.value = state.info.provider;
  populateSettingsProvider(state.info.provider);
  els.setWorkspace.value = state.info.cwd || "";
  state.settingsAllowedFolders = Array.isArray(state.info.allowOutsideRoots)
    ? [...state.info.allowOutsideRoots]
    : [];
  els.setAllowedFolder.value = "";
  renderSettingsAllowedFolders();
  els.setAllowEntirePc.checked = Boolean(state.info.allowEntirePc);
  els.setAutoApprove.checked = Boolean(state.info.autoApprove);
  els.setMaxTokens.value = String(state.info.maxTokens || "");
  els.setTemperature.value = String(state.info.temperature ?? "");
  els.configPath.textContent = state.info.configPath || "";
  els.settingsLayer.hidden = false;
  setTimeout(() => els.setModel.focus(), 40);
}

function closeSettings() {
  els.settingsLayer.hidden = true;
}

async function browseSettingsWorkspace() {
  try {
    const data = await api("/api/folder-dialog", { method: "POST" });
    if (data.path) els.setWorkspace.value = data.path;
  } catch (error) {
    showToast(error.message, "error");
  }
}

async function chooseWorkspace() {
  try {
    const data = await api("/api/folder-dialog", { method: "POST" });
    if (!data.path) return;
    const body = { path: data.path };
    if (state.session && state.session.messages.length === 0) body.sessionId = state.session.id;
    const result = await api("/api/workspace", { method: "PUT", body });
    if (state.info) state.info.cwd = result.cwd;
    if (result.session) state.session = result.session;
    await refreshSessions();
    paintChrome();
    renderThread();
    showToast(
      state.session && state.session.messages.length > 0
        ? `Workspace for new chats set to ${shortPath(result.cwd)}.`
        : `Workspace set to ${shortPath(result.cwd)}.`,
    );
  } catch (error) {
    showToast(error.message, "error");
  }
}

async function saveSettings(event) {
  event.preventDefault();
  if (!state.info) return;
  const provider = els.setProvider.value;
  const pendingModel = els.setModel.value.trim();
  if (pendingModel) {
    if (pendingModel.length > 200) {
      showToast("Model name is too long.", "error");
      return;
    }
    if (!state.settingsModels.includes(pendingModel)) {
      if (state.settingsModels.length >= 64) {
        showToast("At most 64 models can be saved per provider.", "error");
        return;
      }
      state.settingsModels.push(pendingModel);
      if (!state.settingsModel) state.settingsModel = pendingModel;
    }
    els.setModel.value = "";
  }
  if (!state.settingsModels.length) {
    showToast("Add at least one model for this provider.", "error");
    return;
  }
  if (!commitSettingsAllowedFolder(els.setAllowedFolder.value)) return;
  const body = {
    provider,
    model: state.settingsModel || state.settingsModels[0],
    models: state.settingsModels,
    baseUrl: els.setBaseUrl.value.trim(),
    contextWindow: Number(els.setContextWindow.value),
    maxTokens: Number(els.setMaxTokens.value),
    temperature: Number(els.setTemperature.value),
    autoApprove: els.setAutoApprove.checked,
    allowOutsideRoots: state.settingsAllowedFolders,
    allowEntirePc: els.setAllowEntirePc.checked,
  };
  const apiKey = els.setApiKey.value.trim();
  if (apiKey) body.apiKey = apiKey;

  els.settingsSave.disabled = true;
  try {
    const data = await api("/api/settings", { method: "PUT", body });
    state.info = data.state;
    const workspace = els.setWorkspace.value.trim();
    if (workspace && workspace !== state.info.cwd) {
      const workspaceBody = { path: workspace };
      if (state.session && state.session.messages.length === 0) {
        workspaceBody.sessionId = state.session.id;
      }
      const result = await api("/api/workspace", { method: "PUT", body: workspaceBody });
      state.info.cwd = result.cwd;
      if (result.session) state.session = result.session;
    }
    closeSettings();
    await Promise.all([refreshModels(), refreshSessions()]);
    paintChrome();
    renderThread();
    showToast("Settings saved.");
  } catch (error) {
    showToast(error.message, "error");
  } finally {
    els.settingsSave.disabled = false;
  }
}

async function quitHarness() {
  const confirmed = await confirmAction({
    title: `Quit ${BRAND}?`,
    message: "Stop the local server and close the app for all windows?",
    confirmLabel: "Quit",
  });
  if (!confirmed) return;
  try {
    await api("/api/shutdown", { method: "POST" });
  } catch {
    // The connection may close before the response is read.
  }
  document.body.innerHTML = `<div class="stopped-screen"><div class="brand-mark">${BRAND_ICON}</div><h1>${BRAND} stopped</h1><p>The local server has shut down. You can close this window.</p></div>`;
  setTimeout(() => window.close(), 250);
}

function ensureLive() {
  if (!state.live) {
    state.live = { blocks: [], reasoning: "", status: "Working", approvals: [] };
  }
  return state.live;
}

function ensureUserMessage(text) {
  if (!state.session || !text) return;
  if (!Array.isArray(state.session.messages)) state.session.messages = [];
  const last = state.session.messages[state.session.messages.length - 1];
  if (last?.role === "user" && last.content === text) return;
  state.session.messages.push({ role: "user", content: text });
}

function isCurrentSession(sessionId) {
  return Boolean(state.session && sessionId && state.session.id === sessionId);
}

async function finishRun(event) {
  const id = event.sessionId;
  const current = isCurrentSession(id);
  state.busy = false;
  if (current) {
    state.live = null;
    const error = state.lastError;
    await openSession(id, {
      scroll: true,
      preserveError: true,
      requireCurrent: true,
      silent: true,
    });
    state.lastError = error;
    renderThread();
    if (event.aborted) showToast("Generation stopped.");
    else if (event.ok && !error) state.lastError = "";
  }
  await refreshSessions();
}

function handleEvent(event) {
  const type = event.type;

  if (type === "config_updated") {
    refreshState();
    refreshModels();
    return;
  }
  if (type === "sessions_changed") {
    scheduleSessionsRefresh();
    return;
  }
  if (type === "workspace_updated") {
    if (state.info) state.info.cwd = event.cwd;
    paintChrome();
    return;
  }
  if (type === "session_deleted") {
    if (isCurrentSession(event.sessionId)) newChat();
    scheduleSessionsRefresh();
    return;
  }
  if (type === "subagents_updated") {
    if (!isCurrentSession(event.sessionId)) return;
    const previous = new Map(state.agents.map((agent) => [agent.id, agent.status]));
    state.agents = Array.isArray(event.subagents) ? event.subagents : [];
    const finished = state.agents.filter(
      (agent) => previous.get(agent.id) === "running" && agent.status !== "running",
    );
    paintChrome();
    if (finished.length > 0) {
      showToast(
        finished.length === 1
          ? `Subagent finished: ${finished[0].label}`
          : `${finished.length} subagents finished`,
      );
    }
    return;
  }
  if (!event.sessionId) return;

  if (!isCurrentSession(event.sessionId)) {
    if (type === "run_started" || type === "run_finished" || type === "session_meta") {
      scheduleSessionsRefresh();
    }
    return;
  }

  if (type === "session_meta") {
    if (state.session) {
      if (event.title) state.session.title = event.title;
      if (Array.isArray(event.todos)) state.session.todos = event.todos;
    }
    paintChrome();
    renderThread();
    scheduleSessionsRefresh();
    return;
  }

  switch (type) {
    case "run_started": {
      ensureUserMessage(event.text || "");
      if (!state.live) {
        state.live = { blocks: [], reasoning: "", status: "Thinking", approvals: [] };
      }
      state.busy = true;
      state.lastError = "";
      const summary = state.sessions.find((entry) => entry.id === event.sessionId);
      if (summary) summary.active = true;
      paintChrome();
      renderSessions();
      renderThread();
      scheduleSessionsRefresh();
      break;
    }
    case "text_delta": {
      const live = ensureLive();
      const blocks = live.blocks;
      const last = blocks[blocks.length - 1];
      if (last?.type === "text") last.text += event.text || "";
      else blocks.push({ type: "text", text: event.text || "" });
      live.status = null;
      state.busy = true;
      scheduleRender();
      break;
    }
    case "reasoning_delta": {
      const live = ensureLive();
      live.reasoning += event.text || "";
      live.status = null;
      scheduleRender();
      break;
    }
    case "assistant_end": {
      if (state.live) state.live.status = null;
      scheduleRender();
      break;
    }
    case "thinking": {
      const live = ensureLive();
      live.status = event.active ? event.label || "Working" : null;
      scheduleRender();
      break;
    }
    case "tool_start": {
      const live = ensureLive();
      if (!live.blocks.some((block) => block.type === "tool" && block.id === event.toolId)) {
        live.blocks.push({
          type: "tool",
          id: event.toolId,
          name: event.name,
          preview: event.preview || "",
          status: "running",
        });
      }
      live.status = null;
      state.busy = true;
      scheduleRender();
      break;
    }
    case "tool_result": {
      const live = ensureLive();
      let block = live.blocks.find((entry) => entry.type === "tool" && entry.id === event.toolId);
      if (!block) {
        block = {
          type: "tool",
          id: event.toolId,
          name: event.name || "tool",
          preview: "",
          status: "running",
        };
        live.blocks.push(block);
      }
      block.status = event.isError ? "error" : "ok";
      block.summary = event.summary || "";
      block.display = event.display || event.content || "";
      block.durationMs = event.durationMs;
      live.status = null;
      scheduleRender();
      break;
    }
    case "approval_request": {
      const live = ensureLive();
      if (
        !live.blocks.some(
          (block) => block.type === "approval" && block.requestId === event.requestId,
        )
      ) {
        live.blocks.push({
          type: "approval",
          requestId: event.requestId,
          tool: event.tool,
          preview: event.preview,
          details: event.details,
          scopeLabel: event.scopeLabel,
          destructive: event.destructive,
          reason: event.reason,
        });
      }
      live.status = null;
      state.busy = true;
      scheduleRender();
      scrollToBottom();
      break;
    }
    case "approval_resolved": {
      const live = state.live;
      const block = live?.blocks?.find(
        (entry) => entry.type === "approval" && entry.requestId === event.requestId,
      );
      if (block) block.decision = event.decision;
      scheduleRender();
      break;
    }
    case "notice": {
      if (state.live && /stop/i.test(event.message || "")) state.live.status = event.message;
      showToast(event.message || "");
      scheduleRender();
      break;
    }
    case "error": {
      state.lastError = event.message || "The request failed.";
      const live = ensureLive();
      live.error = state.lastError;
      showToast(state.lastError, "error");
      scheduleRender();
      break;
    }
    case "run_finished":
      void finishRun(event);
      break;
    default:
      break;
  }
}

function connectEvents() {
  if (state.sse) state.sse.close();
  const source = new EventSource(`/api/events?token=${encodeURIComponent(TOKEN)}`);
  state.sse = source;
  source.onopen = () => {
    els.connectionBanner.hidden = true;
    setServerStatus(true);
    if (state.wasDisconnected) {
      state.wasDisconnected = false;
      refreshState();
      refreshSessions();
      if (state.session) {
        openSession(state.session.id, {
          scroll: false,
          preserveError: true,
          requireCurrent: true,
          silent: true,
        });
      }
    }
  };
  source.onerror = () => {
    state.wasDisconnected = true;
    els.connectionBanner.hidden = false;
    setServerStatus(false, "Reconnecting…");
  };
  source.onmessage = (message) => {
    try {
      handleEvent(JSON.parse(message.data));
    } catch {
      // Ignore malformed events.
    }
  };
}

async function boot() {
  applyTheme(initialTheme());
  setServerStatus(false, "Connecting…");
  if (localStorage.getItem("harness.sidebar") === "collapsed" && window.innerWidth > 980) {
    els.app.classList.add("sidebar-collapsed");
  }

  try {
    const info = await api("/api/state");
    const [modelsData, sessionsData] = await Promise.all([
      api("/api/models").catch(() => ({ models: [] })),
      api("/api/sessions").catch(() => ({ sessions: [] })),
    ]);
    state.info = info;
    state.models = Array.isArray(modelsData.models) ? modelsData.models : [];
    state.sessions = Array.isArray(sessionsData.sessions) ? sessionsData.sessions : [];
    state.pinned = loadPinnedSessions();
    initInspector();
    paintChrome();
    renderSessions();

    const preferred = localStorage.getItem("harness.lastSession");
    const target =
      state.sessions.find(
        (session) => session.id === preferred && sameWorkspacePath(session.cwd, info.cwd),
      ) || state.sessions.find((session) => sameWorkspacePath(session.cwd, info.cwd));
    if (target) await openSession(target.id, { scroll: true, silent: true });
    else newChat({ focus: false });

    connectEvents();

    if (info.provider !== "ollama" && info.provider !== "gpt2" && !info.providers?.[info.provider]?.apiKeySet) {
      showToast(
        `No API key configured for ${info.provider}. Open Settings before sending a message.`,
        "error",
      );
    }
    els.input.focus();
  } catch (error) {
    showToast(error.message || `Could not connect to ${BRAND}.`, "error");
    els.connectionBanner.hidden = false;
  }
}

function wireEvents() {
  els.themeButton.addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    applyTheme(next);
  });

  els.paletteButton.addEventListener("click", openPalette);
  els.topbarPaletteButton.addEventListener("click", openPalette);
  els.newChatButton.addEventListener("click", () => newChat());
  els.brandButton.addEventListener("click", () => newChat());

  els.menuButton.addEventListener("click", () => {
    if (window.innerWidth <= 980) {
      if (!els.app.classList.contains("mobile-sidebar-open") && state.inspectorOpen) {
        setInspectorOpen(false, { persist: false });
      }
      els.app.classList.toggle("mobile-sidebar-open");
      return;
    }
    els.app.classList.remove("sidebar-collapsed");
    localStorage.setItem("harness.sidebar", "open");
  });

  els.collapseButton.addEventListener("click", () => {
    els.app.classList.add("sidebar-collapsed");
    localStorage.setItem("harness.sidebar", "collapsed");
  });

  els.sidebarScrim.addEventListener("click", closeMobileSidebar);

  els.sessionSearch.addEventListener("input", () => {
    state.sessionFilter = els.sessionSearch.value;
    renderSessions();
  });

  els.sessionSearch.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      els.sessionSearch.value = "";
      state.sessionFilter = "";
      renderSessions();
      els.sessionSearch.blur();
    }
  });

  els.sessionList.addEventListener("click", (event) => {
    const clear = event.target.closest("[data-clear-search]");
    if (clear) {
      els.sessionSearch.value = "";
      state.sessionFilter = "";
      renderSessions();
      return;
    }
    const pinButton = event.target.closest("[data-pin-session]");
    if (pinButton) {
      event.stopPropagation();
      togglePinSession(pinButton.dataset.pinSession);
      return;
    }
    const deleteButton = event.target.closest("[data-delete-session]");
    if (deleteButton) {
      event.stopPropagation();
      deleteChat(deleteButton.dataset.deleteSession);
      return;
    }
    const button = event.target.closest("[data-session-id]");
    if (!button) return;
    openSession(button.dataset.sessionId, { scroll: true });
  });

  els.scrollArea.addEventListener("scroll", updateScrollButton);
  els.scrollBottomButton.addEventListener("click", scrollToBottom);

  els.inspectorButton.addEventListener("click", () => setInspectorOpen(!state.inspectorOpen));
  els.inspectorClose.addEventListener("click", () => setInspectorOpen(false));
  els.inspectorScrim.addEventListener("click", () => setInspectorOpen(false));
  els.inspectChangeWorkspace.addEventListener("click", () => void chooseWorkspace());
  els.inspectorSettingsButton.addEventListener("click", openSettings);
  els.inspectorNewChatButton.addEventListener("click", () => newChat());
  els.copyChatButton.addEventListener("click", copyChatTranscript);
  els.exportChatButton.addEventListener("click", exportSessionMarkdown);
  els.copySessionId.addEventListener("click", () => {
    if (!state.session) {
      showToast("Start a chat first.", "error");
      return;
    }
    copyText(state.session.id);
    showToast("Session ID copied.");
  });

  els.welcomeWorkspaceCard.addEventListener("click", () => void chooseWorkspace());
  els.welcomeModelCard.addEventListener("click", () => openModelMenu());
  els.welcomeAccessCard.addEventListener("click", openSettings);

  els.suggestions.addEventListener("click", (event) => {
    const button = event.target.closest(".suggestion");
    if (!button) return;
    els.input.value = button.dataset.prompt || "";
    resizeInput();
    updateSendButton();
    els.input.focus();
  });

  els.composer.addEventListener("submit", (event) => {
    event.preventDefault();
    sendMessage();
  });

  els.input.addEventListener("input", () => {
    resizeInput();
    updateSendButton();
  });

  els.attachButton.addEventListener("click", () => els.imageInput.click());

  els.imageInput.addEventListener("change", async () => {
    const files = els.imageInput.files;
    if (files && files.length > 0) await addImageFiles(files);
    els.imageInput.value = "";
  });

  els.attachmentStrip.addEventListener("click", (event) => {
    const remove = event.target.closest("[data-remove-image]");
    if (!remove) return;
    const index = Number(remove.dataset.removeImage);
    if (Number.isInteger(index) && index >= 0) {
      state.pendingImages.splice(index, 1);
      renderAttachments();
    }
  });

  els.input.addEventListener("paste", (event) => {
    const items = event.clipboardData?.items;
    if (!items) return;
    const files = [];
    for (const item of items) {
      if (item.kind === "file" && item.type.startsWith("image/")) {
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
    if (files.length > 0) {
      event.preventDefault();
      void addImageFiles(files);
    }
  });

  let dragDepth = 0;
  els.composer.addEventListener("dragenter", (event) => {
    if (!event.dataTransfer?.types?.includes("Files")) return;
    event.preventDefault();
    dragDepth++;
    els.composerBox.classList.add("drag-over");
  });
  els.composer.addEventListener("dragover", (event) => {
    if (!event.dataTransfer?.types?.includes("Files")) return;
    event.preventDefault();
  });
  els.composer.addEventListener("dragleave", () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) els.composerBox.classList.remove("drag-over");
  });
  els.composer.addEventListener("drop", (event) => {
    const files = event.dataTransfer?.files;
    if (!files || files.length === 0) return;
    event.preventDefault();
    dragDepth = 0;
    els.composerBox.classList.remove("drag-over");
    void addImageFiles(files);
  });

  els.input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      if (state.busy) return;
      event.preventDefault();
      sendMessage();
    }
  });

  els.stopButton.addEventListener("click", stopGeneration);

  els.modelButton.addEventListener("click", (event) => {
    event.stopPropagation();
    closeAgentsMenu();
    closeEffortMenu();
    toggleModelMenu();
  });

  els.agentsButton.addEventListener("click", (event) => {
    event.stopPropagation();
    closeEffortMenu();
    toggleAgentsMenu();
  });

  els.effortButton.addEventListener("click", (event) => {
    event.stopPropagation();
    toggleEffortMenu();
  });

  els.autoApproveButton.addEventListener("click", (event) => {
    event.stopPropagation();
    closeModelMenu();
    closeAgentsMenu();
    closeEffortMenu();
    void toggleAutoApprove();
  });

  els.effortMenu.addEventListener("click", (event) => {
    const option = event.target.closest("[data-effort]");
    if (option) setEffort(option.dataset.effort);
  });

  els.modelMenu.addEventListener("click", (event) => {
    const settings = event.target.closest("[data-open-settings]");
    if (settings) {
      openSettings();
      return;
    }
    const option = event.target.closest("[data-provider][data-model]");
    if (!option) return;
    chooseModel(option.dataset.provider, option.dataset.model);
  });

  document.addEventListener("click", (event) => {
    if (
      !els.modelMenu.hidden &&
      !els.modelMenu.contains(event.target) &&
      !els.modelButton.contains(event.target)
    ) {
      closeModelMenu();
    }
    if (
      !els.agentsMenu.hidden &&
      !els.agentsMenu.contains(event.target) &&
      !els.agentsButton.contains(event.target)
    ) {
      closeAgentsMenu();
    }
    if (
      !els.effortMenu.hidden &&
      !els.effortMenu.contains(event.target) &&
      !els.effortButton.contains(event.target)
    ) {
      closeEffortMenu();
    }
  });

  els.confirmCancel.addEventListener("click", () => finishConfirm(false));
  els.confirmOk.addEventListener("click", () => finishConfirm(true));
  els.confirmLayer.addEventListener("click", (event) => {
    if (event.target === els.confirmLayer) finishConfirm(false);
  });

  els.settingsButton.addEventListener("click", openSettings);
  els.settingsClose.addEventListener("click", closeSettings);
  els.settingsCancel.addEventListener("click", closeSettings);
  els.settingsLayer.addEventListener("click", (event) => {
    if (event.target === els.settingsLayer) closeSettings();
  });

  els.paletteLayer.addEventListener("click", (event) => {
    if (event.target === els.paletteLayer) closePalette();
  });
  els.paletteInput.addEventListener("input", () => {
    state.paletteQuery = els.paletteInput.value;
    state.paletteIndex = 0;
    renderPalette();
  });
  els.paletteInput.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      event.stopPropagation();
      movePalette(1);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      event.stopPropagation();
      movePalette(-1);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      runPaletteSelection();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closePalette();
    }
  });
  els.paletteResults.addEventListener("click", (event) => {
    const option = event.target.closest("[data-palette-index]");
    if (!option) return;
    state.paletteIndex = Number(option.dataset.paletteIndex);
    runPaletteSelection();
  });

  els.settingsForm.addEventListener("submit", saveSettings);
  els.setProvider.addEventListener("change", () => {
    state.settingsProvider = els.setProvider.value;
    populateSettingsProvider(state.settingsProvider);
  });
  els.addModelButton.addEventListener("click", addSettingsModel);
  els.setModel.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      addSettingsModel();
    }
  });
  els.setModels.addEventListener("click", (event) => {
    const remove = event.target.closest("[data-remove-model]");
    if (remove) {
      removeSettingsModel(Number(remove.dataset.removeModel));
      return;
    }
    const select = event.target.closest("[data-model-index]");
    if (select) selectSettingsModel(Number(select.dataset.modelIndex));
  });
  els.browseWorkspace.addEventListener("click", browseSettingsWorkspace);
  els.addAllowedFolderButton.addEventListener("click", addSettingsAllowedFolder);
  els.setAllowedFolder.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      addSettingsAllowedFolder();
    }
  });
  els.browseAllowedFolder.addEventListener("click", browseSettingsAllowedFolder);
  els.setAllowedFolders.addEventListener("click", (event) => {
    const remove = event.target.closest("[data-remove-folder]");
    if (remove) removeSettingsAllowedFolder(Number(remove.dataset.removeFolder));
  });
  els.quitButton.addEventListener("click", quitHarness);

  els.workspaceButton.addEventListener("click", chooseWorkspace);
  els.composerWorkspace.addEventListener("click", chooseWorkspace);

  els.thread.addEventListener("click", (event) => {
    const copy = event.target.closest(".copy-button");
    if (copy) {
      const block = copy.closest(".code-block");
      const code = block?.querySelector("code");
      if (!code) return;
      copyText(code.textContent || "");
      const original = copy.textContent;
      copy.textContent = "Copied";
      setTimeout(() => {
        copy.textContent = original || "Copy";
      }, 1200);
      return;
    }

    const messageCopy = event.target.closest("[data-copy-message]");
    if (messageCopy) {
      const body = messageCopy.closest(".assistant-body");
      if (!body) return;
      const clone = body.cloneNode(true);
      clone.querySelectorAll(".msg-actions").forEach((node) => node.remove());
      copyText((clone.textContent || "").trim());
      const label = messageCopy.querySelector("span");
      if (label) {
        const original = label.textContent;
        label.textContent = "Copied";
        setTimeout(() => {
          label.textContent = original || "Copy";
        }, 1200);
      }
      return;
    }

    const approval = event.target.closest("[data-approval][data-request-id]");
    if (approval) {
      const card = approval.closest(".approval-card");
      const confirmation = card?.querySelector("[data-approval-confirm]")?.value;
      respondApproval(approval.dataset.requestId, approval.dataset.approval, confirmation);
    }
  });

  els.thread.addEventListener("input", (event) => {
    const input = event.target.closest("[data-approval-confirm]");
    if (!input) return;
    const card = input.closest(".approval-card");
    if (!card) return;
    const ready = input.value === "yes";
    for (const button of card.querySelectorAll("[data-approval]:not([data-approval='deny'])")) {
      button.disabled = !ready;
    }
  });

  els.thread.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    const input = event.target.closest("[data-approval-confirm]");
    if (!input || input.value !== "yes") return;
    const card = input.closest(".approval-card");
    if (!card) return;
    event.preventDefault();
    respondApproval(card.dataset.requestId, "once", input.value);
  });

  document.addEventListener("keydown", (event) => {
    const modifier = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();

    if (modifier && key === "k") {
      event.preventDefault();
      if (event.shiftKey) {
        newChat();
      } else if (els.paletteLayer.hidden) {
        openPalette();
      } else {
        closePalette();
      }
      return;
    }

    if (modifier && key === "b") {
      event.preventDefault();
      if (window.innerWidth <= 980) {
        if (!els.app.classList.contains("mobile-sidebar-open") && state.inspectorOpen) {
          setInspectorOpen(false, { persist: false });
        }
        els.app.classList.toggle("mobile-sidebar-open");
      } else {
        const collapsed = els.app.classList.toggle("sidebar-collapsed");
        localStorage.setItem("harness.sidebar", collapsed ? "collapsed" : "open");
      }
      return;
    }

    if (modifier && key === "f") {
      event.preventDefault();
      if (window.innerWidth <= 980) {
        if (state.inspectorOpen) setInspectorOpen(false, { persist: false });
        els.app.classList.add("mobile-sidebar-open");
      } else {
        els.app.classList.remove("sidebar-collapsed");
        localStorage.setItem("harness.sidebar", "open");
      }
      setTimeout(() => els.sessionSearch?.focus(), 40);
      return;
    }

    if (modifier && event.shiftKey && key === "i") {
      event.preventDefault();
      setInspectorOpen(!state.inspectorOpen);
      return;
    }

    if (modifier && event.key === ",") {
      event.preventDefault();
      openSettings();
      return;
    }

    if (event.key === "Escape") {
      if (!els.paletteLayer.hidden) {
        closePalette();
      } else if (!els.confirmLayer.hidden) {
        finishConfirm(false);
      } else if (!els.settingsLayer.hidden) {
        closeSettings();
      } else if (!els.modelMenu.hidden) {
        closeModelMenu();
      } else if (!els.agentsMenu.hidden) {
        closeAgentsMenu();
      } else if (!els.effortMenu.hidden) {
        closeEffortMenu();
      } else if (els.app.classList.contains("mobile-sidebar-open")) {
        closeMobileSidebar();
      } else if (window.innerWidth <= 1120 && state.inspectorOpen) {
        setInspectorOpen(false);
      }
    }
  });

  window.addEventListener("resize", () => {
    if (window.innerWidth > 980) closeMobileSidebar();
    if (window.innerWidth <= 980) els.app.classList.remove("sidebar-collapsed");
    updateScrollButton();
  });
}

wireEvents();
boot();

