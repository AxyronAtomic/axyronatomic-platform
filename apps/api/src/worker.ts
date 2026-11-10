import edge from "./edge-app.ts";

export default {
  fetch(request: Request, env: { NODE_API_ORIGIN?: string }) {
    // Keep this entrypoint typecheckable without importing Cloudflare ambient
    // declarations into the shared Node API TypeScript project.
    return edge.fetch(request, env);
  },
};
