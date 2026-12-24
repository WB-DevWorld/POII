// The POII MCP server: six read tools, each a thin wrapper over one GET of the POII API (docs/api.md), and two propose
// tools (poii_save_source, poii_propose_candidate), each over one POST, which need a token of scope propose. The tool
// definitions live in @poii/mcp-tools, shared with the connector endpoint of the API (ADR-0015 §13).
export {
  createPoiiServer, OPTIONAL_READ_TOOL_NAMES, PROPOSE_TOOL_NAMES, READ_TOOL_NAMES, SERVER_NAME, SERVER_VERSION, TOOL_NAMES,
} from '@poii/mcp-tools';
