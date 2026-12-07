/**
 * The notice under the bar when a page started using a model without a dialog (its type, or "Always allow", let it
 * through): it never takes the focus and stays until dismissed or acted on. "Manage" opens the AI models panel; "Not
 * this page" refuses the page and says so in place.
 */

import { CircleCheck, LoaderCircle, Sparkles, X } from "lucide-react";
import { Button, IconButton } from "@openartifactsai/ui";
import { t } from "../../lib/i18n.ts";
import { useBoot, useShell } from "../store.ts";
import { noticeStep } from "../usage-actions.ts";
import { typeNameOf } from "../../lib/usage.ts";

export function UsageNoticeBar() {
  const boot = useBoot();
  const notice = useShell((state) => state.usageNotice);
  if (!notice || notice.artifactId !== boot.id) return null;
  const denied = notice.state === "denied";
  const busy = notice.state === "busy";
  const type = typeNameOf(boot.typeTitle, boot.type);
  return (
    <div
      role="status"
      data-shell-usage-notice={notice.state}
      className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-accent-soft px-3 py-1.5 text-xs text-fg max-sm:px-2"
    >
      <span className="flex min-w-0 flex-1 items-center gap-2 max-sm:basis-full max-sm:items-start">
        {denied ? (
          <CircleCheck className="size-3.5 shrink-0 text-success max-sm:mt-px" />
        ) : (
          <Sparkles className="size-3.5 shrink-0 text-accent max-sm:mt-px" />
        )}
        <span className="min-w-0 flex-1">
          {denied ? (
            t("usageNoticeDenied")
          ) : (
            <>
              <span className="font-medium">
                {t("usageNoticeText", { source: notice.source })}
              </span>
              <span className="text-fg-muted">
                {" "}
                ·{" "}
                {notice.scope === "type"
                  ? t("usageNoticeWhyType", { type })
                  : t("usageNoticeWhyAll")}
              </span>
            </>
          )}
          {notice.state === "failed" && notice.error ? (
            <span className="block text-danger">{notice.error}</span>
          ) : null}
        </span>
      </span>
      <span className="flex shrink-0 items-center gap-1 max-sm:ml-auto">
        {denied ? null : (
          <>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              data-usage-notice-manage=""
              onClick={() => void noticeStep({ kind: "manage" })}
            >
              {t("usageManage")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              data-usage-notice-deny=""
              icon={
                busy ? (
                  <LoaderCircle className="size-3 animate-spin motion-reduce:animate-none" />
                ) : undefined
              }
              onClick={() => void noticeStep({ kind: "deny" })}
            >
              {t("usageNotThisPage")}
            </Button>
          </>
        )}
        <IconButton
          data-usage-notice-dismiss=""
          label={t("usageDismiss")}
          size="sm"
          icon={<X className="size-3.5" />}
          onClick={() => void noticeStep({ kind: "dismiss" })}
        />
      </span>
    </div>
  );
}
