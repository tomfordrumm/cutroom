import React, { useId } from "react"
import { Illustration } from "../../kit"
import { blue, ice, type Direction } from "./Stage"
import type { SceneItem } from "../workflowMotion"

type PictureProps = { picture: NonNullable<SceneItem["picture"]>; size: number; style: Direction["style"] }

// Art is sized in stage coordinates. The enclosing stage already scales for
// the output resolution, so override the pack's screen-space dimensions.
export function ScenePicture({ picture, size, style }: PictureProps) {
  const id = "material" + useId().replace(/:/g, "")
  if (picture.startsWith("pack:"))
    return (
      <Illustration
        id={picture.slice(5)}
        size={size}
        style={{ width: size, height: size, filter: "drop-shadow(0 10px 8px #1322391c)" }}
      />
    )
  const accent = style === "tech" ? ice : style === "editorial" ? "#184a87" : blue
  const dark = style === "tech" ? "#163756" : "#17375a"
  const bag = picture === "bag",
    bottle = picture === "bottle",
    sheet = picture === "sheet"
  const outline = bag
    ? "M38 9H202L197 43Q217 135 201 239L208 269Q122 281 32 269L39 239Q23 135 43 43Z"
    : bottle
      ? "M90 26H150V54Q150 74 169 79Q189 85 189 112V249Q189 273 164 273H76Q51 273 51 249V112Q51 85 71 79Q90 74 90 54Z"
      : sheet
        ? "M28 10H163L212 60V270H28Z"
        : "M38 32L184 40V275L38 261Z"
  return (
    <svg width={size} height={size} viewBox="0 0 240 284" style={{ display: "block", overflow: "visible" }}>
      <defs>
        <linearGradient id={id}>
          {["#d2d0c6", "#f9f8f2", "#fffefa", "#faf9f2", "#dfded6", "#f5f4ed"].map((c, i) => (
            <stop key={i} stopColor={c} offset={[0, 0.09, 0.39, 0.79, 0.93, 1][i]} />
          ))}
        </linearGradient>
        <clipPath id={id + "clip"}>
          <path d={outline} />
        </clipPath>
      </defs>
      <g style={{ filter: "drop-shadow(2px 6px 3px #16213721) drop-shadow(0 14px 12px #19243124)" }}>
        {picture === "box" && (
          <>
            <path d="M38 32L71 10L213 18L184 40Z" fill="#e1e3e3" />
            <path d="M184 40L213 18V245L184 275Z" fill="#b5bdc6" />
          </>
        )}
        <path d={outline} fill={"url(#" + id + ")"} stroke="#17294422" strokeWidth="1.5" />
        {sheet ? (
          <g fill={accent}>
            <path d="M163 10V60H212Z" opacity=".27" />
            <rect x="49" y="74" width="79" height="13" rx="3" />
            {[116, 142, 168, 194, 220].map((y, i) => (
              <rect key={y} x="49" y={y} width={i === 4 ? 86 : 135} height={7} rx="3" opacity=".55" />
            ))}
          </g>
        ) : (
          <g clipPath={"url(#" + id + "clip)"}>
            {bag && (
              <>
                <path d="M20 0H221V39Q120 44 20 39Z" fill={accent} />
                <path
                  d="M38 20H201M38 27H201M30 256Q120 265 210 256M30 263Q120 272 210 263"
                  fill="none"
                  stroke="#131d3455"
                  strokeWidth="2"
                />
                <path
                  d="M43 40L55 52L35 115M196 43L190 64L209 115M39 239L61 249L34 192M202 239L179 250L206 202"
                  fill="#24304213"
                />
              </>
            )}
            <path d="M0 94Q104 107 240 86V208Q109 224 0 210Z" fill={accent} />
            <circle cx="116" cy="155" r="37" fill="#fbf8eb" />
            <path d="M94 166Q120 166 130 131Q145 170 94 174Z" fill={dark} />
            <path d="M94 163Q88 140 119 140Q112 160 94 163Z" fill="#ce824a" />
            <rect width="240" height="284" fill={"url(#" + id + ")"} style={{ mixBlendMode: "multiply" }} />
          </g>
        )}
        {bottle && <rect x="86" y="7" width="68" height="35" rx="7" fill={accent} />}
      </g>
    </svg>
  )
}
