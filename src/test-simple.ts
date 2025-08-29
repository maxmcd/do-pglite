import { PGlite } from '@electric-sql/pglite';
import wasm from './assets/pglite.wasm';
import fsBinary from './assets/pglite.bin';


globalThis.location = '';


export default {
  async fetch(request: Request): Promise<Response> {
    console.log( fsBinary)
    try {
      console.log('Testing PGlite basic functionality...');
      console.log(wasm)
      // Create PGlite instance with memory filesystem

      const pg = await PGlite.create({
        debug: 1,
        wasmModule: wasm,
        fsBundle: new Blob([fsBinary])
      });
      console.log('✓ PGlite instance created');

      // Test basic query
      const result = await pg.query('SELECT 1 as test');
      console.log('✓ Basic query works:', result.rows[0]);

      // Test creating table and inserting data
      await pg.query('CREATE TABLE test_table (id INTEGER, name TEXT)');
      console.log('✓ Table created');

      await pg.query('INSERT INTO test_table VALUES (1, $1)', ['Hello PGlite']);
      console.log('✓ Data inserted');

      const selectResult = await pg.query('SELECT * FROM test_table');
      console.log('✓ Data selected:', selectResult.rows[0]);

      return new Response(JSON.stringify({
        success: true,
        message: 'PGlite is working correctly!',
        testResult: result.rows[0],
        insertedData: selectResult.rows[0]
      }), {
        headers: { 'Content-Type': 'application/json' }
      });

    } catch (error: any) {
      console.error('❌ PGlite test failed:', error);

      return new Response(JSON.stringify({
        success: false,
        error: error.message,
        stack: error.stack
      }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' }
      });
    }
  }
};
