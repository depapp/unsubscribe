import type { GenerateRequest } from "./openui/prompt";
import type { Event } from "../server/monid";

const API_URL: string = import.meta.env.VITE_API_URL ?? "/api/generate";
const EVENT = "\u001e";

/** Strips the Gateway's `]]>openui:` envelope and any code fence, leaving plain OpenUI Lang. */
export function clean(text: string): string {
  const end = text.search(/^\]\]>openui:(?:end|scripts)/m);
  return (end < 0 ? text : text.slice(0, end))
    .split("\n")
    .filter((line) => !/^\s*(?:```|\]\]>)/.test(line))
    .join("\n")
    .replace(/\n?\]{1,2}$/, "")
    .trim();
}

/** Splits the stream so far into event lines and program text. A trailing partial event line is held back. */
export function split(raw: string): { events: Event[]; program: string } {
  const events: Event[] = [];
  const program: string[] = [];
  const lines = raw.split("\n");
  lines.forEach((line, i) => {
    if (!line.startsWith(EVENT)) return void program.push(line);
    if (i === lines.length - 1) return;
    try {
      events.push(JSON.parse(line.slice(1)) as Event);
    } catch {
      // A malformed event is dropped; the program is unaffected.
    }
  });
  return { events, program: program.join("\n") };
}

/** Streams one answer. onEvent sees each event once, in order; onText sees the program so far. */
export async function stream(req: GenerateRequest, onEvent: (e: Event) => void, onText: (soFar: string) => void, signal: AbortSignal): Promise<string> {
  const res = await fetch(API_URL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(req), signal });
  if (!res.ok || !res.body) {
    const detail = await res.text().catch(() => "");
    throw new Error(res.status === 429 ? "Too many requests. Try again in a minute." : detail.slice(0, 200) || `The server answered ${res.status}.`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let raw = "", seen = 0, program = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    raw += decoder.decode(value, { stream: true });
    const part = split(raw);
    for (const e of part.events.slice(seen)) {
      if (e.t === "fail") throw new Error(e.text);
      onEvent(e);
    }
    seen = part.events.length;
    program = clean(part.program);
    if (program) onText(program);
  }
  return program;
}
