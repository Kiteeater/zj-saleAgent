import type {
  AgentTraceEvent,
  ChatCitationItem,
  ChatNoteChange,
  ChatPersonAlertChange,
} from "@cangting/shared";
import type { ProjectRow } from "../../../db/schema.js";

export interface ChatToolContext {
  project: ProjectRow;
  linkedPersonIds: Set<string>;
  onTrace: (event: AgentTraceEvent) => void;
  onNoteChange: (change: ChatNoteChange) => void;
  onPeopleChange: (people: ChatPersonAlertChange[]) => void;
  onCitation?: (citation: ChatCitationItem) => void;
}
