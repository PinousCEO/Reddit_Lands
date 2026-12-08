import { t } from '../i18n';
import { openLink } from '../platform/platform';

/** The app's policies, kept with its source code (PRIVACY.md and TERMS.md). */
const POLICY_BASE = 'https://github.com/PinousCEO/Reddit_Lands/blob/main/';
export const PRIVACY_URL = POLICY_BASE + 'PRIVACY.md';
export const TERMS_URL = POLICY_BASE + 'TERMS.md';

/** A quiet line linking the privacy policy and terms, with what it is about in front. */
export function PolicyLinks({ lead }: { lead?: string }) {
  const go = (url: string) => (event: React.MouseEvent) => { event.preventDefault(); openLink(url); };
  return (
    <p className="policy-links" data-testid="policy-links">
      {lead && <span>{lead} </span>}
      <a href={PRIVACY_URL} onClick={go(PRIVACY_URL)}>{t('policy.privacy')}</a>
      <span aria-hidden="true"> · </span>
      <a href={TERMS_URL} onClick={go(TERMS_URL)}>{t('policy.terms')}</a>
    </p>
  );
}
