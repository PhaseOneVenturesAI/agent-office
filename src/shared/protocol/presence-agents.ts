export type PresenceRole = 'lead' | 'builder' | 'reviewer' | 'factory' | 'paradev' | 'direct';
export type PresenceStatus = 'idle' | 'working' | 'needs-you' | 'unknown';
export interface PresenceAgent {
  kind?: 'worker' | 'factory';
  lastTool?: string;
  updatedAt?: number;
  id: string;
  tool: string;
  department?: string;
  harnessRole?: string;
  lead?: string;
  startedAt?: number;
  leadTitle?: string;
  role: PresenceRole;
  task: string;
  branch: string;
  status: PresenceStatus;
  progress?: string;
  deadlineAt?: number;
}
