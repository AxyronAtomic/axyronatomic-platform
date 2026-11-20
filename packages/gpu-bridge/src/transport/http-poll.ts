export interface WorkerTransport { poll(authorization: string, workerSessionId: string): Promise<unknown | null>; report(authorization: string, envelope: unknown): Promise<unknown>; }
export class SimulatedHttpPollingTransport implements WorkerTransport {
  constructor(private readonly queue: unknown[] = [], public readonly sent: Array<{ authorization: string; envelope: unknown }> = []) {}
  async poll(_authorization: string, _workerSessionId: string) { return this.queue.shift() ?? null; }
  async report(authorization: string, envelope: unknown) { this.sent.push({ authorization, envelope }); return { ok: true }; }
}
