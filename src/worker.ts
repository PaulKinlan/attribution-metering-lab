import { DurableObject } from "cloudflare:workers";
import {
  AttributionLedgerCore,
  type IssueQuoteResult,
  type LedgerEventRow,
  type LedgerSnapshot,
  type LedgerStorageAdapter,
  type UnattributedVisitResult,
  type VerifyClickResult
} from "./ledger-core.ts";
import { handleRouterRequest } from "./router.ts";

export type { LedgerEventRow, LedgerSnapshot };

export class AttributionLedger extends DurableObject<Env> {
  private readonly core: AttributionLedgerCore;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const storageAdapter: LedgerStorageAdapter = {
      exec: <T extends Record<string, unknown> = Record<string, unknown>>(
        query: string,
        ...bindings: unknown[]
      ) =>
        this.ctx.storage.sql.exec<T & Record<string, SqlStorageValue>>(query, ...bindings),
      transactionSync: <T>(fn: () => T) => this.ctx.storage.transactionSync(fn)
    };
    this.core = new AttributionLedgerCore(storageAdapter);
    ctx.blockConcurrencyWhile(async () => {
      this.core.initSchema();
    });
  }

  async issueQuote(params: {
    sessionId: string;
    docId: string;
    spanId: string;
    spanText: string;
    fragmentUrl: string;
    origin: string;
  }): Promise<IssueQuoteResult> {
    return this.core.issueQuote(params);
  }

  async verifyAndRecordClick(params: {
    sessionId: string;
    receipt: string;
    transport?: string;
  }): Promise<VerifyClickResult> {
    return this.core.verifyAndRecordClick(params);
  }

  async recordUnattributedVisit(params: {
    sessionId: string;
    docId: string;
    pathname: string;
  }): Promise<UnattributedVisitResult> {
    return this.core.recordUnattributedVisit(params);
  }

  async getSnapshot(sessionId: string): Promise<LedgerSnapshot> {
    return this.core.getSnapshot(sessionId);
  }

  async resetLedger(sessionId: string): Promise<LedgerSnapshot> {
    return this.core.resetLedger(sessionId);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return handleRouterRequest(request, {
      getLedger(sessionId: string) {
        const id = env.ATTRIBUTION_LEDGER.idFromName(sessionId);
        return env.ATTRIBUTION_LEDGER.get(id);
      },
      fetchAsset(req: Request) {
        return env.ASSETS.fetch(req);
      }
    });
  }
} satisfies ExportedHandler<Env>;
