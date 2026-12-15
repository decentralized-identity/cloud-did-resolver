/**
 * Stand-in for the Workers runtime's `cloudflare:workers` module under vitest (Node has no such module). Only what
 * src/index.ts uses: WorkerEntrypoint, which keeps the ctx and env it is constructed with, as the runtime's does.
 */
export class WorkerEntrypoint<Env = unknown> {
  protected ctx: ExecutionContext;
  protected env: Env;
  constructor(ctx: ExecutionContext, env: Env) {
    this.ctx = ctx;
    this.env = env;
  }
}
