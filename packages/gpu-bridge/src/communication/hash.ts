/** Portable SHA-256 for integrity/equality in protocol payloads. Uses WebCrypto when available, Node crypto fallback. */
export async function sha256HexPortable(input: string | Uint8Array): Promise<string> {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  const subtle = (globalThis as any).crypto?.subtle;
  if (subtle?.digest) {
    const buf = await subtle.digest("SHA-256", bytes);
    return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
  }
  const { createHash } = await import("node:crypto");
  return createHash("sha256").update(bytes).digest("hex");
}
