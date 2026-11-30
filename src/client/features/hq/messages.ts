import type { HQLead } from '../../../shared/protocol/hq';

export function leadMessageBadge(lead: HQLead) {
  const waiting = lead.messages?.filter(i => i.state === 'waiting') ?? [];
  return waiting.length ? `${waiting.length} ${waiting.length === 1 ? 'message' : 'messages'} from ${[...new Set(waiting.map(i => i.manager))].join(', ')}` : undefined;
}
