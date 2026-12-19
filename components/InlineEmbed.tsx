import { useState } from 'preact/hooks';
import { ExternalLink, ImageIcon, Play } from 'lucide-react';
import { useTranslation } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { LectioImg } from '@/components/LectioImg';
import type { FileViewerItem } from '@/components/FileViewer';
import { fileExtension, type ImageEmbed, type YouTubeEmbed } from '@/lib/inline-embeds';

/**
 * Previews under a lesson note or homework text: YouTube thumbnail cards and
 * inline images from direct image links. Nothing here talks to Lectio, and no
 * iframe is embedded; if the page blocks the thumbnail/image (CSP, offline,
 * dead link), the card falls back to a plain link card.
 */
export function InlineEmbedList({
  embeds,
  onOpenImage,
  className,
}: {
  embeds: (YouTubeEmbed | ImageEmbed)[];
  onOpenImage: (item: FileViewerItem) => void;
  className?: string;
}) {
  if (embeds.length === 0) return null;
  return (
    <div className={cn('grid gap-3 sm:grid-cols-2', className)} data-bl-inline-embeds="">
      {embeds.map((embed) =>
        embed.kind === 'youtube' ? (
          <YouTubeCard key={`yt-${embed.videoId}`} embed={embed} />
        ) : (
          <InlineImage key={embed.url} embed={embed} onOpen={onOpenImage} />
        ),
      )}
    </div>
  );
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

function LinkCard({
  href,
  title,
  subtitle,
  icon,
}: {
  href: string;
  title: string;
  subtitle: string;
  icon: preact.ComponentChildren;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      data-no-activity-modal="true"
      className="group flex min-h-14 items-center gap-3 rounded-xl border border-border bg-background/60 px-4 py-3 no-underline transition-[background-color,border-color] duration-150 hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-foreground">{title}</span>
        <span className="block truncate text-xs text-muted-foreground">{subtitle}</span>
      </span>
      <ExternalLink size={14} className="shrink-0 text-muted-foreground" />
    </a>
  );
}

function YouTubeCard({ embed }: { embed: YouTubeEmbed }) {
  const { t } = useTranslation();
  const [thumbFailed, setThumbFailed] = useState(false);
  const title = embed.title || t('lessonOverlay.youtubeVideo');

  if (thumbFailed) {
    return (
      <LinkCard
        href={embed.url}
        title={title}
        subtitle={t('lessonOverlay.watchOnYoutube')}
        icon={<Play size={16} />}
      />
    );
  }

  return (
    <a
      href={embed.url}
      target="_blank"
      rel="noopener noreferrer"
      data-no-activity-modal="true"
      aria-label={`${title} – ${t('lessonOverlay.watchOnYoutube')}`}
      className="group block w-full max-w-[440px] overflow-hidden rounded-xl border border-border bg-background/60 no-underline transition-[border-color,box-shadow] duration-200 hover:border-[color-mix(in_oklch,var(--border)_60%,var(--foreground)_25%)] hover:shadow-[0_6px_20px_-12px_oklch(0_0_0/0.35)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      <span className="relative block aspect-video overflow-hidden bg-[oklch(0.18_0_0)]">
        <LectioImg
          src={embed.thumbnailUrl}
          alt=""
          loading="lazy"
          referrerpolicy="no-referrer"
          onError={() => setThumbFailed(true)}
          className="block h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.02] motion-reduce:transition-none motion-reduce:group-hover:scale-100"
        />
        <span
          aria-hidden="true"
          className="absolute left-1/2 top-1/2 inline-flex size-12 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-[oklch(0_0_0/0.62)] text-[oklch(1_0_0)] shadow-[0_4px_16px_oklch(0_0_0/0.35)] transition-[background-color,transform] duration-150 group-hover:scale-105 group-hover:bg-[oklch(0.55_0.22_27)] motion-reduce:group-hover:scale-100"
        >
          <Play size={20} className="translate-x-px fill-current" />
        </span>
      </span>
      <span className="flex items-center gap-2 px-4 py-3">
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium text-foreground">{title}</span>
          <span className="block text-xs text-muted-foreground">{t('lessonOverlay.watchOnYoutube')}</span>
        </span>
        <ExternalLink size={14} className="shrink-0 text-muted-foreground" />
      </span>
    </a>
  );
}

function InlineImage({ embed, onOpen }: { embed: ImageEmbed; onOpen: (item: FileViewerItem) => void }) {
  const { t } = useTranslation();
  const [failed, setFailed] = useState(false);
  const title = embed.title || t('lessonOverlay.imageLink');

  if (failed) {
    return <LinkCard href={embed.url} title={title} subtitle={hostOf(embed.url)} icon={<ImageIcon size={16} />} />;
  }

  return (
    <button
      type="button"
      onClick={() => onOpen({ url: embed.url, name: title, ext: fileExtension(embed.url), kind: 'image' })}
      aria-label={`${title} – ${t('lessonOverlay.openImage')}`}
      title={t('lessonOverlay.openImage')}
      className="group block w-full cursor-zoom-in overflow-hidden rounded-xl border border-border bg-[color-mix(in_oklch,var(--muted)_35%,transparent)] p-0 text-left transition-[border-color] duration-150 hover:border-[color-mix(in_oklch,var(--border)_60%,var(--foreground)_25%)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring sm:col-span-2"
    >
      <LectioImg
        src={embed.url}
        alt={title}
        loading="lazy"
        referrerpolicy="no-referrer"
        onError={() => setFailed(true)}
        className="mx-auto block max-h-[320px] w-auto max-w-full object-contain"
      />
      <span className="block truncate border-t border-border/60 px-4 py-2 text-xs text-muted-foreground">
        {title} · {hostOf(embed.url)}
      </span>
    </button>
  );
}
