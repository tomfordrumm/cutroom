// Separate stills of the composition in one render: frame i of "Shots" is
// Main at shots[i].frame. One browser, one server and warm pages draw them all,
// where a render per still would start each of those anew.
import { Freeze, useCurrentFrame } from "remotion"
import { Main } from "./Main"
import type { MainProps, Shot } from "./types"

export function Shots({ shots, ...props }: MainProps & { shots: Shot[] }) {
  const index = Math.min(useCurrentFrame(), shots.length - 1)
  const shot = shots[index]
  // The key mounts every shot afresh: nothing is left of the one before it.
  return (
    <Freeze key={index} frame={shot.frame}>
      <Main {...(props as MainProps)} isolate={shot.isolate ?? null} shot={index} />
    </Freeze>
  )
}
