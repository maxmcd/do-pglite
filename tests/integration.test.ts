import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawn, ChildProcess } from "child_process";
import { runExample } from "../src/example";

describe("Integration Tests with Wrangler Dev", () => {
  let wranglerProcess: ChildProcess;
  const TEST_URL = "http://localhost:8789";
  const STARTUP_TIMEOUT = 30000;

  beforeAll(async () => {
    console.log("Starting wrangler dev...");
    
    wranglerProcess = spawn("npx", ["wrangler", "dev", "--port", "8789", "--local"], {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, NODE_ENV: "test" }
    });

    let output = "";
    
    const startupPromise = new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error(`Wrangler dev failed to start within ${STARTUP_TIMEOUT}ms. Output: ${output}`));
      }, STARTUP_TIMEOUT);

      wranglerProcess.stdout?.on("data", (data) => {
        output += data.toString();
        if (output.includes("Ready on") || output.includes("listening on")) {
          clearTimeout(timeout);
          console.log("Wrangler dev is ready!");
          resolve();
        }
      });

      wranglerProcess.stderr?.on("data", (data) => {
        output += data.toString();
        console.error("Wrangler stderr:", data.toString());
      });

      wranglerProcess.on("error", (error) => {
        clearTimeout(timeout);
        reject(new Error(`Failed to start wrangler: ${error.message}`));
      });

      wranglerProcess.on("exit", (code) => {
        if (code !== 0) {
          clearTimeout(timeout);
          reject(new Error(`Wrangler exited with code ${code}. Output: ${output}`));
        }
      });
    });

    await startupPromise;
    
    // Additional wait to ensure worker is fully ready
    await new Promise(resolve => setTimeout(resolve, 2000));
  }, STARTUP_TIMEOUT + 5000);

  afterAll(async () => {
    if (wranglerProcess) {
      console.log("Stopping wrangler dev...");
      wranglerProcess.kill("SIGTERM");
      
      // Wait for process to exit
      await new Promise(resolve => {
        wranglerProcess.on("exit", resolve);
        setTimeout(() => {
          wranglerProcess.kill("SIGKILL");
          resolve(null);
        }, 5000);
      });
    }
  });

  it("should handle health check", async () => {
    const response = await fetch(`${TEST_URL}/health?do=health-test`);
    
    expect(response.status).toBe(200);
    
    const contentType = response.headers.get("Content-Type");
    if (contentType?.includes("application/json")) {
      const result = await response.json();
      expect(result.status).toBe("ok");
    } else {
      console.log("Health check returned non-JSON response");
      const text = await response.text();
      console.log("Response:", text.substring(0, 200));
    }
  });

  it("should execute basic SQL queries", async () => {
    const response = await fetch(`${TEST_URL}/query?do=basic-test`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ 
        sql: "SELECT 1 as test_value, 'hello' as message" 
      })
    });

    const result = await response.json();
    
    expect(response.status).toBe(200);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].test_value).toBe(1);
    expect(result.rows[0].message).toBe("hello");
  });

  it("should create tables and persist data", async () => {
    const doName = "persist-test";
    const baseUrl = `${TEST_URL}?do=${doName}`;

    // Create table
    const createResponse = await fetch(`${baseUrl}/query`, {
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
    const insertResponse = await fetch(`${baseUrl}/query`, {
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
    const selectResponse = await fetch(`${baseUrl}/query`, {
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
    const insert1 = await fetch(`${TEST_URL}/query?do=${doName1}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sql: `CREATE TABLE IF NOT EXISTS multi_test (name TEXT);
              INSERT INTO multi_test VALUES ('instance_1');`
      })
    });

    const insert2 = await fetch(`${TEST_URL}/query?do=${doName2}`, {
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
    const select1Response = await fetch(`${TEST_URL}/query?do=${doName1}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sql: "SELECT * FROM multi_test"
      })
    });

    const select2Response = await fetch(`${TEST_URL}/query?do=${doName2}`, {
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

  it("should run full example successfully", async () => {
    const result = await runExample(TEST_URL, "example-integration-test");
    
    expect(result.success).toBe(true);
    expect(result.userCount).toBeGreaterThan(0);
    expect(result.posts.length).toBeGreaterThan(0);
  });

  it("should handle SQL errors gracefully", async () => {
    const response = await fetch(`${TEST_URL}/query?do=error-test`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sql: "SELECT * FROM nonexistent_table"
      })
    });

    expect(response.status).toBe(500);
    
    const contentType = response.headers.get("Content-Type");
    if (contentType?.includes("application/json")) {
      const result = await response.json();
      expect(result.error).toBeDefined();
    } else {
      // If we get HTML error page, just check that we got an error status
      console.log("Got HTML error response instead of JSON");
    }
  });

  it("should handle malformed requests", async () => {
    const response = await fetch(`${TEST_URL}/query?do=malformed-test`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        // Missing sql parameter
        params: []
      })
    });

    // Could be 400 or 500 depending on how the error is handled
    expect([400, 500]).toContain(response.status);
    
    const contentType = response.headers.get("Content-Type");
    if (contentType?.includes("application/json")) {
      const result = await response.json();
      expect(result.error).toBeDefined();
    } else {
      console.log("Got HTML error response instead of JSON");
    }
  });
});