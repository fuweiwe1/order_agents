export type TicketStatus =
  | "NEW"
  | "ANALYZED"
  | "NEEDS_INFO"
  | "IN_PROGRESS"
  | "RESOLVED"
  | "CLOSED";

export type Category = "REFUND" | "LOGIN" | "INVOICE" | "LOGISTICS" | "OTHER";
export type Priority = "P0" | "P1" | "P2" | "P3";
export type EvidenceSource = "TICKET_TEXT" | "CUSTOMER_CONTEXT" | "RULE" | "MOCK_LOOKUP";
export type NextActionType = "AUTO_SUGGESTION" | "REQUEST_INFO" | "HUMAN_HANDOFF";
export type AutomationAction =
  | "NONE"
  | "SEND_RESET_GUIDE"
  | "PREVIEW_REFUND"
  | "PREVIEW_INVOICE"
  | "SEND_LOGISTICS_GUIDE";

export type CustomerContextValue = string | number | boolean | null;
export type CustomerContext = Record<string, CustomerContextValue>;

export interface Ticket {
  id: string;
  title: string;
  description: string;
  customerContext: CustomerContext | null;
  status: TicketStatus;
  version: number;
  latestAnalysisId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Evidence {
  source: EvidenceSource;
  quote: string;
  supports: string;
  verified: boolean;
}

export interface Assignee {
  team: string;
  role: string;
  reason: string;
}

export interface AutomationPreview {
  title: string;
  steps: string[];
  disclaimer: string;
}

export interface Suggestion {
  category: Category;
  priority: Priority;
  summary: string;
  confidence: number;
  evidence: Evidence[];
  recommendedAssignee: Assignee;
  missingInformation: string[];
  nextAction: {
    type: NextActionType;
    message: string;
    questions: string[];
  };
  automation: {
    eligible: boolean;
    actionType: AutomationAction;
    reason: string;
    requiresHumanConfirmation: true;
    preview: AutomationPreview | null;
  };
}

export interface ValidationCheck {
  name:
    | "required-info"
    | "risk-keyword"
    | "evidence-grounding"
    | "mock-order-lookup"
    | "automation-policy";
  status: "PASS" | "WARN" | "FAIL";
  detail: string;
}

export interface Validation {
  checks: ValidationCheck[];
  warnings: string[];
  policyVersion: "mvp-v1";
}

export interface ToolTrace {
  tool: "lookup_order" | "lookup_tracking" | "submit_analysis";
  status: "SUCCEEDED" | "FAILED";
  input: object;
  output: object;
  startedAt: string;
  finishedAt: string;
}

export interface AnalysisRun {
  id: string;
  ticketId: string;
  state: "SUCCEEDED" | "FAILED";
  analyzer: "pi-agent-v1";
  model: string | null;
  toolTrace: ToolTrace[];
  rawSuggestion: Suggestion | null;
  validatedSuggestion: Suggestion | null;
  validation: Validation | null;
  error: { code: string; message: string } | null;
  createdAt: string;
}

export interface HumanReview {
  id: string;
  ticketId: string;
  analysisId: string;
  action: "CONFIRM" | "MODIFY";
  finalDecision: Suggestion;
  changes: Record<string, unknown>;
  comment: string | null;
  createdAt: string;
}

export interface TicketDetail {
  ticket: Ticket;
  latestAnalysis: AnalysisRun | null;
  latestReview: HumanReview | null;
}
