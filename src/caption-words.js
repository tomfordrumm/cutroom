// The cut stores spoken tokens only. Recover separators from the *same*
// dictionary-corrected transcript, without reapplying rules to placed words.
// Keep one record per token for ducking and hideCaptions boundaries.
export function captionWords(transcript,timeline) {
  const anchors = new Map();
  let ordinal = 0;
  for (const segment of transcript?.segments ?? []) {
    if (typeof segment.text!=="string" || !Array.isArray(segment.words)) continue;
    for (const word of segment.words) {
      ordinal++;
      const {start,startChar,endChar} = word;
      if (!Number.isFinite(start) || !Number.isInteger(startChar) || !Number.isInteger(endChar) ||
          startChar<0 || endChar<=startChar || endChar>segment.text.length) continue;
      const text = segment.text.slice(startChar,endChar).trim();
      const key = Math.round(start*1000)+"|"+text;
      // Duplicate times occur in ASR. Ambiguous source anchors are unusable.
      anchors.set(key,anchors.has(key) ? null : {segment,startChar,endChar,ordinal});
    }
  }
  let previous;
  return timeline.words.map(({start,end,text,source})=>{
    const current = anchors.get(Math.round(source*1000)+"|"+text);
    const word = {start,end,text};
    if (current && previous && current.ordinal===previous.ordinal+1) {
      const same = previous.segment===current.segment;
      const separator = same ? current.segment.text.slice(previous.endChar,current.startChar)
        : previous.segment.text.slice(previous.endChar)+" "+current.segment.text.slice(0,current.startChar);
      if (same && /^[-‐‑]$/u.test(separator)) word.captionJoin = separator;
      else if (/^[^\p{L}\p{N}]*[.!?…]/u.test(separator)) word.captionBreak = true;
      else if (same && !/[\p{L}\p{N}]/u.test(separator)) word.captionBreak = false;
    }
    previous = current;
    return word;
  });
}
