## Prompt for Claude Code

You are an expert TypeScript engineer. Implement a **custom filesystem for
PGlite** that persists data inside a **Cloudflare Durable Object (DO)** using
the DO’s **SQLite-backed storage with a synchronous SQL API**. The filesystem
must be pluggable via `PGlite.create({ fs })`. PGlite exposes an
`fs?: Filesystem` hook for providing a custom VFS; consult its docs to match the
required interface and semantics. (Refs: PGlite `fs` option and Filesystems
overview. Also note PGlite runs queries synchronously and expects a POSIX-like
file API.) ([pglite.dev][1])

Cloudflare Durable Objects now support a **SQLite storage backend** with a
synchronous SQL API (operations complete before the returned promise resolves).
Use that to implement the filesystem’s durability, **not** KV. (Refs: Cloudflare
blog and docs on SQLite-backed Durable Objects & storage API.)
([The Cloudflare Blog][2], [Cloudflare Docs][3])

### Goals

- Provide a class `DoPgliteFs` that implements the PGlite `Filesystem`
  interface.
- Persist all file metadata and contents inside the DO’s SQLite store.
- Support **synchronous semantics during query execution**: reads/writes must be
  immediately visible to the same DO instance and durable (within the DO’s
  SQLite transaction) before returning.
- Optimize for many small files (Postgres data dir layout).

### Core design

- Inside the Durable Object, create a small SQLite schema:

  - `files(path TEXT PRIMARY KEY, mode INTEGER, size INTEGER, mtime INTEGER, ctime INTEGER)`
  - `chunks(path TEXT, n INTEGER, data BLOB, PRIMARY KEY (path, n))`
  - Optional: `dirs(path TEXT PRIMARY KEY)` for quick `readdir`.
- Store file contents in **fixed-size chunks** (e.g., 64 KiB) so random writes
  are efficient and to avoid oversized row limits.
- Implement these FS ops (align names to PGlite’s `Filesystem`):

  - `stat(path) -> { size, mode, mtime, ctime, type }`
  - `readFile(path, offset, length) -> Uint8Array`
  - `writeFile(path, data, offset)` (create if missing; update size/mtime)
  - `mkdir(path, { recursive })`
  - `readdir(path) -> string[]`
  - `rename(oldPath, newPath)` (atomic within a transaction)
  - `unlink(path)` (delete file rows & chunks)
  - `rmdir(path)` (with/without recursive per PGlite’s expectation)
  - `truncate(path, size)`
  - `exists(path) -> boolean`
- **Transactions & sync**:

  - Wrap each FS operation in a **SQLite transaction** to maintain invariants.
  - For multi-step ops (`rename`, `truncate`), ensure atomicity.
  - Avoid async I/O inside critical paths beyond the DO SQL calls.

### Environment & runtime constraints

- Code runs **inside a Durable Object class** (TypeScript). Use the Cloudflare
  Workers SQL API for DO storage (per docs; `env`, `state`, and the DO SQL
  access).
- Expose a Worker that:

  - Routes client requests to the appropriate DO stub.
  - Provides an endpoint to open/close DB instances (if needed).
- The **PGlite instance** should be created **inside the DO** and passed
  `fs: new DoPgliteFs(this.sql)` (or equivalent), where `this.sql` is the DO’s
  SQLite connection object.

### API surface / scaffolding (deliverables)

1. **`filesystem.ts`**

   - `export class DoPgliteFs implements Filesystem { ... }`
   - Constructor accepts a DO SQL handle; optional `chunkSize=64*1024`.
   - Implement all methods listed above.
   - Provide helpers:

     - `normalizePath(path)`, `splitDirBase(path)`, `ensureParentDirs(path)`.
     - `withTxn<T>(fn)`: run a closure inside a BEGIN/COMMIT/ROLLBACK.
     - `readChunks(path, offset, length)`, `writeChunks(path, data, offset)`.
