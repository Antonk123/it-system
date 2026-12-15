import { randomUUID } from 'node:crypto';
import { db } from '../db/connection.js';

/** Called inside the same transaction as the requester's new public comment. */
export function reopenTicketOnReply(ticketId: string, now = new Date().toISOString()):
  { title: string; oldStatus: string } | null {
  const ticket = db.prepare('SELECT title, status FROM tickets WHERE id = ?')
    .get(ticketId) as { title: string; status: string } | undefined;
  if (!ticket || (ticket.status !== 'resolved' && ticket.status !== 'closed')) return null;

  db.prepare("UPDATE tickets SET status = 'open', resolved_at = NULL, closed_at = NULL, updated_at = ? WHERE id = ?")
    .run(now, ticketId);
  db.prepare(
    'INSERT INTO ticket_history (id, ticket_id, user_id, field_name, old_value, new_value, changed_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(randomUUID(), ticketId, null, 'status', ticket.status, 'open', now);
  return { title: ticket.title, oldStatus: ticket.status };
}
