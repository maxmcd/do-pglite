import { describe, it, expect, beforeEach } from "vitest";
import { SELF } from "cloudflare:test";

describe("PGlite Durable Object Integration", () => {
  it("should handle health check", async () => {
    const response = await SELF.fetch("http://example.com/health?do=health-test");
    
    // Debug the actual response
    if (response.status !== 200) {
      const errorText = await response.text();
      console.log("Health check error:", response.status, errorText);
    }
    
    expect(response.status).toBe(200);
    
    const result = await response.json();
    expect(result.status).toBe("ok");
  });

  it("should execute basic SQL queries", async () => {
    const response = await SELF.fetch("http://example.com/query?do=basic-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ 
        sql: "SELECT 1 as test_value, 'hello' as message" 
      })
    });

    expect(response.status).toBe(200);
    
    const result = await response.json();
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].test_value).toBe(1);
    expect(result.rows[0].message).toBe("hello");
  });

  it("should create tables and persist data", async () => {
    const doName = "persist-test";
    
    // Create table
    const createResponse = await SELF.fetch(`http://example.com/query?do=${doName}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sql: `CREATE TABLE test_persistence (
          id SERIAL PRIMARY KEY,
          name VARCHAR(100),
          value INTEGER
        )`
      })
    });

    expect(createResponse.status).toBe(200);

    // Insert data
    const insertResponse = await SELF.fetch(`http://example.com/query?do=${doName}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sql: "INSERT INTO test_persistence (name, value) VALUES ($1, $2) RETURNING *",
        params: ["test_item", 42]
      })
    });

    const insertResult = await insertResponse.json();
    expect(insertResponse.status).toBe(200);
    expect(insertResult.rows[0].name).toBe("test_item");
    expect(insertResult.rows[0].value).toBe(42);

    // Query data back
    const selectResponse = await SELF.fetch(`http://example.com/query?do=${doName}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sql: "SELECT * FROM test_persistence ORDER BY id"
      })
    });

    const selectResult = await selectResponse.json();
    expect(selectResponse.status).toBe(200);
    expect(selectResult.rows).toHaveLength(1);
    expect(selectResult.rows[0].name).toBe("test_item");
  });

  it("should handle multiple Durable Object instances", async () => {
    const doName1 = "multi-test-1";
    const doName2 = "multi-test-2";

    // Insert different data in each DO
    const insert1 = await SELF.fetch(`http://example.com/query?do=${doName1}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sql: `CREATE TABLE IF NOT EXISTS multi_test (name TEXT);
              INSERT INTO multi_test VALUES ('instance_1');`
      })
    });

    const insert2 = await SELF.fetch(`http://example.com/query?do=${doName2}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sql: `CREATE TABLE IF NOT EXISTS multi_test (name TEXT);
              INSERT INTO multi_test VALUES ('instance_2');`
      })
    });

    expect(insert1.status).toBe(200);
    expect(insert2.status).toBe(200);

    // Verify each DO has its own data
    const select1Response = await SELF.fetch(`http://example.com/query?do=${doName1}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sql: "SELECT * FROM multi_test"
      })
    });

    const select2Response = await SELF.fetch(`http://example.com/query?do=${doName2}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sql: "SELECT * FROM multi_test"
      })
    });

    const result1 = await select1Response.json();
    const result2 = await select2Response.json();

    expect(result1.rows[0].name).toBe("instance_1");
    expect(result2.rows[0].name).toBe("instance_2");
  });

  it("should handle SQL errors gracefully", async () => {
    const response = await SELF.fetch("http://example.com/query?do=error-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sql: "SELECT * FROM nonexistent_table"
      })
    });

    expect(response.status).toBe(500);
    
    const result = await response.json();
    expect(result.error).toBeDefined();
  });

  it("should handle malformed requests", async () => {
    const response = await SELF.fetch("http://example.com/query?do=malformed-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        // Missing sql parameter
        params: []
      })
    });

    expect([400, 500]).toContain(response.status);
    
    const result = await response.json();
    expect(result.error).toBeDefined();
  });

  it("should run complex query example", async () => {
    const doName = "complex-example";
    
    // Create users table
    await SELF.fetch(`http://example.com/query?do=${doName}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sql: `CREATE TABLE IF NOT EXISTS users (
          id SERIAL PRIMARY KEY,
          name VARCHAR(100) NOT NULL,
          email VARCHAR(150) UNIQUE NOT NULL,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )`
      })
    });

    // Insert test users
    const insertResponse = await SELF.fetch(`http://example.com/query?do=${doName}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sql: `INSERT INTO users (name, email) VALUES 
          ('John Doe', 'john@example.com'),
          ('Jane Smith', 'jane@example.com')
          RETURNING *`
      })
    });

    expect(insertResponse.status).toBe(200);

    // Query with complex operation
    const selectResponse = await SELF.fetch(`http://example.com/query?do=${doName}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sql: "SELECT COUNT(*) as user_count, MAX(created_at) as latest FROM users"
      })
    });

    const result = await selectResponse.json();
    expect(selectResponse.status).toBe(200);
    expect(result.rows[0].user_count).toBeGreaterThanOrEqual(2);
  });
});