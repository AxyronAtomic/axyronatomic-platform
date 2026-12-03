import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import pg from "pg";

const email = (process.env.ADMIN_EMAIL || "").trim().toLowerCase();
const password = process.env.ADMIN_PASSWORD || "";

if (!email || !password) {
  console.error("ADMIN_EMAIL and ADMIN_PASSWORD are required");
  process.exit(1);
}

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error("DATABASE_URL is required");
  process.exit(1);
}

const pool = new pg.Pool({ connectionString: databaseUrl });
try {
  const existing = (await pool.query(
    "SELECT id, role, status FROM users WHERE email=$1 LIMIT 1",
    [email],
  )).rows[0];

  const now = new Date();
  const hash = await bcrypt.hash(password, 11);
  let userId = existing?.id;

  if (existing) {
    await pool.query(
      "UPDATE users SET password_hash=$1, role='admin', status='active', email_verified_at=COALESCE(email_verified_at,$2), terms_accepted_at=COALESCE(terms_accepted_at,$2), updated_at=$2 WHERE id=$3",
      [hash, now, existing.id],
    );
    console.log("admin_bootstrap_updated");
  } else {
    userId = randomUUID();
    await pool.query(
      "INSERT INTO users(id,email,password_hash,role,status,email_verified_at,terms_accepted_at,created_at,updated_at) VALUES($1,$2,$3,'admin','active',$4,$4,$4,$4)",
      [userId, email, hash, now],
    );
    console.log("admin_bootstrap_created");
  }

  const freePlanId = "00000000-0000-4000-8000-000000000011";
  const paid = await pool.query(
    `SELECT 1 FROM subscriptions s
     WHERE s.user_id=$1 AND s.status IN ('active','past_due')
       AND s.current_period_end>$2 AND s.plan_id<>$3 LIMIT 1`,
    [userId, now, freePlanId],
  );
  if (!paid.rowCount) {
    await pool.query(
      `INSERT INTO subscriptions(id,user_id,plan_id,status,current_period_end,created_at)
       SELECT $1,$2,id,'active',$3,$4 FROM plans WHERE id=$5
       ON CONFLICT(id) DO NOTHING`,
      ["free:" + userId, userId, new Date("2100-01-01T00:00:00.000Z"), now, freePlanId],
    );
    const assigned = await pool.query("SELECT 1 FROM subscriptions WHERE id=$1 AND user_id=$2 AND plan_id=$3", ["free:" + userId, userId, freePlanId]);
    if (!assigned.rowCount) throw new Error("free_plan_unavailable");
  }
} finally {
  await pool.end();
}
