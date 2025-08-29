import { PgDo } from "./do";

export interface Env {
  PG_DO: DurableObjectNamespace;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    
    const doName = url.searchParams.get("do") || "default";
    
    const doId = env.PG_DO.idFromName(doName);
    const doStub = env.PG_DO.get(doId);
    
    return doStub.fetch(request);
  }
};

export { PgDo };