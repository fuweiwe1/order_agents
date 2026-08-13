import type { AnalysisRun, HumanReview, Ticket } from "../domain/types.js";

function copy<T>(value: T): T {
  return structuredClone(value);
}

export class InMemoryStore {
  private readonly tickets = new Map<string, Ticket>();
  private readonly analyses = new Map<string, AnalysisRun[]>();
  private readonly reviews = new Map<string, HumanReview[]>();

  createTicket(ticket: Ticket): Ticket {
    this.tickets.set(ticket.id, copy(ticket));
    return copy(ticket);
  }

  replaceTicket(ticket: Ticket): Ticket {
    this.tickets.set(ticket.id, copy(ticket));
    return copy(ticket);
  }

  getTicket(ticketId: string): Ticket | null {
    const ticket = this.tickets.get(ticketId);
    return ticket ? copy(ticket) : null;
  }

  listTickets(): Ticket[] {
    return [...this.tickets.values()].map(copy);
  }

  addAnalysis(analysis: AnalysisRun): AnalysisRun {
    const current = this.analyses.get(analysis.ticketId) ?? [];
    current.push(copy(analysis));
    this.analyses.set(analysis.ticketId, current);
    return copy(analysis);
  }

  listAnalyses(ticketId: string): AnalysisRun[] {
    return (this.analyses.get(ticketId) ?? []).map(copy);
  }

  addReview(review: HumanReview): HumanReview {
    const current = this.reviews.get(review.ticketId) ?? [];
    current.push(copy(review));
    this.reviews.set(review.ticketId, current);
    return copy(review);
  }

  listReviews(ticketId: string): HumanReview[] {
    return (this.reviews.get(ticketId) ?? []).map(copy);
  }
}
