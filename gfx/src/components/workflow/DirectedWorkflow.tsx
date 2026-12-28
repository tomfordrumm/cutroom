import React from "react"
import { useCurrentFrame, useVideoConfig } from "remotion"
import type { OverlayProps } from "../../types"
import { SceneTransition } from "./SceneTransition"
import {
  joinState,
  ramp,
  sharedItems,
  sameSelection,
  type WorkflowAction as Action,
  type Trail,
} from "../workflowMotion"
import { WorkflowStage, type Direction } from "./Stage"
import { DocumentFile, InstructionSheet, ToolConnections } from "./Objects"
import { SceneRows } from "./SceneRows"
import { Conversation, RecordList } from "./Records"

export function WorkflowContent({
  data,
  context,
  seconds,
  ...direction
}: Direction & { data: Action; context?: Trail; seconds?: number }) {
  switch (data.step) {
    case "compose":
      return <SceneRows style={direction.style} rows={data.rows!} lead={data.lead} seconds={seconds} />
    case "brief":
      return <InstructionSheet {...direction} items={data.items!} exclude={data.exclude} />
    case "connect":
      return <ToolConnections {...direction} items={data.items!} />
    case "filter":
    case "save":
      return <RecordList {...direction} data={data} retained={sameSelection(context?.previous, data)} />
    case "document":
      return <DocumentFile {...direction} body={data.body!} file={data.text!} />
    default:
      return <Conversation {...direction} data={data} context={context} />
  }
}

// A different art direction is a cut. Within one direction keep the shell,
// dissolve only the contents and never stack two text planes.
export function DirectedWorkflow({ props, theme }: OverlayProps) {
  const current = props as Action & { trail?: Trail }
  const style = current.workflowStyle!
  const { fps, durationInFrames } = useVideoConfig()
  const frame = useCurrentFrame()
  const end = Math.max(1, durationInFrames - 1)
  const previous = current.trail?.previous
  const matches = sharedItems(previous, current)
  const move = ramp(frame, 0, Math.min(0.5 * fps, end * 0.45))
  const prior =
    previous?.workflowStyle === style && previous.step !== "compose" && current.step !== "compose"
      ? previous
      : undefined
  const { leaving, exit, enter } = joinState(current, prior, frame / fps, end / fps)
  const data = leaving ? prior! : current
  const context = leaving ? current.trail?.prior : current.trail
  const progress = leaving ? 1 : frame / end
  const portrait = !!data.portrait
  const closed = portrait ? ramp(progress, 0.67, 0.74) : 1
  const dir = { style, progress }
  const stage = (
    <WorkflowStage
      openSurface={data.step === "compose"}
      {...dir}
      portrait={portrait}
      closed={closed}
      theme={theme}
      title={data.title}
      secondaryTitle={data.lead !== undefined}
    >
      <div
        style={{
          minHeight: 610,
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
          opacity: leaving ? 1 - exit : enter,
          transform: "translateY(" + (leaving ? -exit : 1 - enter) * 18 + "px)",
        }}
      >
        <WorkflowContent {...dir} seconds={frame / fps} data={data} context={context} />
      </div>
    </WorkflowStage>
  )
  if (!matches.size || !previous) return stage
  const source =
    move < 1 ? (
      <WorkflowStage
        style={style}
        openSurface
        theme={theme}
        title={previous.title}
        secondaryTitle={previous.lead !== undefined}
        portrait={false}
        closed={1}
        progress={1}
      >
        <SceneRows style={style} rows={previous.rows!} lead={previous.lead} seconds={Infinity} />
      </WorkflowStage>
    ) : null
  return (
    <SceneTransition source={source} matches={matches} progress={move}>
      {stage}
    </SceneTransition>
  )
}
