import { DatabaseSync } from "node:sqlite";
import { examples } from "./seed.ts";
import { classify, offlineTriage, type Assessment, type Inquiry, type Triage } from "./triage.ts";

export type Lead = Inquiry & Assessment & {
  id: number;
  status: "pending" | "approved" | "rejected" | "sent";
  stage: "new" | "contacted" | "qualified" | "closed";
  version: number;
  createdAt: number;
};
export type Snapshot = {
  leads: Lead[];
  audit: { id: number; leadId: number | null; action: string; at: number }[];
  sentLastHour: number;
  limit: number;
};

const LIMIT = 5;
const HOUR = 3_600_000;

export class InboxError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function required(value: unknown, field: string, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > max ||
      /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value) || /[\uD800-\uDFFF]/u.test(value)) {
    throw new InboxError(400, `${field} must contain 1 to ${max} valid characters.`);
  }
  return value.trim();
}

function inquiry(input: unknown): Inquiry {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new InboxError(400, "Expected a lead object.");
  }
  const fields = input as Record<string, unknown>;
  const name = required(fields.name, "Name", 100);
  const email = required(fields.email, "Email", 254).toLowerCase();
  const message = required(fields.message, "Message", 2000);
  if (/[\r\n\t]/.test(name)) throw new InboxError(400, "Name must fit on one line.");
  const [local, domain, extra] = email.split("@");
  if (!local || !domain || extra !== undefined || local.length > 64 ||
      !/^[a-z0-9!#$%&'*+/=?^_`{|}~.-]+$/.test(local) || /(^\.|\.\.|\.$)/.test(local) ||
      !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain)) {
    throw new InboxError(400, "Enter a valid email address.");
  }
  return { name, email, message };
}

function positiveInt(text: string): number {
  if (typeof text !== "string" || !/^[1-9]\d*$/.test(text) || !Number.isSafeInteger(Number(text))) {
    throw new InboxError(400, "Invalid lead ID or version.");
  }
  return Number(text);
}

export class Inbox {
  #db: DatabaseSync;
  #now: () => number;
  #triage: Triage;
  #inflight = new Map<string, Promise<{ id: number; duplicate: boolean }>>();

