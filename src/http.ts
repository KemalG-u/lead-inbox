import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import type { IncomingHttpHeaders } from "node:http";
import { InboxError, type Inbox } from "./inbox.ts";
import { renderPage } from "./page.ts";

const css = readFileSync(new URL("./style.css", import.meta.url), "utf8");
const digest = (text: string) => createHash("sha256").update(text).digest();
const hosts = new Set(["127.0.0.1:3000", "localhost:3000"]);
const securityHeaders = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
  "Content-Security-Policy": "default-src 'none'; style-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
};

type Input = {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: AsyncIterable<Uint8Array> | Iterable<Uint8Array>;
};

function reply(status: number, body: string, type = "text/html", extra: Record<string, string> = {}) {
  const headers: Record<string, string> = { ...securityHeaders, "Content-Type": type + "; charset=utf-8", ...extra };
  return { status, body, headers };
}

function json(status: number, data: unknown) {
  return reply(status, JSON.stringify(data), "application/json");
}

async function readBody(req: Input, expected: string, limit: number) {
  const type = req.headers["content-type"]?.split(";")[0].trim().toLowerCase();
  if (type !== expected) throw new InboxError(415, "Unsupported content type.");
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of req.body) {
    size += chunk.length;
    if (size > limit) throw new InboxError(413, "Request too large.");
    chunks.push(chunk);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
  } catch {
    throw new InboxError(400, "Invalid UTF-8.");
  }
}

export function createDispatcher(inbox: Inbox, secret: string) {
  if (!secret.trim()) throw new Error("WEBHOOK_SECRET is required.");
  const expected = digest(secret);
  return async (req: Input) => {
    const { headers, method } = req;
    const host = headers.host;
    if (!host || !hosts.has(host)) return json(403, { error: "Invalid host." });
    const origin = "http://" + host;
    const url = URL.parse(req.url, origin);
    if (!url || url.origin !== origin) return json(400, { error: "Invalid destination." });
    if (method === "GET" && url.pathname === "/style.css") return reply(200, css, "text/css");
    if (method === "GET" && url.pathname === "/") {
      const selected = Number(url.searchParams.get("lead")) || undefined;
      return reply(200, renderPage(inbox.snapshot(), selected));
    }

    const form = url.pathname === "/action";
    if (method !== "POST" || (!form && url.pathname !== "/webhook/lead")) {
      return json(404, { error: "Not found." });
    }

    let selected: number | undefined;
    let submitted = false;
    try {
      if (form) {
        if (headers.origin !== origin) throw new InboxError(403, "Invalid origin.");
        const fields = new URLSearchParams(await readBody(req, "application/x-www-form-urlencoded", 65536));
        const input = Object.fromEntries(fields);
        if (Object.keys(input).length !== fields.size) throw new InboxError(400, "Repeated form field.");
        // Form encoding expands textarea line breaks to CRLF. Match the browser's maxlength count.
        if (input.draft !== undefined) input.draft = input.draft.replace(/\r\n?/g, "\n");
        selected = Number(input.id);
        submitted = true;
        inbox.act(input);
        return reply(303, "", "text/html", { Location: `/?lead=${selected}#review` });
      }

      const key = headers["x-webhook-secret"];
      if (typeof key !== "string" || !timingSafeEqual(digest(key), expected)) {
        throw new InboxError(401, "Unauthorized.");
      }
      const body = await readBody(req, "application/json", 16384);
      let input: unknown;
      try {
        input = JSON.parse(body);
      } catch {
        throw new InboxError(400, "Invalid JSON.");
      }
      submitted = true;
      const result = await inbox.ingest(input);
      return json(result.duplicate ? 200 : 201, result);
    } catch (error) {
      if (!(error instanceof InboxError)) throw error;
      // The domain logs all submitted actions and ingests, including failures.
      if (!submitted) inbox.record(`${form ? "Form" : "Webhook"} refused (${error.status})`);
      if (form && submitted) return reply(error.status, renderPage(inbox.snapshot(), selected, error.message));
      return json(error.status, { error: error.message });
    }
  };
}
