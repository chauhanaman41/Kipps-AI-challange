import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";

const ALLOWED_RESOURCES = new Set(["supervisor", "technician", "pickup"]);

/**
 * Create a scoped, read-only MCP server exposing case_summary, order_status, and slot_list.
 * @param {{ runMcpTool: (tool: string, args: Record<string, unknown>) => Promise<object> }} store
 */
export function createResolveIqMcpServer(store) {
  const server = new McpServer({
    name: "northstar_read",
    version: "1.0.0"
  });

  server.registerTool(
    "case_summary",
    {
      description: "Read-only summary for a bound voice session and ticket. Returns generic handoff guidance if unbound.",
      inputSchema: {
        session: z.string().min(1).max(128),
        ticket: z.string().regex(/^RI-[0-9A-F]{12}$/)
      }
    },
    async ({ session, ticket }) => {
      const result = await store.runMcpTool("case_summary", { session, ticket });
      return {
        content: [{ type: "text", text: JSON.stringify(result) }]
      };
    }
  );

  server.registerTool(
    "order_status",
    {
      description: "Read-only order shipping/delivery status for a bound voice session and ticket.",
      inputSchema: {
        session: z.string().min(1).max(128),
        ticket: z.string().regex(/^RI-[0-9A-F]{12}$/)
      }
    },
    async ({ session, ticket }) => {
      const result = await store.runMcpTool("order_status", { session, ticket });
      return {
        content: [{ type: "text", text: JSON.stringify(result) }]
      };
    }
  );

  server.registerTool(
    "slot_list",
    {
      description: "List next 3 available simulated 10-minute IST appointment slots for a bound voice session.",
      inputSchema: {
        session: z.string().min(1).max(128),
        ticket: z.string().regex(/^RI-[0-9A-F]{12}$/),
        resource: z.enum(["supervisor", "technician", "pickup"])
      }
    },
    async ({ session, ticket, resource }) => {
      if (!ALLOWED_RESOURCES.has(resource)) {
        return {
          isError: true,
          content: [{ type: "text", text: JSON.stringify({ error: "BAD_INPUT" }) }]
        };
      }
      const result = await store.runMcpTool("slot_list", { session, ticket, resource });
      return {
        content: [{ type: "text", text: JSON.stringify(result) }]
      };
    }
  );

  return server;
}

/**
 * Handle a Streamable HTTP MCP request through the official SDK Web Standard transport.
 */
export async function handleMcpHttpRequest(request, store) {
  const server = createResolveIqMcpServer(store);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true
  });
  await server.connect(transport);
  try {
    return await transport.handleRequest(request);
  } finally {
    await transport.close();
    await server.close();
  }
}
