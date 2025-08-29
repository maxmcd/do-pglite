#!/usr/bin/env tsx

import { spawn, ChildProcess } from "child_process";
import { runExample } from "../src/example";

class IntegrationTestRunner {
  private wranglerProcess: ChildProcess | null = null;
  private readonly port = 8789;
  private readonly testUrl = `http://localhost:${this.port}`;

  async run() {
    console.log("🚀 Starting integration test...");
    
    try {
      await this.startWrangler();
      await this.runTests();
      console.log("✅ All integration tests passed!");
    } catch (error: any) {
      console.error("❌ Integration tests failed:", error.message);
      process.exit(1);
    } finally {
      await this.stopWrangler();
    }
  }

  private async startWrangler(): Promise<void> {
    console.log("📡 Starting wrangler dev...");
    
    this.wranglerProcess = spawn("npx", ["wrangler", "dev", "--port", this.port.toString(), "--local"], {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, NODE_ENV: "test" }
    });

    let output = "";
    const startupPromise = new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error(`Wrangler failed to start within 30s. Output:\n${output}`));
      }, 30000);

      this.wranglerProcess!.stdout?.on("data", (data) => {
        output += data.toString();
        process.stdout.write(`[wrangler] ${data}`);
        
        if (output.includes("Ready on") || output.includes("listening on")) {
          clearTimeout(timeout);
          resolve();
        }
      });

      this.wranglerProcess!.stderr?.on("data", (data) => {
        output += data.toString();
        process.stderr.write(`[wrangler-error] ${data}`);
      });

      this.wranglerProcess!.on("error", (error) => {
        clearTimeout(timeout);
        reject(error);
      });

      this.wranglerProcess!.on("exit", (code) => {
        if (code !== 0) {
          clearTimeout(timeout);
          reject(new Error(`Wrangler exited with code ${code}`));
        }
      });
    });

    await startupPromise;
    
    // Give worker additional time to fully initialize
    await this.sleep(3000);
    console.log("✅ Wrangler dev is ready!");
  }

  private async runTests(): Promise<void> {
    console.log("🧪 Running integration tests...");

    await this.testHealthCheck();
    await this.testBasicQuery();
    await this.testTableCreation();
    await this.testMultipleDOs();
    await this.testFullExample();
    
    console.log("✅ All individual tests passed!");
  }

  private async testHealthCheck(): Promise<void> {
    console.log("  - Testing health check...");
    
    const response = await fetch(`${this.testUrl}/health?do=health-test`);
    const result = await response.json();
    
    if (response.status !== 200 || result.status !== "ok") {
      throw new Error(`Health check failed: ${JSON.stringify(result)}`);
    }
  }

  private async testBasicQuery(): Promise<void> {
    console.log("  - Testing basic SQL query...");
    
    const response = await fetch(`${this.testUrl}/query?do=basic-test`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ 
        sql: "SELECT 1 as test_value, 'integration' as message" 
      })
    });

    const result = await response.json();
    
    if (response.status !== 200 || result.rows[0].test_value !== 1) {
      throw new Error(`Basic query failed: ${JSON.stringify(result)}`);
    }
  }

  private async testTableCreation(): Promise<void> {
    console.log("  - Testing table creation and data persistence...");
    
    const doName = "table-test";
    const baseUrl = `${this.testUrl}?do=${doName}`;

    // Create table
    const createResponse = await fetch(`${baseUrl}/query`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sql: `CREATE TABLE integration_test (
          id SERIAL PRIMARY KEY,
          name VARCHAR(100),
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )`
      })
    });

    if (createResponse.status !== 200) {
      const error = await createResponse.json();
      throw new Error(`Table creation failed: ${JSON.stringify(error)}`);
    }

    // Insert data
    const insertResponse = await fetch(`${baseUrl}/query`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sql: "INSERT INTO integration_test (name) VALUES ($1) RETURNING *",
        params: ["integration_test_row"]
      })
    });

    const insertResult = await insertResponse.json();
    if (insertResponse.status !== 200 || !insertResult.rows[0].id) {
      throw new Error(`Data insertion failed: ${JSON.stringify(insertResult)}`);
    }

    // Query back
    const selectResponse = await fetch(`${baseUrl}/query`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sql: "SELECT COUNT(*) as count FROM integration_test"
      })
    });

    const selectResult = await selectResponse.json();
    if (selectResponse.status !== 200 || selectResult.rows[0].count !== 1) {
      throw new Error(`Data query failed: ${JSON.stringify(selectResult)}`);
    }
  }

  private async testMultipleDOs(): Promise<void> {
    console.log("  - Testing multiple Durable Object isolation...");
    
    const do1 = "isolation-test-1";
    const do2 = "isolation-test-2";

    // Create different data in each DO
    await Promise.all([
      fetch(`${this.testUrl}/query?do=${do1}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sql: `CREATE TABLE IF NOT EXISTS isolation_test (value TEXT);
                INSERT INTO isolation_test VALUES ('DO_1');`
        })
      }),
      fetch(`${this.testUrl}/query?do=${do2}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sql: `CREATE TABLE IF NOT EXISTS isolation_test (value TEXT);
                INSERT INTO isolation_test VALUES ('DO_2');`
        })
      })
    ]);

    // Verify isolation
    const [result1Response, result2Response] = await Promise.all([
      fetch(`${this.testUrl}/query?do=${do1}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sql: "SELECT value FROM isolation_test" })
      }),
      fetch(`${this.testUrl}/query?do=${do2}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sql: "SELECT value FROM isolation_test" })
      })
    ]);

    const result1 = await result1Response.json();
    const result2 = await result2Response.json();

    if (result1.rows[0].value !== "DO_1" || result2.rows[0].value !== "DO_2") {
      throw new Error("Durable Object isolation failed");
    }
  }

  private async testFullExample(): Promise<void> {
    console.log("  - Running full example scenario...");
    
    const result = await runExample(this.testUrl, "full-example-test");
    
    if (!result.success || result.userCount < 3 || result.posts.length < 2) {
      throw new Error(`Full example failed: ${JSON.stringify(result)}`);
    }
  }

  private async stopWrangler(): Promise<void> {
    if (this.wranglerProcess) {
      console.log("🛑 Stopping wrangler dev...");
      
      this.wranglerProcess.kill("SIGTERM");
      
      // Wait for graceful shutdown
      await Promise.race([
        new Promise(resolve => this.wranglerProcess!.on("exit", resolve)),
        this.sleep(5000).then(() => {
          console.log("Force killing wrangler...");
          this.wranglerProcess!.kill("SIGKILL");
        })
      ]);
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}

// Run if called directly
if (require.main === module) {
  new IntegrationTestRunner().run();
}