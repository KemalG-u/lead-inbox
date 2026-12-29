import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, type TestContext } from "node:test";
import { createDispatcher } from "../src/http.ts";
import { Inbox } from "../src/inbox.ts";

const host = "127.0.0.1:3000";
const origin = "http://" + host;
const lead = { name: "June Vale", email: "june@example.test", message: "We need a new website next month." };

function setup(t: TestContext, options: ConstructorParameters<typeof Inbox>[1] = {}) {
  const inbox = new Inbox(":memory:", options);
  t.after(() => inbox.close());
  const secret = randomUUID();
  const dispatch = createDispatcher(inbox, secret);
  const get = (url: string) => dispatch({ method: "GET", url, headers: { host }, body: [] });
  const webhook = (data: unknown, headers = {}) => dispatch({
    method: "POST", url: "/webhook/lead",
    headers: { host, "x-webhook-secret": secret, "content-type": "application/json", ...headers },
    body: [Buffer.from(typeof data === "string" ? data : JSON.stringify(data))],
  });
  const act = (id: number, version: number, action: string, draft?: string, headers = {}) => {
    const form = new URLSearchParams({ id: String(id), version: String(version), action });
    if (draft !== undefined) form.set("draft", draft);
    return dispatch({
      method: "POST", url: "/action",
      headers: { host, origin, "content-type": "application/x-www-form-urlencoded", ...headers },
      body: [Buffer.from(form.toString())],
    });
  };
  return { inbox, get, webhook, act, secret };
}

test("webhook authenticates before parsing and never logs credentials", async (t) => {
  const { inbox, webhook, secret } = setup(t);
  assert.throws(() => createDispatcher(inbox, "  "), /WEBHOOK_SECRET/);
  const wrong = randomUUID();
  const refused = await webhook("{", { "x-webhook-secret": wrong });
  assert.equal(refused.status, 401);
  assert.equal((await webhook(lead, { "x-webhook-secret": undefined })).status, 401);
  const snapshot = inbox.snapshot();
  assert.equal(snapshot.leads.length, 0);
  assert.equal(snapshot.audit.length, 2);
  for (const value of [wrong, secret]) assert.ok(!JSON.stringify([refused, snapshot]).includes(value));
});

test("invalid payloads, unsupported media and oversized requests leave the inbox empty", async (t) => {
  const { inbox, webhook } = setup(t);
  for (const bad of ["{", null, [], {}, { ...lead, name: " " }, { ...lead, email: "bad" },
    { ...lead, message: 7 }, { ...lead, message: "a".repeat(2001) }]) {
    assert.equal((await webhook(bad)).status, 400);
  }
  assert.equal((await webhook(lead, { "content-type": "text/plain" })).status, 415);
  assert.equal((await webhook("a".repeat(16385))).status, 413);
  assert.equal(inbox.snapshot().leads.length, 0);
});

test("concurrent normalized duplicates produce one lead and preserve the original", async (t) => {
  const { inbox, webhook } = setup(t);
  const results = await Promise.all([webhook(lead), webhook({ ...lead, email: " JUNE@EXAMPLE.TEST " })]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 201]);
  const [saved] = inbox.snapshot().leads;
  assert.equal(inbox.snapshot().leads.length, 1);
  for (const r of results) assert.deepEqual(JSON.parse(r.body), { id: saved.id, duplicate: r.status === 200 });
  assert.equal(saved.email, lead.email);
  assert.equal(saved.status, "pending");
  assert.equal(saved.stage, "new");
  assert.ok(saved.score > 0 && saved.score <= 100 && saved.reason && saved.draft);
  assert.equal((await webhook({ ...lead, message: "Replacement" })).status, 200);
  assert.equal(inbox.snapshot().leads[0].message, lead.message);
});

test("local actions require a matching, allowed origin and a current version", async (t) => {
  const { inbox, act } = setup(t);
  const { id } = await inbox.ingest(lead);
  for (const headers of [{ origin: undefined }, { origin: "https://example.test" },
    { host: "example.test", origin: "http://example.test" }]) {
    assert.equal((await act(id, 1, "approve", "No.", headers)).status, 403);
  }
  assert.equal((await act(id, 1, "edit", "  ")).status, 400);
  const edit = await act(id, 1, "edit", "My answer.");
  assert.equal(edit.status, 303);
  assert.equal(edit.headers.Location, `/?lead=${id}#review`);
  assert.equal((await act(id, 1, "approve", "Stale answer.")).status, 409);
  assert.equal(inbox.snapshot().leads[0].draft, "My answer.");
  assert.equal((await act(id, 2, "reject")).status, 303);
  assert.equal((await act(id, 3, "approve", "Too late.")).status, 409);
  assert.equal(inbox.snapshot().leads[0].status, "rejected");
});

