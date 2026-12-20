import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "preact/compat";
import {
  Bug,
  Camera,
  CheckCircle2,
  ImagePlus,
  Lightbulb,
  Loader2,
  MessageCircle,
  MoreHorizontal,
  Paperclip,
  Send,
  TriangleAlert,
  X,
} from "lucide-react";

import { ensureSupabaseSession } from "@/lib/supabase/session";
import {
  FEEDBACK_MAX_IMAGES,
  listMyFeedback,
  submitFeedback,
  type FeedbackCategory,
  type FeedbackImageUpload,
} from "@/lib/supabase/resources/feedback";
import { canCaptureScreen, captureScreenSnapshot } from "@/lib/screen-capture";
import { capture, getDistinctId } from "@/lib/posthog";
import { useTranslation, type TranslationKey } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { FEEDBACK_IMAGE_MAX_BYTES, prepareFeedbackImage, takeFeedbackImages } from "@/lib/feedback-image";
import { formatShortcut } from "@/lib/platform-keys";
import { getSettings } from "@/lib/settings-storage";
import { isBlockingOverlayOpen, OVERLAY_ATTRIBUTE_FILTER } from "@/lib/feedback-fab-visibility";
import { FeedbackInbox } from "@/components/FeedbackInbox";
import { Badge } from "@/components/ui/badge";
import {
  ExtensionHealthInlineNotice,
  useExtensionHealth,
} from "@/components/ExtensionHealth";

type Props = {
  schoolId: string | number | null | undefined;
  studentId: string | null | undefined;
  browserInfo?: string;
  lectioVersion?: string;
};

const CATEGORIES: {
  id: FeedbackCategory;
  label: TranslationKey;
  hint: TranslationKey;
  icon: typeof Bug;
}[] = [
  {
    id: "bug",
    label: "feedbackWidget.catBug",
    hint: "feedbackWidget.catBugHint",
    icon: Bug,
  },
  {
    id: "idea",
    label: "feedbackWidget.catIdea",
    hint: "feedbackWidget.catIdeaHint",
    icon: Lightbulb,
  },
  {
    id: "other",
    label: "feedbackWidget.catOther",
    hint: "feedbackWidget.catOtherHint",
    icon: MoreHorizontal,
  },
];

const EASE = "cubic-bezier(0.16, 1, 0.3, 1)";

async function fileToBase64(file: File): Promise<{
  base64: string;
  mimeType: string;
  byteSize: number;
  width?: number;
  height?: number;
}> {
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  if (bytes.byteLength > FEEDBACK_IMAGE_MAX_BYTES * 1.4) {
    throw new Error("image_too_large");
  }
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  const base64 = btoa(binary);

  let width: number | undefined;
  let height: number | undefined;
  if (file.type.startsWith("image/")) {
    try {
      const bmp = await createImageBitmap(file);
      width = bmp.width;
      height = bmp.height;
      bmp.close();
    } catch {
      /* ignore */
    }
  }

  return {
    base64,
    mimeType: file.type || "image/jpeg",
    byteSize: bytes.byteLength,
    width,
    height,
  };
}

