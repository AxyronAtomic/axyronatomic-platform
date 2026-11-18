import { randomBytes, createHash } from "node:crypto";
import bcrypt from "bcryptjs";

export function hashPassword(pw: string) { return bcrypt.hashSync(pw, 11); }
export function verifyPassword(pw: string, hash: string) { return bcrypt.compareSync(pw, hash); }
export function hashPasswordAsync(pw: string) { return bcrypt.hash(pw, 11); }
export function verifyPasswordAsync(pw: string, hash: string) { return bcrypt.compare(pw, hash); }
export function makeToken() { return randomBytes(32).toString("hex"); }
export function hashToken(token: string) { return createHash("sha256").update(token).digest("hex"); }
