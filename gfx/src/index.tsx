import "@fontsource-variable/inter"
import React from "react"
import { Composition, registerRoot } from "remotion"
import { defaultProps, Main } from "./Main"
import gallery from "./moves-gallery.json"
import { MovesGallery, MovesSheet } from "./MovesGallery"
import { Shots } from "./Shots"
import type { MainProps } from "./types"

const metadata = (props: MainProps) => ({
  width: props.width,
  height: props.height,
  fps: props.fps,
  durationInFrames: Math.max(1, props.durationInFrames),
})

function Root() {
  return (
    <>
    <Composition id="Moves" component={MovesGallery} defaultProps={{ move: "rise" }} width={540} height={540} fps={30} durationInFrames={30} />
    <Composition id="MovesSheet" component={MovesSheet} defaultProps={{ frames: [0] }} width={540} height={540} fps={30} durationInFrames={30}
      calculateMetadata={({ props }) => ({ durationInFrames: gallery.length * props.frames.length })} />
    <Composition
      id="Cutroom"
      component={Main}
      defaultProps={defaultProps}
      width={1080}
      height={1920}
      fps={30}
      durationInFrames={300}
      calculateMetadata={({ props }: { props: MainProps }) => metadata(props)}
    />
    <Composition
      id="Shots"
      component={Shots}
      defaultProps={{ ...defaultProps, shots: [{ frame: 0 }] }}
      width={1080}
      height={1920}
      fps={30}
      durationInFrames={300}
      // Components read the program's length from the composition, so it stays unless there are more shots.
      calculateMetadata={({ props }) => ({ ...metadata(props), durationInFrames: Math.max(1, props.durationInFrames, props.shots.length) })}
    />
    </>
  )
}

registerRoot(Root)