export function FeedbackWidget({
  schoolId,
  studentId,
  browserInfo,
  lectioVersion,
}: Props) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState<FeedbackCategory>("bug");
  const [message, setMessage] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [previewUrls, setPreviewUrls] = useState<string[]>([]);
  // Settings → Generelt → "Vis feedback-knap". Off hides only the floating
  // button; the sheet still opens from the user menu and the palette.
  const [showButton, setShowButton] = useState(
    () => getSettings().behavior?.showFeedbackButton !== false,
  );
  const [sending, setSending] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [view, setView] = useState<"compose" | "inbox">("compose");
  const [unreadCount, setUnreadCount] = useState(0);
  const { health } = useExtensionHealth();

  const host = useFeedbackHost();
  const rootRef = useRef<HTMLDivElement>(null);
  const overlayOpen = useBlockingOverlayOpen(rootRef);
  // A modal or one of our sheets is on screen: the closed widget steps aside
  // (it sat on top of the sheets' own buttons). The setting is untouched.
  const stepAside = overlayOpen && !open;
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const screenCaptureAvailable = useMemo(() => canCaptureScreen(), []);

  const schoolIdNum = useMemo(() => {
    if (typeof schoolId === "number") return schoolId;
    if (typeof schoolId === "string" && schoolId) {
      const n = parseInt(schoolId, 10);
      return Number.isFinite(n) ? n : null;
    }
    return null;
  }, [schoolId]);

  const busy = sending || capturing;
  const hasHealthWarning = Boolean(
    health?.updateAvailable || health?.issues.some((issue) => issue.severity !== "info"),
  );
  const canSubmit =
    Boolean(studentId && schoolIdNum && message.trim()) && !busy;

  const refreshUnreadCount = useCallback(async () => {
    if (!studentId) {
      setUnreadCount(0);
      return;
    }

    try {
      const items = await listMyFeedback();
      setUnreadCount(items.filter((item) => item.is_unread).length);
    } catch {
      // The badge is supplementary; inbox errors are shown when it is opened.
    }
  }, [studentId]);

  useEffect(() => {
    const sync = () => setShowButton(getSettings().behavior?.showFeedbackButton !== false);
    window.addEventListener("betterlectio:feedbackButtonToggled", sync);
    window.addEventListener("betterlectio:settings-hydrated", sync);
    return () => {
      window.removeEventListener("betterlectio:feedbackButtonToggled", sync);
      window.removeEventListener("betterlectio:settings-hydrated", sync);
    };
  }, []);

  useEffect(() => {
    // Announcements, the user menu ("Hjælp & feedback") and the palette.
    const openFromAnnouncement = () => setOpen(true);
    window.addEventListener("betterlectio:openFeedback", openFromAnnouncement);
    return () =>
      window.removeEventListener("betterlectio:openFeedback", openFromAnnouncement);
  }, []);

  useEffect(() => {
    void refreshUnreadCount();

    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") {
        void refreshUnreadCount();
      }
    };
    const interval = window.setInterval(refreshWhenVisible, 60_000);
    window.addEventListener("focus", refreshWhenVisible);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", refreshWhenVisible);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [refreshUnreadCount]);

  useEffect(() => {
    const urls = files.map((f) => URL.createObjectURL(f));
    setPreviewUrls(urls);
    return () => urls.forEach((url) => URL.revokeObjectURL(url));
  }, [files]);

  // Reset form shortly after close so exit animation stays clean
  useEffect(() => {
    if (open) return;
    const t = window.setTimeout(() => {
      setDone(false);
      setError(null);
      setSending(false);
      setCapturing(false);
      setCategory("bug");
      setMessage("");
      setFiles([]);
      setView("compose");
    }, 220);
    return () => window.clearTimeout(t);
  }, [open]);

  // Escape + click outside to close. No body scroll lock — corner popover.
  useEffect(() => {
    if (!open) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    };

    const onPointerDown = (e: MouseEvent | PointerEvent) => {
      if (busy) return;
      const root = rootRef.current;
      if (!root) return;
      if (e.target instanceof Node && !root.contains(e.target)) {
        setOpen(false);
      }
    };

    document.addEventListener("keydown", onKeyDown, true);
    const t = window.setTimeout(() => {
      document.addEventListener("pointerdown", onPointerDown, true);
    }, 0);

    requestAnimationFrame(() => {
      if (!done) textareaRef.current?.focus();
    });

    return () => {
      window.clearTimeout(t);
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [open, busy, done]);

  const hintKey = CATEGORIES.find((c) => c.id === category)?.hint;
  const hint = hintKey ? t(hintKey) : "";

  const imagesFull = files.length >= FEEDBACK_MAX_IMAGES;

  /** Add picked, pasted, dropped or captured images (at most 3 in total). */
  const acceptFiles = (incoming: Iterable<File> | ArrayLike<File> | null | undefined) => {
    const list = Array.from(incoming ?? []);
    if (list.length === 0) return;
    const { accepted, rejectedType, overLimit } = takeFeedbackImages(files.length, list, FEEDBACK_MAX_IMAGES);
    if (accepted.length) setFiles((prev) => [...prev, ...accepted].slice(0, FEEDBACK_MAX_IMAGES));
    if (overLimit) setError(t("navShell.feedback.tooManyImages"));
    else if (rejectedType) setError(t("feedbackWidget.onlyImages"));
    else setError(null);
  };

  const removeFile = (index: number) => {
    setFiles((prev) => prev.filter((_, i) => i !== index));
    setError(null);
  };

  const onPaste = (e: ClipboardEvent) => {
    if (!open || done || view !== "compose" || busy) return;
    const items = Array.from(e.clipboardData?.items ?? []);
    const pasted = items
      .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
      .map((item) => item.getAsFile())
      .filter((f): f is File => Boolean(f));
    if (pasted.length === 0) return; // plain text paste goes to the textarea
    e.preventDefault();
    acceptFiles(pasted);
  };

  const onCaptureScreen = async () => {
    if (!screenCaptureAvailable || busy || imagesFull) return;
    setCapturing(true);
    setError(null);

    const root = rootRef.current;
    // Hide the whole widget so it (and the "sharing" chrome) don't dominate
    // the frame. Visibility keeps layout; opacity would still composite.
    const prevVisibility = root?.style.visibility ?? "";

    try {
      const result = await captureScreenSnapshot({
        beforeCapture: () => {
          if (root) root.style.visibility = "hidden";
        },
      });

      if (root) root.style.visibility = prevVisibility;

      if (!result) {
        // User cancelled the picker — silent
        return;
      }

      acceptFiles([result.file]);
    } catch (e) {
      if (root) root.style.visibility = prevVisibility;
      setError(e instanceof Error ? e.message : t("feedbackWidget.screenshotFailed"));
    } finally {
      if (root) root.style.visibility = prevVisibility;
      setCapturing(false);
    }
  };

  const onSubmit = async () => {
    if (!canSubmit || !studentId || schoolIdNum == null) return;
    setSending(true);
    setError(null);
    try {
      const authenticated = await ensureSupabaseSession(String(schoolIdNum), "unknown", studentId);
      if (!authenticated) {
        setError(t("feedbackWidget.sessionFailed"));
        return;
      }

      // Never let an image block the message: shrink/convert each one, and
      // if that fails send the rest with a warning (feedback 9005e0b7).
      const images: FeedbackImageUpload[] = [];
      let prepFailed = 0;
      for (const f of files.slice(0, FEEDBACK_MAX_IMAGES)) {
        try {
          images.push(await fileToBase64(await prepareFeedbackImage(f)));
        } catch (imageError) {
          console.warn("[feedback] could not prepare image:", imageError);
          prepFailed += 1;
        }
      }

      const result = await submitFeedback({
        studentId,
        schoolId: schoolIdNum,
        category,
        message,
        browserInfo,
        lectioVersion,
        images,
      });

      if (!result.ok) {
        setError(result.error || t("feedbackWidget.sendFailed"));
        return;
      }

      const attached = result.attachedCount ?? 0;
      const failed = prepFailed + (result.failedCount ?? 0);
      capture("feedback_submitted", getDistinctId(studentId), {
        feedback_id: result.feedbackId,
        category,
        platform: "extension",
        has_screenshot: attached > 0,
        image_count: attached,
        attachment_error: result.attachmentError ?? (prepFailed ? "image_prepare_failed" : null),
      });

      // Text landed; keep a soft warning if an image failed (text still saved).
      if (failed > 0) {
        setError(
          files.length > 1
            ? t("navShell.feedback.someImagesFailed", { n: failed })
            : t("feedbackWidget.attachmentFailed"),
        );
      } else {
        setError(null);
      }
      setDone(true);
      setMessage("");
      setFiles([]);
    } catch (e) {
      setError(e instanceof Error ? e.message : t("feedbackWidget.sendFailed"));
    } finally {
      setSending(false);
    }
  };

  const widget = (
    <div
      ref={rootRef}
      // Beskeder leaves room for the floating button when this is present.
      data-bl-feedback-root={showButton ? "" : undefined}
      data-bl-feedback-widget
      data-bl-feedback-hidden={stepAside ? "" : undefined}
      aria-hidden={stepAside ? true : undefined}
      className="pointer-events-none fixed bottom-4 right-4 z-[2147483000] flex flex-col items-end gap-3 sm:bottom-5 sm:right-5"
      onPaste={onPaste as any}
      onKeyDown={(e: any) => {
        if (
          open &&
          !done &&
          (e.ctrlKey || e.metaKey) &&
          e.key === "Enter" &&
          canSubmit
        ) {
          e.preventDefault();
          onSubmit();
        }
      }}
    >
      {/* Expandable panel — grows from bottom-right toward the FAB */}
      <div
        id="bl-feedback-panel"
        role="dialog"
        aria-modal="false"
        aria-labelledby="bl-feedback-title"
        aria-hidden={!open}
        // Closed = out of the tab order too (it is only faded out).
        inert={!open || undefined}
        className={cn(
          "h-[min(680px,calc(100dvh-6.5rem))] min-h-0 w-[min(calc(100vw-2.5rem),420px)] origin-bottom-right overflow-hidden rounded-2xl border border-border bg-background",
          "shadow-[0_12px_40px_oklch(0_0_0/0.14),0_2px_8px_oklch(0_0_0/0.06)]",
          "dark:shadow-[0_12px_40px_oklch(0_0_0/0.45),0_2px_8px_oklch(0_0_0/0.2)]",
          "transition-[opacity,transform] duration-220",
          open
            ? "pointer-events-auto opacity-100 scale-100 translate-y-0"
            : "pointer-events-none opacity-0 scale-95 translate-y-2",
        )}
        style={{ transitionTimingFunction: EASE }}
      >
        {view === "inbox" ? (
          <FeedbackInbox
            onCompose={() => setView("compose")}
            onClose={() => setOpen(false)}
            onUnreadCountChange={setUnreadCount}
          />
        ) : done ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 px-7 py-8 text-center">
            <div className="flex size-14 items-center justify-center rounded-2xl bg-primary/10">
              <CheckCircle2 className="size-6 text-primary" />
            </div>
            <div className="flex flex-col gap-0.5">
              <h2
                id="bl-feedback-title"
                className="m-0 text-base font-semibold text-foreground"
              >
                {t("feedbackWidget.doneTitle")}
              </h2>
              <p className="m-0 mt-1 max-w-64 text-sm leading-relaxed text-muted-foreground">
                {t("feedbackWidget.doneBody")}
              </p>
              {error ? (
                <p className="mt-2 text-xs text-amber-600 dark:text-amber-400 m-0 max-w-[280px]">
                  {error}
                </p>
              ) : null}
            </div>
            <button
              type="button"
              onClick={() => setView("inbox")}
              className="mt-2 min-h-10 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90"
            >
              {t("feedbackWidget.seeMyMessages")}
            </button>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="min-h-10 rounded-lg px-4 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              {t("feedbackWidget.close")}
            </button>
          </div>
        ) : (
          <div className="flex h-full min-h-0 flex-col">
            {/* Header */}
            <div className="flex min-h-16 shrink-0 items-center justify-between gap-2 border-b border-border/60 px-4">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <MessageCircle className="size-4" />
              </div>
              <div className="min-w-0">
                <h2
                  id="bl-feedback-title"
                  className="m-0 text-sm font-semibold text-foreground"
                >
                  {t("feedbackWidget.title")}
                </h2>
                <p className="m-0 mt-0.5 text-[11px] text-muted-foreground">
                  {t("feedbackWidget.subtitle")}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setView("inbox")}
                className="ml-auto min-h-9 rounded-lg px-2.5 text-xs font-medium text-primary transition-colors hover:bg-primary/10"
              >
                {t("feedbackWidget.myMessages")}
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!busy) setOpen(false);
                }}
                className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-[color,background-color] duration-150 hover:bg-muted hover:text-foreground"
                aria-label={t("feedbackWidget.closeAria")}
              >
                <X className="size-4" />
              </button>
            </div>

            <div
              className="flex min-h-0 flex-1 flex-col gap-4 px-4 py-4"
              onDragOver={(e: DragEvent) => {
                if (e.dataTransfer?.types.includes("Files")) e.preventDefault();
              }}
              onDrop={(e: DragEvent) => {
                if (!e.dataTransfer?.files.length || busy) return;
                e.preventDefault();
                acceptFiles(Array.from(e.dataTransfer.files));
              }}
            >
              <ExtensionHealthInlineNotice />

              {/* Category pills */}
              <div
                className="grid shrink-0 grid-cols-3 gap-1 rounded-xl bg-muted/70 p-1"
                role="tablist"
                aria-label={t("feedbackWidget.categoryAria")}
              >
                {CATEGORIES.map((c) => {
                  const Icon = c.icon;
                  const active = category === c.id;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setCategory(c.id)}
                      className={cn(
                        "flex min-h-9 items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-medium transition-[color,background-color,box-shadow] duration-150",
                        active
                          ? "bg-background text-foreground shadow-sm ring-1 ring-border/50"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      <Icon className="size-3.5 shrink-0" />
                      {t(c.label)}
                    </button>
                  );
                })}
              </div>

              {/* Message */}
              <textarea
                ref={textareaRef}
                id="bl-feedback-message"
                value={message}
                onInput={(e) =>
                  setMessage((e.currentTarget as HTMLTextAreaElement).value)
                }
                placeholder={hint}
                rows={8}
                maxLength={4000}
                disabled={busy}
                className={cn(
                  "flex min-h-0 flex-1 resize-none rounded-2xl border border-input bg-muted/15 px-3.5 py-3 text-sm leading-relaxed shadow-xs outline-none",
                  "placeholder:text-muted-foreground/65",
                  "transition-[border-color,box-shadow] duration-150",
                  "focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/20",
                  "disabled:opacity-60",
                )}
              />

              {/* Images: up to 3, picked, pasted, dropped or captured */}
              <div className="flex shrink-0 flex-col gap-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  multiple
                  className="sr-only"
                  tabIndex={-1}
                  aria-hidden="true"
                  onChange={(e) => {
                    const input = e.currentTarget as HTMLInputElement;
                    acceptFiles(input.files ? Array.from(input.files) : []);
                    input.value = "";
                  }}
                />

                {previewUrls.length > 0 ? (
                  <ul className="m-0 flex list-none gap-2 p-0" aria-label={t("feedbackWidget.screenshot")}>
                    {previewUrls.map((previewUrl, index) => (
                      <li
                        key={previewUrl}
                        className="relative size-14 shrink-0 overflow-hidden rounded-xl border border-border bg-muted/40"
                        title={files[index]?.name.startsWith("screenshot-") ? t("feedbackWidget.screenshot") : files[index]?.name}
                      >
                        <img
                          src={previewUrl}
                          alt={t("navShell.feedback.imageAlt", { n: index + 1 })}
                          className="size-full object-cover"
                        />
                        <button
                          type="button"
                          onClick={() => removeFile(index)}
                          disabled={busy}
                          className={cn(
                            "absolute right-0.5 top-0.5 flex size-6 items-center justify-center rounded-full",
                            "bg-[oklch(0_0_0/0.6)] text-white shadow-sm transition-[background-color,transform] duration-150",
                            "hover:bg-[oklch(0_0_0/0.8)] active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                            "disabled:opacity-50",
                          )}
                          aria-label={t("navShell.feedback.removeImage", { n: index + 1 })}
                        >
                          <X className="size-3.5" />
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={busy || imagesFull}
                    onClick={() => fileInputRef.current?.click()}
                    title={t("feedbackWidget.uploadTitle")}
                    className={cn(
                      "inline-flex h-10 shrink-0 items-center gap-1.5 rounded-xl border border-dashed border-border px-3 text-xs font-medium text-foreground",
                      "transition-[color,background-color,border-color] duration-150",
                      "hover:border-primary/40 hover:bg-muted/50",
                      "disabled:cursor-not-allowed disabled:opacity-50",
                    )}
                  >
                    <ImagePlus className="size-3.5" />
                    {imagesFull ? t("navShell.feedback.imagesFull") : t("navShell.feedback.addImage")}
                  </button>

                  {screenCaptureAvailable ? (
                    <button
                      type="button"
                      disabled={busy || imagesFull}
                      onClick={onCaptureScreen}
                      title={t("feedbackWidget.captureTitle")}
                      className={cn(
                        "inline-flex h-10 shrink-0 items-center gap-1.5 rounded-xl border border-border px-3 text-xs font-medium",
                        "text-foreground transition-[color,background-color,border-color] duration-150",
                        "hover:border-primary/40 hover:bg-muted/50",
                        "disabled:cursor-not-allowed disabled:opacity-50",
                        capturing && "border-primary/40 bg-primary/5 text-primary",
                      )}
                    >
                      {capturing ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <Camera className="size-3.5" />
                      )}
                      {capturing ? t("feedbackWidget.capturing") : t("feedbackWidget.capture")}
                    </button>
                  ) : null}
                </div>

                {files.length === 0 ? (
                  <p className="m-0 text-[11px] text-muted-foreground/80">
                    <Paperclip className="mr-1 inline size-3 align-[-1px]" aria-hidden="true" />
                    {t("navShell.feedback.pasteHint", { shortcut: formatShortcut(["mod", "V"]) })}
                  </p>
                ) : null}
              </div>

              {error ? (
                <p
                  role="alert"
                  className="m-0 rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive"
                >
                  {error}
                </p>
              ) : null}
            </div>

            <div className="flex shrink-0 items-center justify-between gap-3 border-t border-border/60 px-4 py-3">
              <p className="m-0 text-[10px] text-muted-foreground">
                {t("navShell.feedback.sendHint", { shortcut: formatShortcut(["mod", "Enter"]) })}
              </p>
              <button
                type="button"
                disabled={!canSubmit}
                onClick={onSubmit}
                className={cn(
                  "inline-flex h-10 items-center gap-2 rounded-xl px-4 text-sm font-medium transition-[opacity,transform] duration-150",
                  "bg-primary text-primary-foreground",
                  "hover:opacity-90 active:scale-[0.98]",
                  "disabled:cursor-not-allowed disabled:opacity-45",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                )}
              >
                {sending ? (
                  <>
                    <Loader2 className="size-4 animate-spin" />
                    {t("feedbackWidget.sending")}
                  </>
                ) : (
                  <>
                    <Send className="size-4" />
                    {t("feedbackWidget.send")}
                  </>
                )}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* FAB — toggles the panel (hidden via Settings → "Vis feedback-knap") */}
      {showButton && !stepAside ? <button
        type="button"
        onClick={() => {
          if (!busy) setOpen((v) => !v);
        }}
        aria-expanded={open}
        aria-controls="bl-feedback-panel"
        aria-label={
          open
            ? t("feedbackWidget.closeAria")
            : `${t("feedbackWidget.openAria")}${unreadCount > 0 ? t("feedbackWidget.unreadSuffix", { n: unreadCount }) : ""}`
        }
        title={t("feedbackWidget.tooltip")}
        className={cn(
          "pointer-events-auto relative flex items-center gap-2 rounded-full bg-primary text-primary-foreground shadow-lg",
          // Phones: a 44 px icon-only button; the label stays for screen readers.
          "size-[44px] justify-center ring-1 ring-foreground/10 sm:h-12 sm:w-auto sm:justify-start sm:pl-3.5 sm:pr-4",
          "transition-[transform,box-shadow,background-color] duration-200",
          "hover:scale-[1.03] hover:shadow-xl active:scale-[0.97]",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
          open && "bg-primary/90",
          busy && "pointer-events-none opacity-80",
        )}
        style={{ transitionTimingFunction: EASE }}
      >
        {unreadCount > 0 ? (
          <Badge
            variant="destructive"
            className="absolute -right-1.5 -top-1.5 h-5 min-w-5 px-1 shadow-sm"
            aria-hidden="true"
          >
            {unreadCount > 99 ? "99+" : unreadCount}
          </Badge>
        ) : null}
        {unreadCount === 0 && hasHealthWarning ? (
          <span
            className="absolute -right-0.5 -top-0.5 flex size-4 items-center justify-center rounded-full bg-amber-500 text-white shadow-sm ring-2 ring-background"
            aria-hidden="true"
          >
            <TriangleAlert className="size-2.5" strokeWidth={2.5} />
          </span>
        ) : null}
        {open ? (
          <X className="size-5 shrink-0" />
        ) : (
          <MessageCircle className="size-5 shrink-0" />
        )}
        <span className="whitespace-nowrap text-sm font-medium tracking-tight max-sm:sr-only">
          {open ? t("feedbackWidget.fabClose") : t("feedbackWidget.fab")}
        </span>
      </button> : null}
    </div>
  );

  if (!host) return null;
  return createPortal(widget, host);
}

/**
 * True while a modal dialog or one of our sheets is open anywhere on the page
 * (`lib/feedback-fab-visibility.ts`). One MutationObserver on <body>, checked
 * at most once per frame; it only reads the DOM.
 */
function useBlockingOverlayOpen(rootRef: { current: HTMLElement | null }): boolean {
  const [openNow, setOpenNow] = useState(false);
  useEffect(() => {
    const body = document.body;
    if (!body || typeof MutationObserver === "undefined") return;
    let frame = 0;
    let last = false;
    const check = () => {
      frame = 0;
      const next = isBlockingOverlayOpen(document, rootRef.current);
      if (next !== last) {
        last = next;
        setOpenNow(next);
      }
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(check);
    };
    const observer = new MutationObserver(schedule);
    observer.observe(body, { childList: true, subtree: true, attributes: true, attributeFilter: OVERLAY_ATTRIBUTE_FILTER });
    check();
    return () => {
      observer.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [rootRef]);
  return openNow;
}

/**
 * The widget's own element at the END of #il-root (inside it so Tailwind and
 * the theme tokens apply). Portalling straight into #il-root put the floating
 * button before the navigation in the DOM, so it, not "Spring til indhold",
 * was the first thing Tab reached.
 */
function useFeedbackHost(): HTMLElement | null {
  const [host, setHost] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const parent = document.getElementById("il-root") || document.body;
    const el = document.createElement("div");
    el.setAttribute("data-bl-feedback-host", "");
    parent.appendChild(el);
    setHost(el);
    return () => {
      el.remove();
    };
  }, []);
  return host;
}
