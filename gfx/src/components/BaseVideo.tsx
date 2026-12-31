import { useCallback, useLayoutEffect, useRef, type ComponentProps } from "react"
import { getRemotionEnvironment, OffthreadVideo, useCurrentFrame, useDelayRender } from "remotion"
import { holdFrame } from "./decodedFrame"

type Props = ComponentProps<typeof OffthreadVideo>

// OffthreadVideo releases its fetch handle before Img installs its decode
// handle. Keep capture closed across that handoff, including a slow commit.
function DecodedVideo({ onVideoFrame, ...props }: Props) {
  const frame = useCurrentFrame()
  const { delayRender, continueRender } = useDelayRender()
  const release = useRef<(() => void) | null>(null)
  useLayoutEffect(() => {
    const done = holdFrame(frame, delayRender, continueRender)
    release.current = done
    return done
  }, [frame, delayRender, continueRender])
  const ready = useCallback((image: CanvasImageSource) => {
    onVideoFrame?.(image)
    release.current?.()
  }, [onVideoFrame])
  return <OffthreadVideo {...props} onVideoFrame={ready} />
}

export function BaseVideo(props: Props) {
  const frame = useCurrentFrame()
  if (!getRemotionEnvironment().isRendering || !window.remotion_videoEnabled) return <OffthreadVideo {...props} />
  // An old image's completion must never unlock a different frame. Keep
  // playback unkeyed, and never wait for pixels in an audio-only pass.
  return <DecodedVideo key={frame} {...props} />
}
