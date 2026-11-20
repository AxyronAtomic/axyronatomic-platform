import type {
  AeePlanTaskRecord,
} from "@axyron/aee-contracts";
import { hashCanonical } from "../governance/canonical.ts";

const MAX_RESULT_BYTES = 256 * 1024;

export interface AeeResultVerification {
  verified: boolean;
  reason: string;
  resultHash: string;
  checks: Record<string, boolean>;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

/**
 * Result verification is intentionally structural and deterministic. Policy,
 * evidence and human approval gates remain separate boundaries.
 */
export class AeeResultVerifier {
  verify(task: Pick<AeePlanTaskRecord, "title" | "verification">, result: unknown): AeeResultVerification {
    const checks: Record<string, boolean> = {};
    checks.isObject = isPlainRecord(result);
    if (!checks.isObject) {
      return { verified: false, reason: "result_not_plain_object", resultHash: "", checks };
    }
    const record = result as Record<string, unknown>;
    let resultHash = "";
    try {
      resultHash = hashCanonical(record);
      checks.bounded = Buffer.byteLength(JSON.stringify(record), "utf8") <= MAX_RESULT_BYTES;
      checks.nonEmpty = Object.keys(record).length > 0;
      checks.modeDeclared = typeof record.mode === "string";
      checks.hasChecks = isPlainRecord(record.checks);
      checks.checksAreBooleans = isPlainRecord(record.checks)
        && Object.values(record.checks).every((value) => typeof value === "boolean");
      for (const field of task.verification.requiredResultFields) {
        checks[`field_${field}`] = Object.hasOwn(record, field);
      }
      if (task.verification.required) {
        checks.okTrue = record.ok === true;
      }
    } catch {
      checks.canonicalizable = false;
      return { verified: false, reason: "result_not_canonical", resultHash: "", checks };
    }
    const verified = Object.values(checks).every(Boolean);
    return {
      verified,
      reason: verified ? "result_contract_satisfied" : "result_contract_violation",
      resultHash,
      checks,
    };
  }

  seal(result: Readonly<Record<string, unknown>>, resultHash: string): Record<string, unknown> {
    if (!/^[a-f0-9]{64}$/i.test(resultHash)) throw new Error("invalid_result_hash");
    return { ...result, resultHash };
  }

  static hashResult(result: Readonly<Record<string, unknown>>): string {
    const { resultHash: _ignored, ...envelope } = result;
    return hashCanonical(envelope);
  }
}
