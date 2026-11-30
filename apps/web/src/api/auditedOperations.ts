/**
 * Operations used by the frontend that are NOT in the bundled src/api/openapi.json but whose method, path,
 * request schema, response schema and permission are recorded in docs/BACKEND_FRONTEND_COMPATIBILITY_AUDIT.md
 * (Stage 4 row and Stage 12 handler ledger). Each one is used only where its request body is either empty or a
 * schema that IS in the bundled contract. Remove an entry once a reviewed OpenAPI export includes the operation.
 *
 * Keep this list short: adding an operation here without that evidence defeats the contract test.
 */
export const AUDITED_OPERATIONS: readonly { method: string; path: string; evidence: string }[] = [
  { method: "POST", path: "/admin/users/invite", evidence: "Audit Stage 4: body UserIn → 201 UserOut, 422; Stage 12: permission admin (admin/users.py:238)" },
  { method: "POST", path: "/admin/users/{user_id}/reset-password", evidence: "Audit Stage 4: no JSON body, 200/422; Stage 12: permission admin (admin/users.py:257)" },
];
