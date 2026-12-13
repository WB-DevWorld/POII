// Test helper: a POII MCP server of @poii/mcp-tools and the MCP SDK's own client, linked by the SDK's in-memory transport.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createPoiiServer, type ApiResult, type PoiiApi, type PoiiServerOptions } from '../src/index.js';

/** An API that must not be called (listing tools calls none). */
export const NO_API: PoiiApi = {
  get: async (): Promise<ApiResult> => { throw new Error('this test calls no API'); },
  post: async (): Promise<ApiResult> => { throw new Error('this test calls no API'); },
};

export async function connected(api: PoiiApi = NO_API, options: PoiiServerOptions = {}) {
  const server = createPoiiServer(api, options);
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'poii-mcp-tools-test', version: '0.0.0' });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  return {
    client,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

/** What tools/list and the handshake give an assistant. */
export async function listed(options: PoiiServerOptions = {}): Promise<{ instructions: string | undefined; tools: Array<{ name: string } & Record<string, unknown>> }> {
  const { client, close } = await connected(NO_API, options);
  try {
    const { tools } = await client.listTools();
    return { instructions: client.getInstructions(), tools };
  } finally {
    await close();
  }
}

/** JSON text as tool-list.json holds it. */
export const asText = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
