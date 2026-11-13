import { createHash } from "node:crypto";
import { decision, requireText, type LayerDecision, type LayerRequest } from "./types.ts";

export interface KnowledgeItem {
  id: string;
  text: string;
  provenance: string;
  approved: boolean;
  domain?: string;
}

export class RagLayer {
  private readonly items = new Map<string, KnowledgeItem>();
  constructor(initial: readonly KnowledgeItem[] = [], private readonly topK = 5) {
    if (!Number.isSafeInteger(topK) || topK < 1) throw new Error("rag_top_k_must_be_positive");
    for (const item of initial) this.add(item);
  }

  add(item: KnowledgeItem): void {
    if (item.approved !== true) throw new Error("rag_item_not_approved");
    if (!/^(https:\/\/|record:|urn:)/.test(item.provenance)) throw new Error("rag_item_provenance_not_verifiable");
    if (!item.text.trim()) throw new Error("rag_item_text_required");
    this.items.set(item.id, { ...item });
  }

  evaluate(request: LayerRequest): LayerDecision {
    if (request.action !== "rag.query") return decision("RAG", "SKIP", "action_not_handled");
    try {
      const query = requireText(request.payload.query, "rag_query");
      const topK = request.payload.top_k ?? this.topK;
      if (typeof topK !== "number" || !Number.isSafeInteger(topK) || topK < 1 || topK > 50) throw new Error("rag_top_k_invalid");
      const terms = new Set(words(query));
      if (terms.size === 0) throw new Error("rag_query_has_no_terms");
      const scored = [...this.items.values()].map(item => {
        const itemTerms = new Set(words(item.text));
        const overlap = [...terms].filter(term => itemTerms.has(term)).length;
        return { score: overlap / Math.max(1, terms.size), item };
      }).filter(entry => entry.score > 0).sort((a, b) => b.score - a.score || a.item.id.localeCompare(b.item.id));
      const results = scored.slice(0, topK).map(({ score, item }) => ({
        id: item.id, text: item.text, provenance: item.provenance,
        domain: item.domain ?? "unspecified", score: Number(score.toFixed(6)),
        sha256: createHash("sha256").update(item.text).digest("hex"),
      }));
      return decision("RAG", "OK", "grounded_context_retrieved", {
        results, approvedOnly: true, grounded: results.length > 0,
      });
    } catch (error) {
      return decision("RAG", "BLOCKED", errorMessage(error));
    }
  }
}

function words(text: string): string[] {
  return text.toLowerCase().match(/[a-z0-9_]{2,}/g) ?? [];
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
