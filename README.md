# DO-PGlite

A custom filesystem implementation for PGlite that persists data in Cloudflare Durable Objects using SQLite-backed storage.

## Overview

This project implements a POSIX-like filesystem interface that allows PGlite (Postgres in WebAssembly) to persist data in Cloudflare Durable Objects. The filesystem uses Cloudflare's new SQLite-backed storage API for durability and synchronous operations.

## Features

- **Custom Filesystem**: Complete implementation of PGlite's `Filesystem` interface
- **Chunked Storage**: Efficient handling of large files using fixed-size chunks (64KB default)
- **Synchronous Operations**: Leverages Cloudflare DO's synchronous SQLite API
- **POSIX Semantics**: Full support for files, directories, and path operations
- **Atomic Operations**: All filesystem operations wrapped in SQLite transactions
- **Performance Optimized**: Designed for Postgres data directory layout

## Architecture

- `DoPgliteFs`: Custom filesystem class implementing PGlite's interface
- `PgDo`: Durable Object class hosting PGlite with the custom filesystem
- `worker.ts`: Cloudflare Worker routing layer
- SQLite Schema:
  - `files`: File metadata (path, mode, size, timestamps, type)
  - `chunks`: File content storage in fixed-size chunks

## Setup

1. Install dependencies:
```bash
npm install
```

2. Run tests:
```bash
npm test
```

3. Start development server:
```bash
npm run dev
```

4. Deploy to Cloudflare:
```bash
npm run deploy
```

## Usage

### Basic Example

```typescript
import { runExample } from "./src/example";

// Run against local development server
await runExample("http://localhost:8787");

// Run against deployed worker
await runExample("https://your-worker.your-subdomain.workers.dev");
```

### API Endpoints

- `POST /query`: Execute SQL queries
  ```json
  { "sql": "SELECT * FROM users", "params": [] }
  ```

- `POST /dump`: Get database dump (if implemented by PGlite)

- `GET /health`: Health check endpoint

### Custom Durable Object Name

Use the `do` query parameter to specify a custom Durable Object instance:
```
https://your-worker.workers.dev/query?do=my-database
```

## Testing

The project uses **real integration testing only** - no mocks! All tests run against actual Cloudflare Durable Objects with `wrangler dev`.

### Integration Tests
- Real Durable Object testing with SQLite storage
- End-to-end SQL query execution through PGlite
- Data persistence across requests
- Multiple DO isolation testing
- Full example workflow validation
- File operations (read, write, truncate) via real filesystem
- Directory operations (mkdir, readdir, rmdir) via real filesystem
- Error handling and edge cases

Run tests with:
```bash
npm test                       # Run integration tests
npm run test:integration       # Same as above
npm run test:integration-script # Standalone integration runner
npm run test:watch             # Watch mode for development
```

**Note**: Tests automatically start and stop `wrangler dev` but may take 30-60 seconds to complete due to worker startup time. This gives you confidence that everything works with real Durable Objects and SQLite storage.

## Implementation Details

### Filesystem Operations

- **Files**: Stored as metadata in `files` table with content in `chunks` table
- **Directories**: Tracked in `files` table with type='directory'
- **Chunking**: Files split into 64KB chunks for efficient random access
- **Transactions**: All operations wrapped in SQLite transactions for consistency

### Performance Considerations

- Prepared statements for all SQL operations
- Indexes on chunk lookup paths
- Minimal async operations during PGlite execution
- Optimized for many small files (typical Postgres layout)

## Requirements

- Node.js 18+
- Cloudflare Workers account
- Wrangler CLI configured

## License

MIT