import type { ReactNode } from 'react';
import { t } from './index';
import type { MessageKey } from './en';

/**
 * Like t(), but `{coin}` and `{gold}` in the message become the currency
 * icons. Money is always shown as icon + number, never as a word.
 */
export const tr = (key: MessageKey, params?: Record<string, string | number>): ReactNode => {
  const parts = t(key, params).split(/(\{coin\}|\{gold\})/);
  if (parts.length === 1) return parts[0];
  return parts.map((part, i) => (part === '{coin}' ? <i key={i} className="coin coin--text" aria-label="coins" role="img" /> : part === '{gold}' ? <i key={i} className="gold" aria-label="gold" role="img" /> : part));
};
