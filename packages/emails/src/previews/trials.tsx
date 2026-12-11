import ArchiveExpiring from "../../emails/archive-expiring";
import PaymentFailed from "../../emails/payment-failed";
import RenewalReminder from "../../emails/renewal-reminder";
import SubscriptionEnding from "../../emails/subscription-ending";
import TrialEnded from "../../emails/trial-ended";
import TrialEnding from "../../emails/trial-ending";
import TrialFinalNotice from "../../emails/trial-final-notice";
import TrialStarted from "../../emails/trial-started";
import { alertSampleUrl, boardSampleUrl } from "../../assets";
import { type EmailPreview, APP_URL, BILLING_URL } from "./shared";

// The trial and the subscription, from the first day to the archive of a workspace that left.
export const TRIAL_AND_BILLING_PREVIEWS: EmailPreview[] = [
  {
    id: "trial-started/default",
    group: "Trial started",
    label: "Seven days",
    element: (
      <TrialStarted
        workspaceName="Acme"
        trialDays={5}
        trialEndsLabel="12 March"
        monthlyPriceLabel="$49"
        includedLabel="3 coworkers and 350 credits"
        workspaceUrl={APP_URL}
        appUrl={APP_URL}
        unsubscribeUrl={`${APP_URL}/unsubscribe`}
      />
    ),
  },
  {
    id: "trial-started/no-card",
    group: "Trial started",
    label: "No card",
    element: (
      <TrialStarted
        workspaceName="Acme"
        trialDays={5}
        trialEndsLabel="12 March"
        monthlyPriceLabel="$29"
        includedLabel="3 coworkers and 350 credits"
        hasCard={false}
        workspaceUrl={APP_URL}
        appUrl={APP_URL}
        unsubscribeUrl={`${APP_URL}/unsubscribe`}
      />
    ),
  },
  {
    id: "trial-ending/one-day",
    group: "Trial ending",
    label: "A day left",
    element: (
      <TrialEnding
        workspaceName="Acme"
        trialEndsLabel="12 March"
        daysLeft={1}
        keptUntilLabel="10 June"
        billingUrl={BILLING_URL}
        appUrl={APP_URL}
      />
    ),
  },
  {
    id: "trial-ending/board",
    group: "Trial ending",
    label: "On the workspace board",
    element: (
      <TrialEnding
        workspaceName="Acme"
        trialEndsLabel="12 March"
        daysLeft={3}
        keptUntilLabel="10 June"
        boardUrl={boardSampleUrl()}
        billingUrl={BILLING_URL}
        appUrl={APP_URL}
      />
    ),
  },
  {
    id: "trial-final-notice/no-card",
    group: "Trial final notice",
    label: "No card",
    element: (
      <TrialFinalNotice
        hasCard={false}
        workspaceName="Acme"
        trialEndsLabel="12 March, 14:00 UTC"
        pausedLabel="12 March, 16:00 UTC"
        keptUntilLabel="10 June"
        billingUrl={BILLING_URL}
        appUrl={APP_URL}
      />
    ),
  },
  {
    id: "trial-final-notice/card",
    group: "Trial final notice",
    label: "Card on file",
    element: (
      <TrialFinalNotice
        hasCard
        workspaceName="Acme"
        trialEndsLabel="12 March, 14:00 UTC"
        pausedLabel="12 March, 16:00 UTC"
        keptUntilLabel="10 June"
        billingUrl={BILLING_URL}
        appUrl={APP_URL}
      />
    ),
  },
  {
    id: "payment-failed",
    group: "Payment failed",
    label: "Renewal declined",
    element: (
      <PaymentFailed
        workspaceName="Acme"
        amountLabel="$29.00"
        pausedLabel="25 November, 16:00 UTC"
        boardUrl={alertSampleUrl("payment")}
        billingUrl={BILLING_URL}
        appUrl={APP_URL}
      />
    ),
  },
  {
    id: "payment-failed/first",
    group: "Payment failed",
    label: "First charge declined, without a capture",
    element: (
      <PaymentFailed
        workspaceName="Acme"
        pausedLabel="25 November, 16:00 UTC"
        firstCharge
        billingUrl={BILLING_URL}
        appUrl={APP_URL}
      />
    ),
  },
  {
    id: "trial-ended/with-summary",
    group: "Trial ended",
    label: "With summary",
    element: (
      <TrialEnded
        reason="no_card"
        workspaceName="Acme"
        trialEndedLabel="12 March"
        pausedLabel="12 March, 16:00 UTC"
        keptUntilLabel="10 June"
        summary={{ agents: 3, runs: 41 }}
        billingUrl={BILLING_URL}
        appUrl={APP_URL}
      />
    ),
  },
  {
    id: "trial-ended/bare",
    group: "Trial ended",
    label: "Nothing ran",
    element: (
      <TrialEnded
        reason="no_card"
        workspaceName="Acme"
        trialEndedLabel="12 March"
        pausedLabel="12 March, 16:00 UTC"
        keptUntilLabel="10 June"
        billingUrl={BILLING_URL}
        appUrl={APP_URL}
      />
    ),
  },
  {
    id: "trial-ended/payment-failed",
    group: "Trial ended",
    label: "First payment failed",
    element: (
      <TrialEnded
        reason="payment_failed"
        workspaceName="Acme"
        trialEndedLabel="12 March"
        pausedLabel="12 March, 17:00 UTC"
        keptUntilLabel="10 June"
        summary={{ agents: 3, runs: 41 }}
        billingUrl={BILLING_URL}
        appUrl={APP_URL}
      />
    ),
  },
  {
    id: "subscription-ending/seven-days",
    group: "Subscription ending",
    label: "Seven days left",
    element: (
      <SubscriptionEnding
        workspaceName="Acme"
        endsLabel="12 March"
        daysLeft={7}
        keptUntilLabel="10 June"
        billingUrl={BILLING_URL}
        appUrl={APP_URL}
      />
    ),
  },
  {
    id: "subscription-ending/three-days",
    group: "Subscription ending",
    label: "Three days left",
    element: (
      <SubscriptionEnding
        workspaceName="Acme"
        endsLabel="12 March"
        daysLeft={3}
        keptUntilLabel="10 June"
        billingUrl={BILLING_URL}
        appUrl={APP_URL}
      />
    ),
  },
  {
    id: "subscription-ending/tomorrow",
    group: "Subscription ending",
    label: "Last day",
    element: (
      <SubscriptionEnding
        workspaceName="Acme"
        endsLabel="12 March"
        daysLeft={1}
        keptUntilLabel="10 June"
        billingUrl={BILLING_URL}
        appUrl={APP_URL}
      />
    ),
  },
  {
    id: "archive-expiring/with-agents",
    group: "Archive expiring",
    label: "With coworkers",
    element: (
      <ArchiveExpiring
        workspaceName="Acme"
        pausedLabel="12 March"
        deletionLabel="10 June"
        agentCount={3}
        billingUrl={BILLING_URL}
        appUrl={APP_URL}
      />
    ),
  },
  {
    id: "archive-expiring/no-agents",
    group: "Archive expiring",
    label: "No coworkers",
    element: (
      <ArchiveExpiring
        workspaceName={null}
        pausedLabel="12 March"
        deletionLabel="10 June"
        agentCount={0}
        billingUrl={BILLING_URL}
        appUrl={APP_URL}
      />
    ),
  },
  {
    id: "renewal-reminder/seven-days",
    group: "Renewal reminder",
    label: "A week before the renewal",
    element: (
      <RenewalReminder
        workspaceName="Acme"
        renewsLabel="29 October"
        daysLeft={7}
        amountLabel="$49.00"
        billingUrl={BILLING_URL}
        appUrl={APP_URL}
      />
    ),
  },
];
