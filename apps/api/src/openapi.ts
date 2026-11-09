export const openApiLite = {
  openapi: "3.1.0",
  info: { title: "AXYRON ATOMIC API (dev)", version: "0.1.0" },
  servers: [{ url: "https://axyronatomic.com" }],
  paths: {
    "/api/health": { get: { security: [] } },
    "/api/inference/status": { get: { security: [] } },
    "/api/auth/register": { post: { security: [] } },
    "/api/auth/login": { post: { security: [] } },
    "/api/auth/me": { get: { security: [{ bearerAuth: [] }] } },
    "/api/billing/credits": { get: { security: [{ bearerAuth: [] }] } },
    "/api/chat/conversations": { get: { security: [{ bearerAuth: [] }] }, post: { security: [{ bearerAuth: [] }] } },
    "/api/admin/summary": { get: { security: [{ bearerAuth: [] }] } },
    "/api/webhooks/qvapay": { post: { security: [] } }
  },
  components: { securitySchemes: { bearerAuth: { type: "http", scheme: "bearer" } } }
};
