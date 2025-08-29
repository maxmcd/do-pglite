export interface FileStat {
  size: number;
  mode: number;
  mtime: number;
  ctime: number;
  type: 'file' | 'directory';
}

export interface Filesystem {
  init?(): Promise<{ emscriptenOpts: any }>;
  stat(path: string): FileStat;
  readFile(path: string, offset?: number, length?: number): Uint8Array;
  writeFile(path: string, data: Uint8Array, offset?: number): void;
  mkdir(path: string, options?: { recursive?: boolean }): void;
  readdir(path: string): string[];
  rename(oldPath: string, newPath: string): void;
  unlink(path: string): void;
  rmdir(path: string, options?: { recursive?: boolean }): void;
  truncate(path: string, size: number): void;
  exists(path: string): boolean;
  syncToFs?(): Promise<void>;
  initialSyncFs?(): Promise<void>;
  dumpTar?(): Promise<Blob | File>;
  closeFs?(): Promise<void>;
}

export class DoPgliteFs implements Filesystem {
  private db: any;
  private chunkSize: number;
  private initialized = false;

  constructor(db: any, chunkSize = 64 * 1024) {
    this.db = db;
    this.chunkSize = chunkSize;
  }

  async init(): Promise<{ emscriptenOpts: any }> {
    this.ensureInitialized();
    return {
      emscriptenOpts: {}
    };
  }

