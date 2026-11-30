/**
 * FE-P2-011 / FE-P2-012: every API operation the screens name exists in the bundled OpenAPI
 * contract with that method and that exact path template. A typo, a renamed path parameter
 * (FE-P1-001) or a removed endpoint fails here instead of on a user's screen.
 */
import { describe, expect, it } from "vitest";
import spec from "../api/openapi.json";
import { AUDITED_OPERATIONS } from "../api/auditedOperations";

const paths = (spec as unknown as { paths: Record<string, Record<string, unknown>> }).paths;
const sources = import.meta.glob(["../modules/*.tsx", "../pages/*.tsx", "../app/*.tsx", "../kit/*.ts*"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;

const has = (method: string, path: string) => !!paths[`/api/v1${path}`]?.[method.toLowerCase()];
const line = (src: string, index: number) => src.slice(0, index).split("\n").length;

function collect() {
  const ops: { file: string; line: number; method: string; path: string }[] = [];
  for (const [file, src] of Object.entries(sources)) {
    for (const m of src.matchAll(/method: "(GET|POST|PUT|PATCH|DELETE)", path: "([^"]+)"/g)) ops.push({ file, line: line(src, m.index!), method: m[1], path: m[2] });
    for (const m of src.matchAll(/editAction\("([^"]+)"(?:, "[^"]*")?(?:, "[^"]*")?(?:, "(PUT|PATCH)")?/g)) ops.push({ file, line: line(src, m.index!), method: m[2] ?? "PATCH", path: m[1] });
    for (const m of src.matchAll(/inlineEdit\("([^"]+)"/g)) ops.push({ file, line: line(src, m.index!), method: "PATCH", path: m[1] });
    for (const m of src.matchAll(/call(?:<[^>]+>)?\("(GET|POST|PUT|PATCH|DELETE)", "([^"]+)"/g)) ops.push({ file, line: line(src, m.index!), method: m[1], path: m[2] });
    for (const m of src.matchAll(/api\.(GET|POST|PUT|PATCH|DELETE)\("\/api\/v1([^"]+)"/g)) ops.push({ file, line: line(src, m.index!), method: m[1], path: m[2] });
  }
  return ops;
}

describe("API contract", () => {
  const ops = collect();

  it("finds the screens' operations", () => {
    expect(ops.length).toBeGreaterThan(200);
  });

  it("every named operation exists with that method and path template", () => {
    // Audit-evidenced operations absent from the bundled snapshot are allowed only through the explicit list.
    const audited = (o: { method: string; path: string }) => AUDITED_OPERATIONS.some((a) => a.method === o.method && a.path === o.path);
    const missing = ops.filter((o) => !has(o.method, o.path) && !audited(o)).map((o) => `${o.file}:${o.line} ${o.method} ${o.path}`);
    expect(missing).toEqual([]);
  });

  it("every list, panel, detail and create path exists in the contract", () => {
    const missing: string[] = [];
    let checked = 0;
    for (const [file, src] of Object.entries(sources)) {
      if (!file.includes("/modules/")) continue;
      for (const m of src.matchAll(/<(ListPage|Panel|QueryView|DetailPage|CreatePage|SchemaForm)\b[^>]*?\spath="([^"]+)"/g)) {
        const method = m[1] === "CreatePage" ? "POST" : m[1] === "SchemaForm" ? null : "GET";
        const ok = method ? has(method, m[2]) : !!paths[`/api/v1${m[2]}`];
        checked += 1;
        if (!ok) missing.push(`${file}:${line(src, m.index!)} ${m[1]} ${m[2]}`);
      }
    }
    expect(checked).toBeGreaterThan(120);
    expect(missing).toEqual([]);
  });

  it("the payment-term edit uses the contract's {term_id} template (FE-P1-001)", () => {
    expect(has("PATCH", "/ref/payment-terms/{term_id}")).toBe(true);
    expect(ops.some((o) => o.path === "/ref/payment-terms/{payment_term_id}")).toBe(false);
  });

  it("audited extra operations stay few, evidenced and truly outside the bundled contract", () => {
    expect(AUDITED_OPERATIONS.length).toBeLessThanOrEqual(5);
    for (const op of AUDITED_OPERATIONS) {
      expect(op.evidence).toMatch(/Audit Stage/);
      expect(has(op.method, op.path)).toBe(false);
    }
  });
});
