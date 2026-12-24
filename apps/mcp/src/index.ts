#!/usr/bin/env node
// POII MCP server over stdio. Configuration from the environment: POII_API_URL and POII_TOKEN (an owner token: scope
// read for the read tools; scope propose for the propose tools too). stdout carries the protocol only; diagnostics go
// to stderr and never include the token. POII_RULED_OUT_ENABLED=true also offers poii_ruled_out, for a POII API that has
// that feature switched on.
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { configFromEnv, createApiClient } from './api.js';
import { createPoiiServer } from './server.js';

let config;
try {
  config = configFromEnv();
} catch (error) {
  process.stderr.write(`poii-mcp: ${(error as Error).message}\n`);
  process.exit(1);
}
const server = createPoiiServer(createApiClient(config), { ruledOut: process.env.POII_RULED_OUT_ENABLED === 'true' });
await server.connect(new StdioServerTransport());
process.stderr.write(`poii-mcp: ready (API ${config.apiUrl}; the propose tools need a token of scope propose)\n`);
