export interface SseEvent {
  event?: string;
  data: string;
}

export async function* parseSSE(body: ReadableStream<Uint8Array>): AsyncGenerator<SseEvent> {
  const decoder = new TextDecoder();
  let buffer = "";
  let eventName: string | undefined;
  let dataLines: string[] = [];

  const emit = (): SseEvent | null => {
    if (dataLines.length === 0) {
      eventName = undefined;
      return null;
    }
    const event: SseEvent = { data: dataLines.join("\n") };
    if (eventName) event.event = eventName;
    eventName = undefined;
    dataLines = [];
    return event;
  };

  const processLine = (rawLine: string): SseEvent | null => {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (line === "") return emit();
    if (line.startsWith(":")) return null;
    if (line.startsWith("event:")) {
      eventName = line.slice(6).trim();
      return null;
    }
    if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).replace(/^ /, ""));
      return null;
    }
    return null;
  };

  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    for (;;) {
      const newline = buffer.indexOf("\n");
      if (newline === -1) break;
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      const event = processLine(line);
      if (event) yield event;
    }
  }

  buffer += decoder.decode();
  if (buffer.length > 0) {
    const event = processLine(buffer);
    if (event) yield event;
  }
  const final = emit();
  if (final) yield final;
}

export async function* parseNDJSON(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    for (;;) {
      const newline = buffer.indexOf("\n");
      if (newline === -1) break;
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line) yield line;
    }
  }
  buffer += decoder.decode();
  const tail = buffer.trim();
  if (tail) yield tail;
}
