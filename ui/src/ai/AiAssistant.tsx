import { AiChatPopup, type ChatTurn } from "@tensorpass/aiconnect-react";
import { useStore } from "../core/store";
import { SYSTEM_PROMPT } from "./systemPrompt";
import { tools } from "./tools";

const SUGGESTIONS = [
  "Which areas grew fastest in the last year?",
  "Compare Dubai Marina and JVC rental yields",
  "Show me the most expensive areas on the map",
];

const TOOL_LABELS = {
  get_metadata: "Checking what the data covers",
  find_entity: "Finding the place",
  get_map_targets: "Finding the places",
  rank_entities: "Ranking",
  get_history: "Reading the history",
  compare: "Comparing",
  get_transactions: "Reading sales",
  get_rental_contracts: "Reading rents",
  get_view_state: "Looking at your view",
  set_view_state: "Changing the view",
};

/** What the assistant changed, with Undo beside it. */
function ViewChange({ turn }: { turn: ChatTurn }) {
  const undo = useStore((s) => s.undo);
  const canUndo = useStore((s) => s.past.length > 0);
  const change = turn.tools.findLast(
    (t) => t.call.name === "set_view_state" && t.result !== null && !t.result.startsWith("Tool error"),
  );
  if (!change) return null;
  const { explanation } = change.call.arguments;
  return (
    <p className="ai-view-change">
      <span>{typeof explanation === "string" ? explanation : "Updated the view."}</span>
      <button type="button" className="btn sm" onClick={undo} disabled={!canUndo}>
        Undo
      </button>
    </p>
  );
}

export function AiAssistant() {
  return (
    <AiChatPopup
      title="Copilot"
      launcherLabel="Ask"
      intro="Ask about the data. Answers come from Dubai Land Department records and run on your own AI account."
      placeholder="Ask about areas, projects, prices…"
      system={SYSTEM_PROMPT}
      tools={tools}
      suggestions={SUGGESTIONS}
      toolLabels={TOOL_LABELS}
      renderToolResults={(turn) => <ViewChange turn={turn} />}
      credit={{}}
    />
  );
}
