// The POII MCP server: read tools only, each a thin wrapper over one GET of the POII API (docs/api.md). The tool
// definitions live in @poii/mcp-tools, shared with the connector endpoint of the API (ADR-0015 §13).
export { createPoiiServer, SERVER_NAME, SERVER_VERSION, TOOL_NAMES } from '@poii/mcp-tools';
