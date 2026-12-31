import React from "react"
import { SendLift } from "./SendLift"
import { ramp, disclosure, type WorkflowAction as Action, type Trail } from "../workflowMotion"
import { blue, center, ice, label, serif, shadow, type Direction } from "./Stage"
import { Highlight, Pointer, ToolSymbol } from "./Objects"

type RecordProps = Direction & { data: Action; context?: Trail }
function Origin({ style, name, source }: { style: Direction["style"]; name?: string; source?: string }) {
  if (!name && !source) return null
  return (
    <div
      style={{
        ...label,
        display: "flex",
        alignItems: "center",
        gap: 14,
        marginBottom: 15,
        color: style === "tech" ? ice : blue,
      }}
    >
      {style === "realistic" && source && <ToolSymbol name={source} size={44} />}
      <span>{[name, source].filter(Boolean).join(" · ")}</span>
    </div>
  )
}

export function RecordList({ style, progress: p, data, retained = false }: RecordProps & { retained?: boolean }) {
  const filter = data.step === "filter",
    real = style === "realistic",
    editorial = style === "editorial"
  const saving = data.step === "save"
  const items = data.items!
  const color = style === "tech" ? ice : blue
  return (
    <div>
      {items.map((item, i) => {
        const reject = filter && !i
        const reveal = filter || (!i && retained) ? 1 : ramp(p * items.length, i * 0.81, i * 0.81 + 0.48)
        const mark = filter ? ramp(p, reject ? 0.31 : 0.58, reject ? 0.56 : 0.78) : reveal
        const selected = filter && i === 1
        const name = data.names?.[i],
          source = data.sources?.[i]
        const metric = selected && !real && item.match(/^(\d[\d ,.]*\d|\d)(?=\s)/)
        return (
          <article
            key={i}
            style={{
              opacity: reveal * (reject ? 1 - 0.44 * mark : 1),
              position: "relative",
              transform: "translateY(" + (1 - reveal) * 65 + "px)",
              display: "flex",
              alignItems: "center",
              gap: 22,
              ...(editorial
                ? { borderTop: "2px solid #293d5340", padding: "34px 0" }
                : real
                  ? { borderBottom: "2px solid #dfe5ec", padding: "33px 6px" }
                  : {
                      borderTop: "2px solid #e3f7ff35",
                      padding: "32px 16px",
                      background: selected ? "linear-gradient(90deg,#174957,#12495800)" : undefined,
                    }),
            }}
          >
            {real && !saving && name && (
              <span
                style={{
                  ...center,
                  width: 82,
                  height: 82,
                  borderRadius: "50%",
                  fontSize: 42,
                  color: "white",
                  flexShrink: 0,
                  background: [
                    "linear-gradient(140deg,#ce9df8,#8650b8)",
                    "linear-gradient(140deg,#ffb961,#af5525)",
                    "linear-gradient(140deg,#4dcabe,#116772)",
                  ][name.charCodeAt(0) % 3],
                }}
              >
                {Array.from(name)[0]}
              </span>
            )}
            <div style={{ flex: 1, minWidth: 0 }}>
              <Origin style={style} name={name} source={source} />
              <div
                style={{
                  fontSize: item.length > 34 ? 40 : 48,
                  fontWeight: 610,
                  ...(editorial ? serif : {}),
                  textDecoration: reject && mark > 0.46 ? "line-through" : "none",
                }}
              >
                {metric ? (
                  <>
                    <strong
                      style={{
                        display: "block",
                        position: "relative",
                        width: "fit-content",
                        fontSize: Math.min(editorial ? 148 : 186, 870 / metric[0].length),
                        lineHeight: 1,
                        letterSpacing: "-.055em",
                        margin: "5px 0 25px",
                      }}
                    >
                      {metric[0]}
                      {editorial && (
                        <svg
                          viewBox="0 0 300 154"
                          preserveAspectRatio="none"
                          style={{
                            position: "absolute",
                            width: "135%",
                            height: "120%",
                            left: "-17%",
                            top: "-10%",
                            transform: "rotate(-9deg)",
                          }}
                        >
                          <path
                            d="M253 24C124 -20 -6 33 12 96C33 178 290 142 288 74Q287 16 168 17"
                            stroke={blue}
                            strokeWidth={5}
                            strokeLinecap="round"
                            fill="none"
                            pathLength={1}
                            strokeDasharray={1}
                            strokeDashoffset={1 - mark}
                          />
                        </svg>
                      )}
                    </strong>
                    {item.slice(metric[0].length).trim()}
                  </>
                ) : saving ? (
                  "«" + item + "»"
                ) : (
                  item
                )}
              </div>
            </div>
            <span style={{ color: reject ? "#e76564" : color, fontSize: 51, opacity: mark }}>
              {reject ? "×" : filter || saving ? "✓" : real ? "›" : "↗"}
            </span>
          </article>
        )
      })}
    </div>
  )
}

