import { Component, type ReactNode } from "react";

import { t } from "@/lib/i18n";
import { isStaleChunkError, reloadForStaleChunks } from "@/lib/stale-chunks";
import { TAKO_VIEWBOX } from "@/tako/draw";
import { stillTakoMarkup } from "@/tako/engine";

const brokenTako = stillTakoMarkup("sad", { ink: "#f75e51" });

// React unmounts everything below a root that has no error boundary when a render or an effect throws (react.dev,
// "Catching rendering errors with an error boundary"), which left a page showing only the body's background.
export class PageBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  // the page lost a file it loads later (the app or dev server swapped its files): one quiet reload fixes it
  componentDidCatch(error: unknown) {
    console.error(error);
    if (isStaleChunkError(error)) { try { reloadForStaleChunks(); } catch { /* storage refused: the button still reloads */ } }
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div role="alert" className="flex min-h-[100dvh] items-center justify-center p-6 text-center">
        <div className="flex max-w-md flex-col items-center">
          <svg viewBox={TAKO_VIEWBOX} width={96} height={96} aria-hidden="true" overflow="visible" dangerouslySetInnerHTML={{ __html: brokenTako }} />
          <h1 className="mt-5 text-lg font-semibold tracking-[-0.01em] text-ink">{t("page.broken.title")}</h1>
          {/* the error itself stays in the console: a person reads what to do, never a stack or a file name */}
          <p className="mt-1.5 text-sm font-medium text-ink-secondary">{isStaleChunkError(this.state.error) ? t("error.plain.updated") : t("page.broken.body")}</p>
          <button type="button" className="mt-5 inline-flex h-10 cursor-pointer items-center rounded-full bg-[#c9f63f] px-5 text-sm font-semibold text-[#1b1b1f] transition-colors hover:bg-[#bde834] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink active:scale-[0.97]" onClick={() => location.reload()}>
            {t("page.broken.reload")}
          </button>
        </div>
      </div>
    );
  }
}
