export async function runExample(workerUrl: string, doName = "test-db") {
  const baseUrl = `${workerUrl}?do=${doName}`;
  
  console.log("🚀 Starting PGlite DO example...");
  
  async function query(sql: string, params?: any[]) {
    const response = await fetch(`${baseUrl}/query`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sql, params })
    });
    
    const result = await response.json();
    if (result.error) {
      throw new Error(`Query failed: ${result.error}`);
    }
    return result;
  }
  
  async function health() {
    const response = await fetch(`${baseUrl}/health`);
    return response.json();
  }
  
  try {
    console.log("📊 Checking health...");
    const healthResult = await health();
    console.log("Health:", healthResult);
    
    console.log("🗃️ Creating test table...");
    await query(`
      CREATE TABLE IF NOT EXISTS users (
        id SERIAL PRIMARY KEY,
        name VARCHAR(100) NOT NULL,
        email VARCHAR(150) UNIQUE NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    
    console.log("➕ Inserting test data...");
    const insertResult = await query(`
      INSERT INTO users (name, email) VALUES ($1, $2) RETURNING *
    `, ["John Doe", "john@example.com"]);
    
    console.log("Inserted user:", insertResult.rows[0]);
    
    console.log("🔍 Querying data...");
    const selectResult = await query("SELECT * FROM users ORDER BY id");
    console.log("All users:", selectResult.rows);
    
    console.log("📈 Adding more test data...");
    await query(`
      INSERT INTO users (name, email) VALUES 
        ('Jane Smith', 'jane@example.com'),
        ('Bob Wilson', 'bob@example.com')
    `);
    
    const countResult = await query("SELECT COUNT(*) as total FROM users");
    console.log(`Total users: ${countResult.rows[0].total}`);
    
    console.log("🏗️ Testing complex operations...");
    await query(`
      CREATE TABLE IF NOT EXISTS posts (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users(id),
        title VARCHAR(200) NOT NULL,
        content TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    
    await query(`
      INSERT INTO posts (user_id, title, content) VALUES 
        (1, 'Hello World', 'This is my first post'),
        (1, 'PGlite is Amazing', 'Running Postgres in a Durable Object!')
    `);
    
    const joinResult = await query(`
      SELECT u.name, p.title, p.created_at 
      FROM users u 
      JOIN posts p ON u.id = p.user_id 
      ORDER BY p.created_at DESC
    `);
    
    console.log("Posts with authors:", joinResult.rows);
    
    console.log("💾 Testing data dump...");
    const dumpResponse = await fetch(`${baseUrl}/dump`, { method: "POST" });
    const dumpResult = await dumpResponse.json();
    
    if (dumpResult.error) {
      console.log("Dump error (expected if not implemented):", dumpResult.error);
    } else {
      console.log("Data dump size:", dumpResult.dump?.length || 0, "bytes");
    }
    
    console.log("✅ Example completed successfully!");
    
    return {
      success: true,
      userCount: countResult.rows[0].total,
      posts: joinResult.rows
    };
    
  } catch (error: any) {
    console.error("❌ Example failed:", error.message);
    throw error;
  }
}

if (typeof globalThis.fetch !== "undefined") {
  const workerUrl = process.env.WORKER_URL || "http://localhost:8787";
  runExample(workerUrl).catch(console.error);
}