  private ensureInitialized() {
    if (!this.initialized) {
      // Initialize tables - no transaction needed for CREATE TABLE IF NOT EXISTS
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS files (
          path TEXT PRIMARY KEY,
          mode INTEGER NOT NULL,
          size INTEGER NOT NULL,
          mtime INTEGER NOT NULL,
          ctime INTEGER NOT NULL,
          type TEXT NOT NULL CHECK (type IN ('file', 'directory'))
        )
      `);
      
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS chunks (
          path TEXT NOT NULL,
          n INTEGER NOT NULL,
          data BLOB NOT NULL,
          PRIMARY KEY (path, n),
          FOREIGN KEY (path) REFERENCES files(path) ON DELETE CASCADE
        )
      `);
      
      this.db.exec(`
        CREATE INDEX IF NOT EXISTS idx_chunks_path_n ON chunks(path, n)
      `);
      
      this.initialized = true;
    }
  }

  private withTxn<T>(fn: () => T): T {
    this.ensureInitialized();
    
    // For now, just execute without explicit transactions
    // Cloudflare DO SQLite has its own transaction handling
    return fn();
  }

  private normalizePath(path: string): string {
    return path.replace(/\/+/g, '/').replace(/\/$/, '') || '/';
  }

  private splitDirBase(path: string): [string, string] {
    const normalized = this.normalizePath(path);
    if (normalized === '/') return ['/', '/'];
    
    const lastSlash = normalized.lastIndexOf('/');
    if (lastSlash === 0) return ['/', normalized.slice(1)];
    
    return [normalized.slice(0, lastSlash), normalized.slice(lastSlash + 1)];
  }

  private ensureParentDirs(path: string): void {
    const [dir] = this.splitDirBase(path);
    if (dir === '/' || this.exists(dir)) return;
    
    this.ensureParentDirs(dir);
    this.mkdir(dir);
  }

  private readChunks(path: string, offset: number, length: number): Uint8Array {
    const startChunk = Math.floor(offset / this.chunkSize);
    const endChunk = Math.floor((offset + length - 1) / this.chunkSize);
    
    const result = new Uint8Array(length);
    let resultOffset = 0;
    
    for (let chunkNum = startChunk; chunkNum <= endChunk; chunkNum++) {
      const stmt = this.db.prepare('SELECT data FROM chunks WHERE path = ? AND n = ?');
      const row = stmt.get(path, chunkNum);
      
      if (!row) {
        const chunkStart = chunkNum * this.chunkSize;
        const chunkEnd = Math.min(chunkStart + this.chunkSize, offset + length);
        const fillSize = Math.max(0, chunkEnd - Math.max(chunkStart, offset));
        resultOffset += fillSize;
        continue;
      }
      
      const chunkData = new Uint8Array(row.data);
      const chunkStart = chunkNum * this.chunkSize;
      const readStart = Math.max(0, offset - chunkStart);
      const readEnd = Math.min(chunkData.length, offset + length - chunkStart);
      const readLength = readEnd - readStart;
      
      if (readLength > 0) {
        result.set(chunkData.slice(readStart, readEnd), resultOffset);
        resultOffset += readLength;
      }
    }
    
    return result.slice(0, resultOffset);
  }

  private writeChunks(path: string, data: Uint8Array, offset: number): void {
    const startChunk = Math.floor(offset / this.chunkSize);
    const endChunk = Math.floor((offset + data.length - 1) / this.chunkSize);
    
    for (let chunkNum = startChunk; chunkNum <= endChunk; chunkNum++) {
      const chunkStart = chunkNum * this.chunkSize;
      const writeStart = Math.max(0, offset - chunkStart);
      const writeEnd = Math.min(this.chunkSize, offset + data.length - chunkStart);
      const dataStart = Math.max(0, chunkStart - offset);
      const dataEnd = dataStart + (writeEnd - writeStart);
      
      let chunkData: Uint8Array;
      
      if (writeStart === 0 && writeEnd === this.chunkSize) {
        chunkData = data.slice(dataStart, dataEnd);
      } else {
        const stmt = this.db.prepare('SELECT data FROM chunks WHERE path = ? AND n = ?');
        const existing = stmt.get(path, chunkNum);
        
        if (existing) {
          chunkData = new Uint8Array(existing.data);
        } else {
          chunkData = new Uint8Array(this.chunkSize);
        }
        
        chunkData.set(data.slice(dataStart, dataEnd), writeStart);
        
        if (writeEnd < this.chunkSize) {
          chunkData = chunkData.slice(0, writeEnd);
        }
      }
      
      const insertStmt = this.db.prepare(`
        INSERT OR REPLACE INTO chunks (path, n, data) VALUES (?, ?, ?)
      `);
      insertStmt.run(path, chunkNum, chunkData);
    }
  }

  stat(path: string): FileStat {
    const normalized = this.normalizePath(path);
    this.ensureInitialized();
    
    const stmt = this.db.prepare('SELECT * FROM files WHERE path = ?');
    const row = stmt.get(normalized);
    
    if (!row) {
      throw new Error(`ENOENT: no such file or directory, stat '${path}'`);
    }
    
    return {
      size: row.size,
      mode: row.mode,
      mtime: row.mtime,
      ctime: row.ctime,
      type: row.type as 'file' | 'directory'
    };
  }

  readFile(path: string, offset = 0, length?: number): Uint8Array {
    const normalized = this.normalizePath(path);
    const stat = this.stat(normalized);
    
    if (stat.type !== 'file') {
      throw new Error(`EISDIR: illegal operation on a directory, read`);
    }
    
    const actualLength = length ?? (stat.size - offset);
    const clampedLength = Math.min(actualLength, stat.size - offset);
    
    if (clampedLength <= 0) return new Uint8Array(0);
    
    return this.withTxn(() => this.readChunks(normalized, offset, clampedLength));
  }

  writeFile(path: string, data: Uint8Array, offset = 0): void {
    const normalized = this.normalizePath(path);
    
    this.withTxn(() => {
      this.ensureParentDirs(normalized);
      
      const now = Date.now();
      let stat: FileStat | null = null;
      
      try {
        stat = this.stat(normalized);
      } catch {}
      
      if (stat && stat.type !== 'file') {
        throw new Error(`EISDIR: illegal operation on a directory, open '${path}'`);
      }
      
      const newSize = Math.max(stat?.size || 0, offset + data.length);
      
      if (!stat) {
        const insertStmt = this.db.prepare(`
          INSERT INTO files (path, mode, size, mtime, ctime, type) 
          VALUES (?, ?, ?, ?, ?, ?)
        `);
        insertStmt.run(normalized, 0o644, newSize, now, now, 'file');
      } else {
        const updateStmt = this.db.prepare(`
          UPDATE files SET size = ?, mtime = ? WHERE path = ?
        `);
        updateStmt.run(newSize, now, normalized);
      }
      
      this.writeChunks(normalized, data, offset);
    });
  }

  mkdir(path: string, options?: { recursive?: boolean }): void {
    const normalized = this.normalizePath(path);
    
    this.withTxn(() => {
      if (this.exists(normalized)) {
        const stat = this.stat(normalized);
        if (stat.type === 'directory') return;
        throw new Error(`EEXIST: file already exists, mkdir '${path}'`);
      }
      
      const [dir] = this.splitDirBase(normalized);
      
      if (!this.exists(dir)) {
        if (options?.recursive) {
          this.mkdir(dir, options);
        } else {
          throw new Error(`ENOENT: no such file or directory, mkdir '${path}'`);
        }
      }
      
      const now = Date.now();
      const insertStmt = this.db.prepare(`
        INSERT INTO files (path, mode, size, mtime, ctime, type) 
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      insertStmt.run(normalized, 0o755, 0, now, now, 'directory');
    });
  }

  readdir(path: string): string[] {
    const normalized = this.normalizePath(path);
    const stat = this.stat(normalized);
    
    if (stat.type !== 'directory') {
      throw new Error(`ENOTDIR: not a directory, scandir '${path}'`);
    }
    
    this.ensureInitialized();
    
    const prefix = normalized === '/' ? '/' : normalized + '/';
    const stmt = this.db.prepare(`
      SELECT path FROM files 
      WHERE path LIKE ? AND path != ? 
      AND substr(path, length(?) + 1) NOT LIKE '%/%'
    `);
    
    const rows = stmt.all(prefix + '%', normalized, prefix);
    
    return rows.map((row: any) => {
      const fullPath = row.path as string;
      return fullPath.slice(prefix.length);
    });
  }

  rename(oldPath: string, newPath: string): void {
    const oldNormalized = this.normalizePath(oldPath);
    const newNormalized = this.normalizePath(newPath);
    
    this.withTxn(() => {
      const oldStat = this.stat(oldNormalized);
      
      if (this.exists(newNormalized)) {
        throw new Error(`EEXIST: file already exists, rename '${oldPath}' -> '${newPath}'`);
      }
      
      this.ensureParentDirs(newNormalized);
      
      if (oldStat.type === 'directory') {
        const prefix = oldNormalized + '/';
        const newPrefix = newNormalized + '/';
        
        const stmt = this.db.prepare(`
          SELECT path FROM files WHERE path = ? OR path LIKE ?
        `);
        const rows = stmt.all(oldNormalized, prefix + '%');
        
        for (const row of rows) {
          const oldChildPath = row.path as string;
          const newChildPath = oldChildPath === oldNormalized 
            ? newNormalized 
            : newPrefix + oldChildPath.slice(prefix.length);
          
          const updateFileStmt = this.db.prepare('UPDATE files SET path = ? WHERE path = ?');
          updateFileStmt.run(newChildPath, oldChildPath);
          
          const updateChunkStmt = this.db.prepare('UPDATE chunks SET path = ? WHERE path = ?');
          updateChunkStmt.run(newChildPath, oldChildPath);
        }
      } else {
        const updateFileStmt = this.db.prepare('UPDATE files SET path = ? WHERE path = ?');
        updateFileStmt.run(newNormalized, oldNormalized);
        
        const updateChunkStmt = this.db.prepare('UPDATE chunks SET path = ? WHERE path = ?');
        updateChunkStmt.run(newNormalized, oldNormalized);
      }
    });
  }

  unlink(path: string): void {
    const normalized = this.normalizePath(path);
    const stat = this.stat(normalized);
    
    if (stat.type === 'directory') {
      throw new Error(`EISDIR: illegal operation on a directory, unlink '${path}'`);
    }
    
    this.withTxn(() => {
      const deleteStmt = this.db.prepare('DELETE FROM files WHERE path = ?');
      deleteStmt.run(normalized);
    });
  }

  rmdir(path: string, options?: { recursive?: boolean }): void {
    const normalized = this.normalizePath(path);
    const stat = this.stat(normalized);
    
    if (stat.type !== 'directory') {
      throw new Error(`ENOTDIR: not a directory, rmdir '${path}'`);
    }
    
    this.withTxn(() => {
      if (options?.recursive) {
        const prefix = normalized + '/';
        const stmt = this.db.prepare(`
          SELECT path FROM files WHERE path = ? OR path LIKE ? ORDER BY length(path) DESC
        `);
        const rows = stmt.all(normalized, prefix + '%');
        
        for (const row of rows) {
          const deleteStmt = this.db.prepare('DELETE FROM files WHERE path = ?');
          deleteStmt.run(row.path);
        }
      } else {
        const children = this.readdir(normalized);
        if (children.length > 0) {
          throw new Error(`ENOTEMPTY: directory not empty, rmdir '${path}'`);
        }
        
        const deleteStmt = this.db.prepare('DELETE FROM files WHERE path = ?');
        deleteStmt.run(normalized);
      }
    });
  }

  truncate(path: string, size: number): void {
    const normalized = this.normalizePath(path);
    const stat = this.stat(normalized);
    
    if (stat.type !== 'file') {
      throw new Error(`EISDIR: illegal operation on a directory, truncate`);
    }
    
    this.withTxn(() => {
      const updateStmt = this.db.prepare('UPDATE files SET size = ?, mtime = ? WHERE path = ?');
      updateStmt.run(size, Date.now(), normalized);
      
      if (size < stat.size) {
        const lastChunk = Math.floor(size / this.chunkSize);
        
        const deleteStmt = this.db.prepare('DELETE FROM chunks WHERE path = ? AND n > ?');
        deleteStmt.run(normalized, lastChunk);
        
        if (size % this.chunkSize !== 0) {
          const partialChunkStmt = this.db.prepare('SELECT data FROM chunks WHERE path = ? AND n = ?');
          const partialRow = partialChunkStmt.get(normalized, lastChunk);
          
          if (partialRow) {
            const remainingBytes = size % this.chunkSize;
            const truncatedData = new Uint8Array(partialRow.data).slice(0, remainingBytes);
            
            const updateChunkStmt = this.db.prepare('UPDATE chunks SET data = ? WHERE path = ? AND n = ?');
            updateChunkStmt.run(truncatedData, normalized, lastChunk);
          }
        }
      }
    });
  }

  exists(path: string): boolean {
    const normalized = this.normalizePath(path);
    this.ensureInitialized();
    
    const stmt = this.db.prepare('SELECT 1 FROM files WHERE path = ? LIMIT 1');
    const row = stmt.get(normalized);
    return !!row;
  }

  syncToFs(): Promise<void> {
    // No-op for our implementation since we're always synced to DO SQLite
    return Promise.resolve();
  }

  initialSyncFs(): Promise<void> {
    // No-op for our implementation
    return Promise.resolve();
  }

  async dumpTar(): Promise<Blob> {
    // For now, return empty tar - could implement actual tar generation
    return new Blob([new Uint8Array(0)]);
  }

  closeFs(): Promise<void> {
    // No-op for our implementation
    return Promise.resolve();
  }
}