  constructor(path: string, options: { now?: () => number; triage?: Triage; seed?: boolean } = {}) {
    this.#db = new DatabaseSync(path);
    this.#now = options.now ?? Date.now;
    this.#triage = options.triage ?? offlineTriage;
    this.#db.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS leads (
        id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, message TEXT NOT NULL,
        score INTEGER NOT NULL CHECK(score BETWEEN 0 AND 100), reason TEXT NOT NULL, draft TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('pending','approved','rejected','sent')),
        stage TEXT NOT NULL CHECK(stage IN ('new','contacted','qualified','closed')),
        version INTEGER NOT NULL DEFAULT 1, createdAt INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS audit (
        id INTEGER PRIMARY KEY, leadId INTEGER REFERENCES leads(id), action TEXT NOT NULL,
        at INTEGER NOT NULL, sent INTEGER NOT NULL DEFAULT 0
      ) STRICT;
      CREATE INDEX IF NOT EXISTS sends ON audit(at) WHERE sent = 1;
    `);
    if (options.seed) this.#write(() => {
      if (this.#db.prepare("SELECT 1 FROM leads LIMIT 1").get()) return;
      const now = this.#now();
      examples.forEach((lead, index) => {
        const at = now - (examples.length - index) ** 2 * 180_000;
        const id = this.#insert(lead, classify(lead), at, lead.status, lead.stage);
        this.#log(id, "Fictional example loaded", at);
      });
    });
  }

  close(): void { this.#db.close(); }

  // Synchronous write transactions keep validation, quota and audit atomic across connections.
  #write<T>(perform: () => T): T {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const result = perform();
      this.#db.exec("COMMIT");
      return result;
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  #log(id: number | null, action: string, at = this.#now(), sent = false): void {
    this.#db.prepare("INSERT INTO audit (leadId, action, at, sent) VALUES (?, ?, ?, ?)")
      .run(id, action, at, Number(sent));
  }

  record(action: string): void { this.#log(null, action); }

  #count(now: number): number {
    return Number(this.#db.prepare("SELECT count(*) AS total FROM audit WHERE sent = 1 AND at > ?")
      .get(now - HOUR)!.total);
  }

  snapshot(): Snapshot {
    return {
      leads: this.#db.prepare("SELECT * FROM leads ORDER BY createdAt DESC, id DESC").all() as Lead[],
      audit: this.#db.prepare("SELECT id, leadId, action, at FROM audit ORDER BY at DESC, id DESC").all() as Snapshot["audit"],
      sentLastHour: this.#count(this.#now()),
      limit: LIMIT,
    };
  }

  #insert(input: Inquiry, assessment: Assessment, at: number,
          status: Lead["status"] = "pending", stage: Lead["stage"] = "new"): number {
    const result = this.#db.prepare(`INSERT INTO leads
      (name, email, message, score, reason, draft, status, stage, createdAt) VALUES (?,?,?,?,?,?,?,?,?)`)
      .run(input.name, input.email, input.message, assessment.score, assessment.reason, assessment.draft, status, stage, at);
    return Number(result.lastInsertRowid);
  }

  #existing(email: string) {
    return this.#db.prepare("SELECT id FROM leads WHERE email = ?").get(email);
  }

  #duplicate(id: number) {
    this.#log(id, "Duplicate ignored");
    return { id, duplicate: true };
  }

  async ingest(input: unknown): Promise<{ id: number; duplicate: boolean }> {
    try {
      const lead = inquiry(input);
      const existing = this.#existing(lead.email);
      if (existing) return this.#duplicate(Number(existing.id));
      const waiting = this.#inflight.get(lead.email);
      if (waiting) return this.#duplicate((await waiting).id);

      const creation = this.#create(lead);
      this.#inflight.set(lead.email, creation);
      try {
        return await creation;
      } finally {
        this.#inflight.delete(lead.email);
      }
    } catch (error) {
      this.record(error instanceof InboxError && error.status === 400 ? "Invalid lead blocked" : "Lead processing failed");
      throw error;
    }
  }

  async #create(lead: Inquiry) {
    let assessment: Assessment;
    try {
      const { score, reason, draft } = await this.#triage({ ...lead });
      if (!Number.isInteger(score) || score < 0 || score > 100) throw new Error();
      assessment = { score, reason: required(reason, "Reason", 500), draft: required(draft, "Draft", 4000) };
    } catch {
      throw new InboxError(502, "Could not prepare a draft. Please try again.");
    }
    return this.#write(() => {
      // Another connection may have saved the same address while triage was running.
      const existing = this.#existing(lead.email);
      if (existing) return this.#duplicate(Number(existing.id));
      const at = this.#now();
      const id = this.#insert(lead, assessment, at);
      this.#log(id, "Lead received", at);
      return { id, duplicate: false };
    });
  }

  act(input: Record<string, string>): void {
    let id: number | null = null;
    const action = input.action;
    const known = ["edit", "approve", "reject", "send", "advance"].includes(action);
    try {
      this.#write(() => {
        if (!known) throw new InboxError(400, "Unknown action.");
        const lead = this.#db.prepare("SELECT * FROM leads WHERE id = ?").get(positiveInt(input.id)) as Lead | undefined;
        if (!lead) throw new InboxError(404, "Lead not found.");
        id = lead.id;
        if (positiveInt(input.version) !== lead.version) {
          throw new InboxError(409, "This lead has changed. Reload before continuing.");
        }
        const at = this.#now();
        let { draft, status, stage } = lead;
        let event: string;
        if (action === "advance") {
          if (status !== "sent" || (stage !== "contacted" && stage !== "qualified")) {
            throw new InboxError(409, "This stage cannot advance.");
          }
          stage = stage === "contacted" ? "qualified" : "closed";
          event = `Stage advanced to ${stage}`;
        } else if (action === "send") {
          if (status !== "approved") throw new InboxError(409, "Approve the draft before sending.");
          if ("draft" in input) throw new InboxError(400, "Send only accepts the saved approved draft.");
          if (this.#count(at) >= LIMIT) throw new InboxError(429, "Five mock sends in the last hour. Try again later.");
          status = "sent";
          if (stage === "new") stage = "contacted";
          event = "Mock sent";
        } else {
          if (status === "sent" || status === "rejected") throw new InboxError(409, "This draft is read-only.");
          if (action === "reject") {
            status = "rejected";
            event = "Draft rejected";
          } else {
            if (action === "approve" && status === "approved") throw new InboxError(409, "Draft already approved.");
            draft = required(input.draft, "Draft", 4000);
            status = action === "approve" ? "approved" : "pending";
            event = action === "approve" ? "Draft approved" : "Draft edited";
          }
        }
        this.#db.prepare("UPDATE leads SET draft = ?, status = ?, stage = ?, version = version + 1 WHERE id = ?")
          .run(draft, status, stage, id);
        this.#log(id, event, at, action === "send");
      });
    } catch (error) {
      const reason = error instanceof InboxError ? error.message : "Processing failed.";
      this.#log(id, `Blocked ${known ? action : "action"}: ${reason}`);
      throw error;
    }
  }
}
