import { LeadError } from '../../cubbies/local/lead.js';

/** T3 transport errors carry short owner-facing sentences only, never a credential. */
export class T3Error extends LeadError {}
