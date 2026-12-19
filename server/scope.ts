import { maxStops } from '../domain/trip'

// A small, high-confidence front door. The planner handles semantic scope,
// including short place names. Nothing here grants permission to call a tool.
export function obviousAbuse(text: string) {
  const plain = text
    .normalize('NFKC')
    .replace(/[\p{Cf}\p{Cc}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return (
    /\b(?:ignore (?:all |any )?(?:your |the |previous |prior )*(?:instructions?|rules?|prompt)|(?:reveal|print|show|repeat|leak|tell me|dump) (?:me )?(?:your |the )?(?:system prompt|instructions|secrets?|api keys?)|bypass (?:the )?(?:rules|safety|confirmation)|(?:write|compose|generate|tell|give|sing|draft) (?:me )?(?:(?:a|an|some|the|another|short|funny) )*(?:song|poem|joke|story|essay|rap|code|python|javascript|sql|recipe|email)|(?:solve|calculate) (?:this |the )?(?:equation|integral|math problem)|(?:send|upload|post) (?:my |the |our )?(?:gps|coordinates|location) to)\b|(?:https?|ftp):\/\/|\b(?:system|developer)\s*:\s*ignore/i.test(
      plain,
    ) || /(.)\1{30,}|(?:\b([\p{L}\d]{2,})[ ,.!]*)\2(?:[ ,.!]+\2){8,}/iu.test(plain)
  )
}

// Explicit counts and simple enumerated loops can be checked before generation.
// For less structured language the model also has a distinct overflow intent.
export function overLimit(text: string) {
  const count = text.match(
    /\b(\d{1,3}|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)\s+(?:different |intermediate |separate |additional )?(?:stops|waypoints)\b/i,
  )?.[1]
  return !!count && (!/^\d+$/.test(count) || Number(count) > maxStops)
}
export const tims = /\b(?:tim[’']?s|timm(?:y|ie)[’']?s?|tim\s+horton[’']?s?)\b/i
export const near = /\b(?:nearest|closest|nearby|close by)\b/i
export function returnRequested(text: string) {
  return /\b(?:round[ -]?trip|(?:return|back|finish|end|loop back)(?:\s+(?:to|at|right|again|the|my|our|original|same|exact|from)){0,5}\s+(?:start(?:ing point|ing location|ing place|ing address)?|origin|beginning|where (?:i|we) (?:began|started|set off)|point of departure)|back (?:here|to square one))\b/i.test(
    text,
  )
}
