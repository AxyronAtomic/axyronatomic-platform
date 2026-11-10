import edge from "./edge-app.ts";

export default {
  fetch(request: Request, env: { NODE_API_ORIGIN?: string }, ctx: ExecutionContext) {
    return edge.fetch(request, env, ctx);
  },
};
