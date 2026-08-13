import type { Suggestion, Ticket, ToolTrace } from "../domain/types.js";

export interface PiRunResult {
  model: string;
  rawSuggestion: Suggestion;
  toolTrace: ToolTrace[];
}

export interface PiAgentRunner {
  readonly name: "pi-agent-v1";
  isConfigured(): Promise<boolean>;
  run(ticket: Ticket, signal: AbortSignal): Promise<PiRunResult>;
}

export interface AgentToolContext {
  trace: ToolTrace[];
  submitted: Suggestion | null;
}