export function Conversation({ style, data, progress: p, context }: RecordProps) {
  const { step, body, highlights, items } = data
  const answer = step === "open" ? context?.reply : data
  const { text, button } = answer ?? {}
  const open = step === "open",
    send = step === "send",
    dark = style === "tech",
    real = style === "realistic",
    print = style === "editorial"
  const { rows, body: reveal } = disclosure(p)
  const name = open ? data.names?.[0] : context?.name
  const source = open ? data.sources?.[0] : context?.source
  const response = open ? 0 : send ? 1 : ramp(p, 0.04, 0.22)
  const sent = send ? ramp(p, 0.64, 0.76) : 0
  const press = send ? Math.sin(ramp(p, 0.55, 0.72) * Math.PI) : 0
  const color = dark ? ice : blue
  const file = context?.file
  return (
    <div
      style={
        dark
          ? {
              position: "relative",
              background: "linear-gradient(140deg,#d4e5ff16,#8ed5ff04)",
              borderRadius: 42,
              border: "2px solid #d5faff38",
              padding: "39px 38px",
              boxShadow: "0 48px 80px #01061366,inset 0 1px 5px #f4ffff28",
            }
          : {}
      }
    >
      {print && open && rows > 0 && data.names && (
        <div style={{ display: "flex", gap: 10, opacity: rows, marginBottom: 20 }}>
          {data.names.map((n, i) => (
            <div
              key={i}
              style={{
                ...label,
                background: i ? "#ece2c9" : "#f1cb85",
                padding: "16px 25px",
                borderRadius: "16px 16px 0 0",
                flex: 1,
                textAlign: "center",
              }}
            >
              {n}
            </div>
          ))}
        </div>
      )}
      {file && file !== data.title && (
        <div
          style={{
            ...label,
            marginBottom: 30,
            padding: real ? 20 : 0,
            borderRadius: 24,
            textAlign: real ? "center" : "left",
            background: real ? "#e8ecf1" : undefined,
            color: dark ? "#c5deee" : "#425571",
          }}
        >
          {dark && (
            <span style={{ float: "left", display: "flex", gap: 10, margin: "6px 26px 0 0" }}>
              {["#fa8d88", "#f1d78d", ice].map((c) => (
                <i key={c} style={{ width: 15, height: 15, borderRadius: 12, background: c }} />
              ))}
            </span>
          )}
          {file}
        </div>
      )}
      {open && rows > 0 ? (
        <div style={{ position: "relative", opacity: rows }}>
          <RecordList style={style} progress={1} data={data} />
          <div style={{ position: "absolute", top: 0, right: 0, width: "36%", height: 156 }}>
            <Pointer p={ramp(p, 0.07, 0.24)} press={Math.sin(Math.PI * ramp(p, 0.2, 0.3))} />
          </div>
        </div>
      ) : (
        <div style={{ opacity: open ? reveal : 1 }}>
          <article
            style={{
              padding: real ? 30 : 0,
              borderRadius: real ? 29 : 0,
              background: real ? "#f0f3f6" : undefined,
            }}
          >
            {print && name ? (
              <div
                style={{
                  ...serif,
                  fontSize: 77,
                  fontWeight: 700,
                  borderBottom: "2px solid #23436648",
                  paddingBottom: 15,
                  marginBottom: 26,
                }}
              >
                {name}
                {source && <span style={{ ...label, color: blue, marginLeft: 22 }}> / {source}</span>}
              </div>
            ) : (
              <Origin style={style} name={name} source={source} />
            )}
            {open && !body!.startsWith(items![0]) && (
              <strong style={{ display: "block", marginBottom: 18, fontSize: 40 }}>{items![0]}</strong>
            )}
            <div
              style={{
                fontSize: body!.length > 65 ? 41 : 46,
                lineHeight: 1.21,
                ...(print ? { ...serif, fontStyle: "italic" } : {}),
              }}
            >
              <Highlight
                value={body!}
                phrase={highlights?.[0]}
                progress={open ? ramp(p, 0.52, 0.76) : 1}
                dark={dark}
              />
            </div>
          </article>
          {send && data.lift ? (
            <SendLift data={data} progress={p} typed={context?.previous?.step !== "reply"} />
          ) : answer && (
            <div
              style={{ opacity: response, transform: "translateY(" + ((1 - response) * 46 - 10 * sent) + "px)" }}
            >
              <article
                data-cutroom-inset="18"
                style={{
                  padding: 34,
                  margin: "30px 0 25px 24px",
                  fontSize: text!.length > 72 ? 39 : 44,
                  lineHeight: 1.18,
                  borderRadius: print ? 2 : 34,
                  position: "relative",
                  boxShadow: print ? shadow : undefined,
                  transform: print ? "rotate(1.7deg)" : undefined,
                  background: dark ? "#144658" : sent > 0.55 ? "#d8fac8" : "#deedff",
                  color: dark ? "white" : "#13365a",
                }}
              >
                {print && (
                  <span
                    style={{
                      position: "absolute",
                      top: -16,
                      right: 38,
                      width: 165,
                      height: 41,
                      background: "#ede5beab",
                      transform: "rotate(-6deg)",
                    }}
                  />
                )}
                <Highlight
                  value={text!}
                  phrase={highlights?.[1]}
                  dark={dark}
                  progress={send ? 1 : ramp(p, 0.24, 0.52)}
                />
                <b style={{ color: dark ? ice : "#16836b", opacity: sent, marginLeft: 12 }}>✓</b>
              </article>
              <div style={{ display: "flex", justifyContent: "flex-end", paddingRight: 28 }}>
                <div
                  style={{
                    position: "relative",
                    padding: "22px 50px",
                    borderRadius: 52,
                    fontSize: 40,
                    fontWeight: 650,
                    background: dark ? ice : blue,
                    color: dark ? "#102235" : "white",
                    transform: "scale(" + (1 - 0.08 * press) + ")",
                    opacity: send ? 1 - sent : ramp(p, 0.38, 0.58),
                  }}
                >
                  {button} ↑{send && <Pointer p={ramp(p, 0.1, 0.59)} press={press} />}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
