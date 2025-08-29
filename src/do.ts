import { PGlite } from "@electric-sql/pglite";
import { DoPgliteFs } from "./filesystem";

export class PgDo implements DurableObject {
  private state: DurableObjectState;
  private env: any;
  private db: any;
  private pg: PGlite | null = null;

  constructor(state: DurableObjectState, env: any) {
    this.state = state;
    this.env = env;
  }

  async fetch(request: Request): Promise<Response> {
    try {
      await this.ensureInitialized();

      const url = new URL(request.url);

      if (request.method === "POST" && url.pathname === "/query") {
        try {
          const body = await request.json() as { sql?: string; params?: any[] };
          const { sql, params = [] } = body;

          if (!sql) {
            return new Response(JSON.stringify({ error: "Missing sql parameter" }), {
              status: 400,
              headers: { "Content-Type": "application/json" }
            });
          }

          const result = await this.pg!.query(sql, params);

          return new Response(JSON.stringify({
            rows: result.rows,
            fields: result.fields,
            affectedRows: result.affectedRows
          }), {
            headers: { "Content-Type": "application/json" }
          });
        } catch (error: any) {
          return new Response(JSON.stringify({
            error: error.message,
            code: error.code
          }), {
            status: 500,
            headers: { "Content-Type": "application/json" }
          });
        }
      }

    if (request.method === "POST" && url.pathname === "/dump") {
      try {
        const dump = await this.pg!.dumpDataDir();

        return new Response(JSON.stringify({ dump }), {
          headers: { "Content-Type": "application/json" }
        });
      } catch (error: any) {
        return new Response(JSON.stringify({
          error: error.message
        }), {
          status: 500,
          headers: { "Content-Type": "application/json" }
        });
      }
    }

    if (request.method === "GET" && url.pathname === "/health") {
      return new Response(JSON.stringify({
        status: "ok",
        initialized: !!this.pg
      }), {
        headers: { "Content-Type": "application/json" }
      });
    }

      return new Response(JSON.stringify({
        error: "Not found"
      }), {
        status: 404,
        headers: { "Content-Type": "application/json" }
      });
    } catch (error: any) {
      // Catch any initialization or top-level errors
      return new Response(JSON.stringify({
        error: `Server error: ${error.message}`,
        stack: error.stack
      }), {
        status: 500,
        headers: { "Content-Type": "application/json" }
      });
    }
  }

  private async ensureInitialized(): Promise<void> {
    if (this.pg) return;

    this.db = this.state.storage.sql;

    const fs = new DoPgliteFs(this.db);
    await fs.init();

    this.pg = await PGlite.create("/pgdata", {
      fs
    });
  }
}
