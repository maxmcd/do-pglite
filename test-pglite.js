import { PGlite } from '@electric-sql/pglite';

async function testPGlite() {
  console.log('Testing PGlite basic functionality...');
  
  try {
    // Create PGlite instance with default filesystem
    const pg = await PGlite.create();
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
    
    console.log('\n✅ PGlite is working correctly!');
    
  } catch (error) {
    console.error('❌ PGlite test failed:', error.message);
    console.error('Stack:', error.stack);
  }
}

testPGlite();