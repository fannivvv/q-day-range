import type { Attack } from '../core/attack.ts';
import { backDating } from './back-dating.ts';
import { downgrade } from './downgrade.ts';
import { forgedPayment } from './forged-payment.ts';
import { keyMigrationHijack } from './key-migration-hijack.ts';

/** Bump when an attack is added, removed or changes behaviour. Reports cite it. */
export const ATTACK_SUITE_VERSION = '0.1.0';

export const builtInAttacks: Attack[] = [forgedPayment, downgrade, backDating, keyMigrationHijack];