test("only a frozen approval can be sent once, then stages advance in order", async (t) => {
  const { inbox, act } = setup(t);
  const { id } = await inbox.ingest(lead);
  const current = () => inbox.snapshot().leads[0];
  const post = (action: string, draft?: string) => act(id, current().version, action, draft);
  assert.equal((await post("send")).status, 409);
  assert.equal((await post("advance")).status, 409);
  assert.equal((await post("approve", "Initial.")).status, 303);
  assert.equal((await post("edit", "Changed.")).status, 303);
  assert.equal(current().status, "pending");
  assert.equal((await post("send")).status, 409);
  assert.equal((await post("approve", "Final.")).status, 303);
  assert.equal((await post("send", "Substitute.")).status, 400);
  assert.equal((await post("send")).status, 303);
  assert.equal(current().draft, "Final.");
  assert.equal(current().status, "sent");
  assert.equal(current().stage, "contacted");
  assert.equal((await post("send")).status, 409);
  for (const stage of ["qualified", "closed"]) {
    assert.equal((await post("advance")).status, 303);
    assert.equal(current().stage, stage);
  }
  assert.equal((await post("advance")).status, 409);
  assert.equal(inbox.snapshot().audit.filter(a => a.action === "Mock sent").length, 1);
});

test("textarea CRLF counts as one character at the 4,000-character boundary", async (t) => {
  const { inbox, act } = setup(t);
  const { id } = await inbox.ingest(lead);
  const draft = "a".repeat(3998) + "\nb";
  const encoded = draft.replace("\n", "\r\n");
  assert.equal((await act(id, 1, "edit", encoded)).status, 303);
  assert.equal(inbox.snapshot().leads[0].draft, draft);
  assert.equal((await act(id, 2, "approve", encoded + "c")).status, 400);
  assert.equal(inbox.snapshot().leads[0].status, "pending");
});

test("the sixth concurrent send is blocked until the rolling hour expires", async (t) => {
  let now = Date.UTC(2026, 0, 1, 9, 47);
  const { inbox, act } = setup(t, { now: () => now });
  const ids: number[] = [];
  for (let i = 0; i < 6; i++) {
    const { id } = await inbox.ingest({ ...lead, email: `person${i}@example.test` });
    ids.push(id);
    assert.equal((await act(id, 1, "approve", "Ready.")).status, 303);
  }
  const responses = await Promise.all(ids.map(id => act(id, 2, "send")));
  assert.deepEqual(responses.map(r => r.status).sort(), [303, 303, 303, 303, 303, 429]);
  assert.equal(inbox.snapshot().sentLastHour, 5);
  const waiting = ids[responses.findIndex(r => r.status === 429)];
  now += 3_599_999;
  assert.equal((await act(waiting, 2, "send")).status, 429);
  now += 2;
  assert.equal((await act(waiting, 2, "send")).status, 303);
  assert.equal(inbox.snapshot().sentLastHour, 1);
});

test("HTML renders message and textarea content as text, including closing tags", async (t) => {
  const { get, inbox, act } = setup(t);
  const script = "<script>alert(9)</script>";
  const { id } = await inbox.ingest({ ...lead, message: script });
  assert.equal((await act(id, 1, "edit", "</textarea>" + script)).status, 303);
  const page = await get("/?lead=" + id);
  assert.equal(page.status, 200);
  assert.ok(!page.body.includes(script));
  assert.match(page.body, /&lt;script&gt;alert\(9\)&lt;\/script&gt;/);
  assert.match(page.body, /<textarea[^>]*>\s*&lt;\/textarea&gt;&lt;script&gt;/);
  assert.match(page.headers["Content-Security-Policy"], /default-src 'none'/);
  assert.match((await get("/style.css")).headers["Content-Type"], /^text\/css/);
});

test("unexpected triage errors do not expose internals or save a partial lead", async (t) => {
  const { inbox, webhook } = setup(t, { triage: async () => { throw new Error("internal failure detail"); } });
  const response = await webhook(lead);
  assert.equal(response.status, 502);
  assert.equal(inbox.snapshot().leads.length, 0);
  assert.doesNotMatch(JSON.stringify([response, inbox.snapshot()]), /internal failure detail/);
});
