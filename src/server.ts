import { createServer } from "node:http";
import { createDispatcher } from "./http.ts";
import { Inbox } from "./inbox.ts";

const secret = process.env.WEBHOOK_SECRET;
if (!secret?.trim()) throw new Error("Set WEBHOOK_SECRET before starting Lead Inbox.");
const inbox = new Inbox("./leads.sqlite", { seed: true });
const dispatch = createDispatcher(inbox, secret);

const server = createServer(async (req, res) => {
  try {
    const result = await dispatch({
      method: req.method ?? "",
      url: req.url ?? "/",
      headers: req.headers,
      // Keep the socket available for a 413 when we stop reading a large body.
      body: req.iterator({ destroyOnReturn: false }),
    });
    res.writeHead(result.status, result.headers).end(result.body);
  } catch {
    res.writeHead(500, { "Content-Type": "text/plain" }).end("Internal server error.");
  } finally {
    req.resume();
  }
});
server.on("close", () => inbox.close());
server.listen(3000, "127.0.0.1", () => console.log("Lead Inbox ready at http://127.0.0.1:3000"));
