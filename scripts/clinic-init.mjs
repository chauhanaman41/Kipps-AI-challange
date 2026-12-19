import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { openClinicDatabase } from "../src/sql-driver.mjs";
import { ClinicStoreCore } from "../src/clinic/store.mjs";
import { generateClinicSecrets } from "../src/clinic/node-server.mjs";

const clinicDir = path.resolve(process.cwd(), ".local", "clinic");
const dbPath = path.join(clinicDir, "desk.sqlite");
const secretsPath = path.join(clinicDir, "secrets.json");
const rotate = process.argv.includes("--rotate");

fs.mkdirSync(clinicDir, { recursive: true });

if (rotate || !fs.existsSync(secretsPath)) {
  const secrets = generateClinicSecrets();
  fs.writeFileSync(secretsPath, JSON.stringify(secrets, null, 2) + "\n", { mode: 0o600 });
} else {
  // Non-destructively upgrade secrets.json to add missing identitySecret without altering existing keys
  const current = JSON.parse(fs.readFileSync(secretsPath, "utf8"));
  if (!current.identitySecret) {
    current.identitySecret = generateClinicSecrets().identitySecret;
    fs.writeFileSync(secretsPath, JSON.stringify(current, null, 2) + "\n", { mode: 0o600 });
  }
}

// Tighten Windows ACLs to current user only when available
if (process.platform === "win32") {
  const user = process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\${process.env.USERNAME}` : process.env.USERNAME;
  if (user) {
    try {
      execFileSync("icacls", [secretsPath, "/inheritance:r", "/grant:r", `${user}:(R,W)`], { stdio: "ignore" });
    } catch {
      // Best-effort local ACL hardening
    }
  }
}

const loaded = JSON.parse(fs.readFileSync(secretsPath, "utf8"));
const handle = openClinicDatabase(dbPath);
try {
  const store = new ClinicStoreCore({ sql: handle.sql, secret: loaded.signingSecret });
  const health = store.getHealth();
  console.log(
    JSON.stringify({
      ok: true,
      initialized: true,
      dbPath,
      secretsPath,
      schema: health.schema,
      mode: health.mode,
      note: "Keys generated in protected .local/clinic/secrets.json (never logged). Use scripts/clinic-access.ps1 for local access."
    })
  );
} finally {
  handle.close();
}
