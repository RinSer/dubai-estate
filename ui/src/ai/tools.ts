import { McpToolSource, type ToolDefinition, type ToolSource } from "@tensorpass/aiconnect";
import type { DeepPartial } from "../core/reducer";
import { useStore } from "../core/store";
import type { ViewState } from "../core/viewstate";
import { SET_VIEW_STATE } from "./setViewStateTool";

const GET_VIEW_STATE: ToolDefinition = {
  name: "get_view_state",
  description:
    "What the user is looking at now, as JSON. Call it before set_view_state when the request " +
    "refers to the current view, such as 'add Dubai Marina to this chart'.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true },
};

/** Public, like the REST API behind it: no key and no login. */
const data = new McpToolSource("/mcp", "Dubai Estate", { announce: false });

function setViewState(args: Record<string, unknown>): string {
  const { explanation: _explanation, ...patch } = args;
  if (Object.keys(patch).length === 0) throw new Error("Patch is empty: nothing to change");
  const result = useStore.getState().applyCopilotPatch(patch as DeepPartial<ViewState>);
  // Thrown, so the model reads a tool error and can correct itself.
  if (!result.ok) throw new Error(`Patch rejected: ${result.error}`);
  return "The view changed. The user can see it and can undo it.";
}

/** The data tools of the MCP server and the two tools of this page, as one list. */
export const tools: ToolSource = {
  async listTools(options) {
    return [...(await data.listTools(options)), GET_VIEW_STATE, SET_VIEW_STATE];
  },
  async callTool(name, args, options) {
    if (name === GET_VIEW_STATE.name) return JSON.stringify(useStore.getState().state);
    if (name === SET_VIEW_STATE.name) return setViewState(args);
    return data.callTool(name, args, options);
  },
  resume: (name, callId, options) => data.resume(name, callId, options),
};
