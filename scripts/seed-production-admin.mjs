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

  if (existing) {
    await pool.query(
      "UPDATE users SET password_hash=$1, role='admin', status='active', email_verified_at=COALESCE(email_verified_at,$2), terms_accepted_at=COALESCE(terms_accepted_at,$2), updated_at=$2 WHERE id=$3",
      [hash, now, existing.id],
    );
    console.log("admin_bootstrap_updated");
  } else {
    await pool.query(
      "INSERT INTO users(id,email,password_hash,role,status,email_verified_at,terms_accepted_at,created_at,updated_at) VALUES($1,$2,$3,'admin','active',$4,$4,$4,$4)",
      [randomUUID(), email, hash, now],
    );
    console.log("admin_bootstrap_created");
  }
} finally {
  await pool.end();
}
