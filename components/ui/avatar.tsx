import * as React from "react"
import * as AvatarPrimitive from "@radix-ui/react-avatar"

import { cn } from "@/lib/utils"
import { useLectioImageSrc } from "@/lib/use-lectio-image"

function Avatar({
  className,
  ...props
}: React.ComponentProps<typeof AvatarPrimitive.Root>) {
  return (
    <AvatarPrimitive.Root
      data-slot="avatar"
      className={cn(
        "relative flex size-8 shrink-0 overflow-hidden rounded-full",
        className
      )}
      {...props}
    />
  )
}

/** Lectio-hosted sources go through the session-safe image gate. */
function AvatarImage({
  className,
  src,
  ...props
}: React.ComponentProps<typeof AvatarPrimitive.Image>) {
  const gatedSrc = useLectioImageSrc(src)
  return (
    <AvatarPrimitive.Image
      data-slot="avatar-image"
      className={cn("aspect-square size-full", className)}
      src={gatedSrc}
      {...props}
    />
  )
}

type FallbackAvatarImageProps = React.ComponentProps<typeof AvatarPrimitive.Image> & {
  fallbackSrc?: string | null
}

/** Tries an authenticated Lectio portrait if a custom image cannot be loaded. */
function FallbackAvatarImage({
  src,
  fallbackSrc,
  onError,
  ...props
}: FallbackAvatarImageProps) {
  const [currentSrc, setCurrentSrc] = React.useState(src)

  React.useEffect(() => {
    setCurrentSrc(src)
  }, [src, fallbackSrc])

  if (!currentSrc) return null

  return (
    <AvatarImage
      {...props}
      src={currentSrc}
      onError={(event) => {
        if (fallbackSrc && currentSrc !== fallbackSrc) {
          setCurrentSrc(fallbackSrc)
          return
        }
        onError?.(event)
      }}
    />
  )
}

function AvatarFallback({
  className,
  ...props
}: React.ComponentProps<typeof AvatarPrimitive.Fallback>) {
  return (
    <AvatarPrimitive.Fallback
      data-slot="avatar-fallback"
      className={cn(
        "bg-muted flex size-full items-center justify-center rounded-full",
        className
      )}
      {...props}
    />
  )
}

export { Avatar, AvatarImage, FallbackAvatarImage, AvatarFallback }