2. **`do.ts` (Durable Object)**

   - `export class PgDo { constructor(state, env) { ... } }`
   - On `fetch()`, lazy-init:

     - `this.db = state.storage.sql` (or equivalent per latest docs).
     - Create tables on first run.
     - Create a **single PGlite** instance bound to `new DoPgliteFs(this.db)`.
   - Expose minimal RPC endpoints:

     - `POST /query { sql: string, params?: any[] }` → proxy to `pg.query`.
     - `POST /dump` → calls `pg.dumpDataDir()` (sanity check).
3. **`worker.ts`**

   - Router that:

     - Gets a DO id via `env.PG_DO.idFromName(name)` and forwards requests.
4. **`example.ts`**

   - Shows how to connect, create tables, insert/select, restart Worker, and
     confirm persistence.
5. **Tests**

   - Unit tests for path ops & chunk read/write/rename/truncate.
   - Integration test: run a sequence of PGlite queries, restart DO, verify data
     survives.
   - Concurrency smoke test: sequential requests to same DO (no parallel DO
     execution), ensure FS invariants hold.

### Implementation specifics

- **Chunking math**: compute `startChunk = floor(offset / chunkSize)` and
  `endChunk = floor((offset + length - 1) / chunkSize)`. Partial chunk
  reads/writes should read-modify-write only affected rows.
- **Stat & dirs**:

  - Maintain `dirs` by inserting each path’s parent directories for quick
    `readdir`.
  - `readdir('/foo')` returns immediate children by prefix query on
    `files`/`dirs`.
- **Rename**:

  - For directories, rename all descendants by updating their `path` prefix in a
    single transaction.
- **Performance**:

  - Use prepared statements and transactions liberally.
  - Consider an index on `chunks(path, n)`.
- **Limits & notes**:

  - We rely on DO’s **synchronous** SQL semantics to satisfy PGlite’s sync
    expectations during query execution. (Refs: Cloudflare docs/blog.)
    ([The Cloudflare Blog][2], [Cloudflare Docs][4])
  - If you discover a mismatch, provide a fallback “memory cache + commit after
    query” mode behind a `relaxedDurability` flag (mirroring PGlite’s IndexedDB
    approach). ([pglite.dev][5])

### Type definitions & wiring

- Add a minimal `Filesystem` TypeScript interface stub matching PGlite’s docs.
  Where ambiguous, infer from the built-ins (stat fields, error throwing
  behavior, etc.). (Refs: PGlite Filesystems & API.) ([pglite.dev][5])
- Show initialization example:

  ```ts
  import { PGlite } from "@electric-sql/pglite";
  import { DoPgliteFs } from "./filesystem";

  // inside the Durable Object:
  this.pg = await PGlite.create({ fs: new DoPgliteFs(this.db) });
  ```
- Ensure build uses `wrangler.toml` with a DO binding and SQLite-enabled
  namespace per current docs. ([Cloudflare Docs][3])

### Acceptance criteria

- `CREATE TABLE t(x int); INSERT ...; SELECT ...;` works through PGlite with the
  DO-backed FS.
- Database state persists across DO restarts/redeploys.
- `rename`, `truncate`, and `readdir` behave correctly.
- Large write test (e.g., 5–20 MB across many files) completes without timeouts.
- No async I/O is awaited between `pg` call start and return, aside from the
  DO’s synchronous SQL ops.

Produce:

- Complete code for `filesystem.ts`, `do.ts`, `worker.ts`, `example.ts`, plus a
  small vitest suite.
- Short README with setup/run/test instructions.

---

If you want, I can also tailor this to your exact routing style (RPC vs. HTTP
JSON), chunk size, or add a “checkpoint” API for snapshots.

[1]: https://pglite.dev/docs/api?utm_source=chatgpt.com "PGlite API"
[2]: https://blog.cloudflare.com/sqlite-in-durable-objects/?utm_source=chatgpt.com "Zero-latency SQLite storage in every Durable Object"
[3]: https://developers.cloudflare.com/durable-objects/get-started/?utm_source=chatgpt.com "Getting started · Cloudflare Durable Objects docs"
[4]: https://developers.cloudflare.com/durable-objects/api/storage-api/?utm_source=chatgpt.com "Durable Object Storage"
[5]: https://pglite.dev/docs/filesystems?utm_source=chatgpt.com "Filesystems"
