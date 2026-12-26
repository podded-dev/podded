#!/usr/bin/env node
// Fake agent for testing the dashboard. See README.md.
import { createMockAgent, parseArgs } from "./agent.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let options;
try {
  options = parseArgs(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exit(2);
}

const log = (line) => console.log(`${new Date().toISOString()} ${line}`);
const agent = createMockAgent({ ...options, log });

try {
  await agent.enroll();
  for (;;) {
    try {
      if ((await agent.poll()) === "revoked") process.exit(1);
    } catch (error) {
      log(`error: ${error.message}`);
    }
    await sleep(options.interval * 1000);
  }
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
