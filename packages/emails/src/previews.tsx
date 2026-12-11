import { COWORKER_ALERT_PREVIEWS } from "./previews/coworker-alerts";
import { MACHINE_PREVIEWS } from "./previews/machine";
import { ORGANIZATION_PREVIEWS } from "./previews/organizations";
import { ACCESS_PREVIEWS } from "./previews/access";
import { ONBOARDING_PREVIEWS } from "./previews/onboarding";
import { TRIAL_AND_BILLING_PREVIEWS } from "./previews/trials";
import type { EmailPreview } from "./previews/shared";

export type { EmailPreview };

/**
 * Every template and every variant of it, in one list. The admin gallery renders this, so a
 * new variant is visible the moment it is added here.
 */
export const EMAIL_PREVIEWS: EmailPreview[] = [
  ...COWORKER_ALERT_PREVIEWS,
  ...MACHINE_PREVIEWS,
  ...ORGANIZATION_PREVIEWS,
  ...ACCESS_PREVIEWS,
  ...ONBOARDING_PREVIEWS,
  ...TRIAL_AND_BILLING_PREVIEWS,
];

export function findEmailPreview(id: string): EmailPreview | undefined {
  return EMAIL_PREVIEWS.find((preview) => preview.id === id);
}
