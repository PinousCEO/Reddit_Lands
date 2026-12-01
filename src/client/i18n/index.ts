import { en, type MessageKey } from './en';

type Dictionary = Record<MessageKey, string>;

const dictionaries: Record<string, Dictionary> = { en };
let current: Dictionary = en;

export const setLocale = (locale: string): void => {
  current = dictionaries[locale] ?? en;
};

/** A number as shown to players: 12,600 rather than 12600. */
export const num = (n: number): string => (Number.isFinite(n) ? n.toLocaleString('en-US') : String(n));

/** Translate a key, filling {placeholders} from params. Numbers get thousands separators. */
export const t = (key: MessageKey, params?: Record<string, string | number>): string => {
  let text: string = current[key] ?? en[key];
  if (params) for (const [k, v] of Object.entries(params)) text = text.split(`{${k}}`).join(typeof v === 'number' ? num(v) : String(v));
  return text;
};
