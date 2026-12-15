import type { CloudDesktopStep, CloudDesktopView } from "@/lib/cloud-desktop";
import type { CloudAddView } from "@/lib/cloud-plan";

export function sellsDuskCloud(): boolean {
  return false;
}

const PURCHASE_STEPS: ReadonlySet<CloudDesktopStep> = new Set(["get", "finish"]);

export function withoutCloudPurchase(view: CloudDesktopView | null): CloudDesktopView | null {
  return view && PURCHASE_STEPS.has(view.step) && !sellsDuskCloud() ? null : view;
}

const OFFER_VIEWS: ReadonlySet<CloudAddView["kind"]> = new Set(["offer", "waiting", "unreachable", "error"]);

export function withoutOfferAfterSignIn(view: CloudAddView | null, signingIn: boolean): CloudAddView | null {
  return view && signingIn && OFFER_VIEWS.has(view.kind) && !sellsDuskCloud() ? { kind: "settings" } : view;
}
