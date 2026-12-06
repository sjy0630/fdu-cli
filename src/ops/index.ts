import { AUTH_OPS } from './auth';
import { CAMPUS_OPS } from './campus';
import { COMMUNITY_OPS } from './community';
import { EHALL_OPS } from './ehall';
import { ELEARNING_OPS } from './elearning';
import { ICOURSE_OPS } from './icourse';
import { JW_OPS } from './jw';
import { OVERVIEW_OPS } from './overview';
import { createAutoLogin } from './relogin';
import type { Op } from './shared';

export { FLAGS, safeTarget, type Ctx, type Effect, type Op } from './shared';
export { findLibraryToken } from './campus';
export { transcriptText } from './icourse';
export { runLoginTask } from './relogin';

export const OPS: Op[] = [
  ...AUTH_OPS,
  ...OVERVIEW_OPS,
  ...ELEARNING_OPS,
  ...JW_OPS,
  ...ICOURSE_OPS,
  ...CAMPUS_OPS,
  ...EHALL_OPS,
  ...COMMUNITY_OPS,
];

export function findOp(name: string): Op | undefined {
  return OPS.find((o) => o.name === name);
}

export const autoLogin = createAutoLogin(findOp);
