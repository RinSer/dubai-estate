import { beforeEach, describe, expect, it } from "vitest";
import { useStore } from "../core/store";
import { defaultViewState } from "../core/viewstate";
import { tools } from "./tools";

beforeEach(() => {
  useStore.setState({ state: defaultViewState(), past: [], future: [], lastPatchError: null });
});

describe("the tools of the page", () => {
  it("reads and changes the view, and the change can be undone", async () => {
    await tools.callTool("set_view_state", { view: "dashboard", explanation: "Shown." });
    expect(JSON.parse(String(await tools.callTool("get_view_state", {}))).view).toBe("dashboard");
    useStore.getState().undo();
    expect(useStore.getState().state).toEqual(defaultViewState());
  });

  it("tells the model why a change was refused, and changes nothing", async () => {
    const before = useStore.getState().state;
    await expect(
      tools.callTool("set_view_state", { dashboard: { metric: "invented" } }),
    ).rejects.toThrow(/dashboard\.metric/);
    await expect(tools.callTool("set_view_state", { explanation: "Nothing" })).rejects.toThrow(/empty/);
    expect(useStore.getState().state).toBe(before);
  });
});
