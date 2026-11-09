import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import crypto from "node:crypto";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ACCOUNTS_DIR = join(__dirname, "..", ".agent-accounts");

function accountFile(agentId) {
  // Sanitize — agentId ends up as a filename, and this whole file only trusts it after this.
  const safe = agentId.replace(/[^a-zA-Z0-9_-]/g, "_");
  return join(ACCOUNTS_DIR, `${safe}.json`);
}

/**
 * Automatic auth — no human ever types a password. One persisted local test account PER agentId (each
 * gets its own file under .agent-accounts/, gitignored), so N agents playing concurrently each keep their
 * own login/character/progress across runs, the same way N different humans would each have their own
 * account rather than sharing one. Every later run for the same agentId reuses that same account.
 */
function loadOrCreateAccount(agentId) {
  const file = accountFile(agentId);
  if (existsSync(file)) {
    return JSON.parse(readFileSync(file, "utf8"));
  }
  mkdirSync(ACCOUNTS_DIR, { recursive: true });
  const account = {
    email: `agent-${agentId.replace(/[^a-zA-Z0-9_-]/g, "_")}-${crypto.randomBytes(4).toString("hex")}@local.test`,
    password: crypto.randomBytes(16).toString("hex"),
  };
  writeFileSync(file, JSON.stringify(account, null, 2));
  return account;
}

export class AuthClient {
  constructor(baseUrl) {
    this.baseUrl = baseUrl.replace(/\/$/, "");
  }

  /** Registers the persisted local account for this agentId if it doesn't exist yet, then logs in. Returns {accessToken, sessionId}. */
  async autoLogin(agentId) {
    const account = loadOrCreateAccount(agentId);

    const registerRes = await fetch(`${this.baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(account),
    });
    // 409 Conflict ("email already registered") is the expected steady state after the first run —
    // not an error, just proof the account already exists.
    if (!registerRes.ok && registerRes.status !== 409) {
      const body = await registerRes.json().catch(() => ({}));
      throw new Error(`register failed (${registerRes.status}): ${body?.message ?? "unknown"}`);
    }

    const loginRes = await fetch(`${this.baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(account),
    });
    if (!loginRes.ok) {
      const body = await loginRes.json().catch(() => ({}));
      throw new Error(`login failed (${loginRes.status}): ${body?.message ?? "unknown"}`);
    }
    const body = await loginRes.json();
    return { accessToken: body.accessToken, sessionId: body.sessionId };
  }
}
