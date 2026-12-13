# Puppet protocol (version 1)

What the language model sends to make Cornelius speak and move. The single
source of truth is `core/puppet-spec.js` (joints, limits, targets) and
`core/protocol.js` (validation); the tool definition and the system-prompt
cheat-sheet are generated from them (`npm run protocol:print`).

## 1. Beats

A reply is a sequence of **beats**. A beat is one spoken sentence plus the
movements that go with it.

```json
{
  "say": "I don't know, man.",
  "face": "skeptical",
  "motions": [
    {"part": "shoulders", "raise": 25, "on": "know"},
    {"part": "elbows", "bend": 70, "on": "know"},
    {"part": "wrists", "twist": 70, "on": "know"},
    {"part": "head", "tilt": 12, "on": "know"}
  ]
}
```

| key | type | meaning |
| --- | --- | --- |
| `say` | string | spoken through Kokoro. Optional: a beat without `say` is a silent move. |
| `face` | string | expression for the beat: `neutral`, `curious`, `surprised`, `skeptical`, `focused`, `happy`, `angry`. Without it the expression is guessed from the text. |
| `motions` | array | joint moves and hand reaches, see below. |
| `wait` | number | extra pause in seconds after the sentence (or the length of a silent beat). |
| `reset` | boolean | relax everything before this beat starts. |
| `act` | object | something to do on the desktop (walk, push a window, climb it, sit on it …), see section 5. Only while he roams the desktop. |

Put `say` first. The app starts synthesising a sentence the moment its `say`
string is complete, while the model is still writing the motions.

The protocol is the same for every character of the cast (`core/characters.js`).
On a character whose face is part of its texture (the two zombies) `face`,
`eyes` and blinks are accepted and do nothing, and there is no lip-sync; on
the hoodie zombie, which has no finger bones, `curl` does nothing either. What
each body can reach differs: see the end of section 2.2.

A motion-only beat directly followed by a spoken beat is merged into that
beat, so "move, then speak" written as two beats still starts together.

## 2. Motions

### 2.1 Joint moves

```json
{"part": "arm_r", "forward": 90, "out": 10, "at": 0.4, "dur": 0.5, "hold": 1.0}
```

`part` plus one or more DOFs in **degrees** (a few channels are unitless, see
the table). The joint travels to the value, holds, and returns to the relaxed
pose by itself.

* Sides are the puppet's own: `arm_l` is *his* left arm. `left_arm`, `armL`,
  `l_arm`, `"left arm"` are accepted.
* Plural parts move both sides: `shoulders`, `arms`, `elbows`, `wrists`,
  `hands`, `legs`, `knees`, `feet`.
* Values outside the range are clamped (and reported as a warning).
* Signs are anatomical and **mirrored**: `"out": 40` lifts either arm away
  from the body, `"twist"` > 0 is always an inward rotation. For centre-line
  parts (`head`, `neck`, `torso`, `hips`, `body`, `eyes`) positive
  `turn` / `tilt` / `lean` / `x` is toward **his own left**.
* Zero is the neutral pose (arms hanging straight down, elbows straight,
  palms facing back), not the relaxed pose. The relaxed pose the joints return
  to is measured from the idle mocap clip (arms about 15° out, elbows about
  29°).

| part | DOF | range | meaning |
| --- | --- | --- | --- |
| `body` | `turn` | −180..180 | whole body about the vertical axis (feet turn with it) |
| `hips` | `turn` | −35..35 | pelvis twist, feet stay planted |
| | `bend` | −20..30 | pelvis tips forward |
| | `lean` | −20..20 | pelvis tips sideways |
| | `x` `z` | −0.08..0.08 | hips shift toward his left / forward, in body heights |
| | `y` | −0.16..0.03 | hips height in body heights; negative crouches, the knees bend by themselves |
| `torso` | `turn` | −40..40 | spine twist |
| | `bend` | −25..50 | bow forward (+), arch back (−) |
| | `lean` | −30..30 | bend sideways |
| `neck` | `turn` `nod` `tilt` | ±30, ±25, ±20 | extra neck-only rotation (normally just use `head`) |
| `head` | `turn` | −80..80 | look left (+) / right (−) |
| | `nod` | −45..50 | look down (+) / up (−) |
| | `tilt` | −40..40 | ear toward the left shoulder (+) |
| `shoulder_l/r` | `raise` | −12..30 | shrug |
| | `forward` | −20..25 | shoulder rolls forward |
| `arm_l/r` | `forward` | −60..180 | upper arm swings forward/up: 0 hanging, 90 pointing ahead, 180 straight up |
| | `out` | −40..175 | upper arm lifts sideways: 90 is the T-pose, negative crosses the body |
| | `twist` | −100..90 | upper arm rolls inward (+) / outward (−). Arm out to the side with the elbow bent: −80 points the forearm up |
| `elbow_l/r` | `bend` | 0..145 | elbow flexion |
| `wrist_l/r` | `bend` | −70..75 | toward the palm (+) |
| | `side` | −40..40 | toward the thumb (+) |
| | `twist` | −100..100 | forearm roll: palm up (+), palm down (−) |
| `hand_l/r` | `curl` | −0.1..1 | 0 open hand, 1 fist (`"open": 1` is accepted for `curl: 0`) |
| `leg_l/r` | `forward` | −35..110 | thigh swings forward |
| | `out` | −20..70 | thigh lifts sideways |
| | `twist` | −45..45 | thigh rolls inward (+) |
| `knee_l/r` | `bend` | 0..135 | knee flexion |
| `foot_l/r` | `bend` | −40..30 | toes up (+) / down (−) |
| | `turn` | −35..35 | toes outward (+) |
| `eyes` | `x` `y` | −1..1 | gaze toward his left (+) / up (+) |
| | `closed` | 0..1 | eyelids |

Head and torso rotations are spread over the neck and the three spine bones
in the proportions measured in the mocap clips. The feet stay planted by leg
IK whenever the hips, torso or body move; driving `leg_*`, `knee_*` or
`foot_*` takes that leg off the ground and gives you direct control of it.

Words instead of numbers, on the DOF they belong to:
`{"part":"head","turn":"left"}`, `{"part":"head","nod":"down"}`,
`{"part":"torso","bend":"forward"}`, `{"part":"body","turn":"around"}`.
Eyes: `{"part":"eyes","look":"up-left"}` (`left`, `right`, `up`, `down`,
`center` and the four diagonals) and `{"part":"eyes","blink":true}`.

### 2.2 Hand reaches (inverse kinematics)

```json
{"part": "hand_r", "reach": "nose", "on": "nose", "dur": 0.8, "hold": 1.2}
```

The hand travels along a path that clears the body, touches the target with a
fingertip or the palm, holds, and returns. While it holds, the hand follows
the target (the nose stays touched if the head turns). The other joints of
that arm are overridden for the duration.

| key | meaning |
| --- | --- |
| `reach` | a target name, or a point `{"x":…, "y":…, "z":…}` / `[x, y, z]` in body heights: `x` toward his left, `y` above the floor (0..1), `z` forward |
| `contact` | `"tip"` or `"palm"`; default depends on the target (fingertip for the face, palm elsewhere) |
| `gap` | stay this far off the surface (body heights, 0..0.2), e.g. `0.03` to hover |
| `at` / `on` / `dur` / `hold` / `back` | timing as below; `dur` defaults to 0.7 s, `hold` to 1.0 s |

Targets. Sided targets take `_l` / `_r`; without a side, `ear`, `cheek`,
`hip`, `thigh` mean the hand's own side and everything else the opposite side
(`{"part":"hand_r","reach":"shoulder"}` is the left shoulder).

`nose` `mouth` `chin` `forehead` `cheek_l/r` `ear_l/r` `head_top`
`back_of_head` `chest` `heart` `belly` `ribs_l/r` `shoulder_l/r` `hip_l/r`
`thigh_l/r` `upperarm_l/r` `elbow_l/r` `forearm_l/r` `wrist_l/r` `hand_l/r`

Two-handed gestures are recognised and solved as one pose:

* **Arm fold** — both hands sent across the chest:
  `{"part":"hands","reach":"ribs"}` (also `upperarm`, `elbow`, `forearm`).
* **Palms together** (clap, clasp, rub hands) — both hands sent to each other:
  `{"part":"hands","reach":"hand"}` (also `wrist`).

What each hand can actually touch on this character (arms are short, the head
is large). Distances are what is left between contact point and target, in
percent of body height; from `npm run inspect:rig`:

| target | left hand | right hand |
| --- | --- | --- |
| `nose`, `mouth`, `forehead`, `cheek_l`, `cheek_r`, `back_of_head`, `belly` | touches | touches |
| `chin` | 1.2 % | 1.0 % |
| `chest` | 0.9 % | 1.1 % |
| `ear_l` / `ear_r` | own ear touches; other ear out of reach (16 %) | own ear touches; other ear out of reach (17 %) |
| `heart` (on his left) | 7.2 % short | touches |
| `shoulder_l` / `shoulder_r` | opposite shoulder touches | opposite shoulder touches |
| `hip_l` / `hip_r` | own hip touches; other hip out of reach | own hip 2.9 % short (tool pouch); other hip out of reach |
| `ribs_l` / `ribs_r` | opposite ribs 2.8 % short | opposite ribs 2.5 % short |
| `head_top` | 7.5 % short | 7.4 % short |
| `thigh_l` / `thigh_r` | own thigh 6.4 % short | own thigh 7.1 % short |
| the other arm at rest (`upperarm`, `elbow`, `forearm`, `wrist`) | 7–10 % short | 7–10 % short |
| the other hand at rest (`hand`) | 15 % short | 14 % short |
| `hands` → `hand` (palms together) | 1.0 % | 1.2 % |

An out-of-reach target is not an error: the hand goes as far as it can in
that direction, which usually still reads as the gesture. Two targets are
adapted to this character: `head_top` sends the hand to the crown on its own
side (the very top is out of reach, and a hand stretching for it would end up
hidden behind the head), and the neck is buried between head and shoulders,
so `neck` / `nape` are taken as `back_of_head` and `throat` as `chin`.

A held pose stands still: once the hand has arrived, arm and hand do not move
until the target does (the head turns, the torso bends) or the hold ends.

**The other characters.** Same targets, other proportions; from
`npm run inspect:rig -- --character <id>` (percent of body height left
between contact point and target; "–" = touches):

| target | Hoodie Zombie, left hand | right hand | Office Zombie, left hand | right hand |
| --- | --- | --- | --- | --- |
| `nose` | – | – | 0.7 % | – |
| `mouth` | 0.7 % | 0.7 % | 4.6 % | – |
| `chin` | 1.5 % | 1.8 % | 5.2 % | 4.3 % |
| `forehead` | – | – | – | – |
| `cheek` (own side / other side) | – / 1.3 % | – / 1.3 % | – / 0.6 % | – / 2.8 % |
| `ear` (own / other) | – / out of reach (13 %) | – / out of reach (14 %) | – / out of reach (15 %) | – / out of reach (12 %) |
| `head_top` | – | 0.7 % | 1.6 % | 1.1 % |
| `back_of_head` | 0.6 % | 0.7 % | 1.8 % | – |
| `chest` | – | – | 0.6 % | 0.9 % |
| `heart` (on its left) | – | – | 0.6 % | 1.3 % |
| `belly` | – | – | 3.1 % short | 4.2 % short |
| `ribs` (own / opposite) | – / – | – / – | – / 11.7 % short | – / 12.0 % short |
| `shoulder` (own / opposite) | – / 12.3 % short | – / 10.8 % short | 8.6 % / 16.1 % short | 8.6 % / 19.3 % short |
| `hip` (own / other) | 1.8 % / out of reach | 1.4 % / out of reach | 3.5 % / out of reach | 3.3 % / out of reach |
| `thigh` (own) | 6.6 % short | 6.2 % short | 9.8 % short | 10.1 % short |
| the other arm at rest (`upperarm`, `elbow`) | 1.9 % | 5.8 % short | 14 % short | 15 % short |
| the other arm at rest (`forearm`, `wrist`, `hand`) | 11–14 % short | 10–13 % short | 15–17 % short | 16–18 % short |

Read against Cornelius' table above: the hoodie zombie touches its face and
the whole front of its trunk with either hand but not the opposite shoulder;
the office zombie's upper arms are short for its shoulder width, so it does
not reach across its own body — folded arms (`{"part":"hands","reach":"ribs"}`)
stay about 10 % of body height away from the far ribs and read as loosely
crossed arms, and with the head turned away from the hand the nose can be up
to 3.7 % out of reach. On a face that is part of the texture the facial
targets are where the head's skin is at the usual proportions of a face
(`DEFAULT_FACE_PROPORTIONS` in `core/characters.js`), the tip of the nose
being the point furthest forward on the centre line.

### 2.3 Timing

| key | meaning | default |
| --- | --- | --- |
| `at` | start this many seconds after the beat's speech starts | 0 |
| `on` | a word (or phrase) of `say`; the stroke is timed to **arrive** as that word is spoken. `{"word":"no","n":2,"offset":-0.1}` picks the 2nd occurrence and shifts by seconds | — |
| `dur` | travel time in seconds | from the joint's natural pace (larger moves take longer) |
| `hold` | seconds to stay; `"beat"` = until the sentence ends; `"keep"` = until something else moves or releases that part, or the next reply starts | 0.6 s (reach: 1.0 s) |
| `back` | return time in seconds | automatic (natural pace) |
| `repeat` | number of strokes (1..12) | 1 |
| `alt` | with `repeat`: swing to the mirrored value on every other stroke (head shake) | false |
| `ease` | `smooth` (minimum jerk), `linear`, `snap` (fast attack), `bounce` (small overshoot) | `smooth` |

* `on` wins over `at` if both are given. A word that is not in `say` produces
  a warning and the motion starts with the sentence.
* A **timed sequence** is several motions on the same part with different
  `at` values; each takes over smoothly from wherever the joint is:

  ```json
  {"say": "Hello! I am Cornelius.", "motions": [
    {"part": "arm_r", "out": 80, "forward": 10, "twist": -80, "at": 0, "dur": 0.45, "hold": "beat"},
    {"part": "elbow_r", "bend": 95, "at": 0, "dur": 0.45, "hold": "beat"},
    {"part": "arm_r", "twist": -100, "at": 0.5, "dur": 0.2, "hold": "beat"},
    {"part": "arm_r", "twist": -60, "at": 0.72, "dur": 0.2, "hold": "beat"},
    {"part": "arm_r", "twist": -100, "at": 0.94, "dur": 0.2, "hold": "beat"}]}
  ```

  Keyframe shorthand for the same idea: `{"at": 0.5, "arm_r": {"twist": -100}, "head": {"tilt": -8}}`.
* Moves are speed-limited. A `dur` that would need more than twice the
  joint's natural peak speed is stretched; the natural pace per joint group
  comes from the fastest strokes in the mocap clips.
* Letting go: `{"part":"arm_r","release":true}` relaxes one part,
  `{"part":"all"}` everything (optionally with `at` / `back`). Every new
  reply, and the Stop button, start from the relaxed pose: `"keep"` poses
  last for the rest of the reply they were made in.
* Expression changes inside a beat: `{"part":"face","expression":"surprised","on":"what"}`.

Limits: 64 beats per reply, 64 motions per beat, `at` ≤ 120 s, `dur` and
`back` 0.05..10 s, `hold` ≤ 120 s.

## 3. Wire formats

All of these produce the same beats; pick whatever your server and
fine-tune produce most reliably. Arguments may arrive split at any byte.

1. **Native tool calls** (`delta.tool_calls`, OpenAI streaming format). Tool
   name `perform`; arguments are one beat, or `{"beats":[…]}`. One call per
   sentence gives the earliest audio. The request carries
   `tools: [perform]` when `llm.toolMode` is `auto` or `native`.
2. **LFM-style inline call** in the content stream:
   `<|tool_call_start|>[perform(say="I don't know, man.", motions=[{"part": "shoulders", "raise": 25, "on": "know"}])]<|tool_call_end|>`
   — Python literals (`True`, `None`, single-quoted strings) and several
   calls in one list are accepted.
3. **Hermes-style**: `<tool_call>{"name": "perform", "arguments": {…}}</tool_call>`.
4. `<puppet>{…}</puppet>`, or bare JSON: one beat object per line, a JSON
   array of beats, or `{"beats":[…]}`; a ```` ```json ```` fence is fine.
5. **Plain prose**: spoken sentence by sentence with an automatic expression
   and no directed motion. Prose and payloads may be mixed; text outside a
   payload is spoken.

Reasoning is never spoken: `delta.reasoning_content`, `delta.reasoning`,
Ollama `message.thinking`, and `<think>…</think>` / `<thinking>` /
`<reasoning>` blocks in the content. If the server strips the opening tag,
set `llm.startsInThink: true` (otherwise the first reply's opening words may
be heard before the closing tag reveals them as reasoning; from then on it is
handled automatically).

The parser is forgiving about what small models get wrong — trailing commas,
single quotes, unquoted keys, numbers as strings (`"30deg"`), a missing
closing bracket at the end of the stream, aliases such as `text`/`speech`
for `say`, `expression`/`emotion` for `face`, `yaw`/`pitch`/`roll`,
`left_arm`, `spine` for `torso` — but it never guesses silently: everything
dropped or clamped is logged as a `[puppet]` warning in the console and
returned by `cornelius.perform()`.

## 4. Notes for fine-tuning

* One beat per sentence, `say` first, 0–4 motions. Every motion is more
  JSON to decode before the sentence can start (a typical motion object is
  40–60 characters).
* Prefer `on` for gestures that belong to a word and `"hold":"beat"` for
  poses that last the sentence; use `at` for choreography.
* Prefer a reach over hand-computed arm angles whenever a hand has to end up
  somewhere on the body; collision avoidance applies to both, but only a
  reach guarantees the contact.
* With `llm.promptProtocol: false` the request contains only your system
  prompt (and the tool definition in native mode). Print the exact text the
  app would otherwise send with `npm run protocol:print -- --prompt` (or
  `-- --inline`), and example beats with `-- --examples`.
* The desktop context arrives as the first line of the user message:
  `[desktop] app="…"; window="…"; idle=12s; time=Tue 14:02; cpu=41%`.
  Unprompted turns look like
  `[event] The user switched from "Code" to "firefox" (window "…"). React out loud in ONE short sentence, …`.
* In the chat history the app replays a native tool-call turn as the
  assistant's `tool_calls` followed by `tool` messages with content `ok`;
  inline replies are replayed verbatim (without reasoning).
* While he roams the desktop the request also carries the `act` parameter and
  a second context line, `[stage] …` (section 5). Print what the model is
  told then with `npm run protocol:print -- --desktop` (tool definition),
  `-- --prompt --desktop`, `-- --examples --desktop`; `-- --acts` lists the
  verbs.

## 5. Acting on the desktop: `act`

When Cornelius is out on the desktop (*Roam the desktop*, or the desktop
demo), a beat may also say what he does there. The single source of truth is
`core/desktop-spec.js` (verbs, limits) and `core/desktop-protocol.js`
(validation).

```json
{"say": "Out of my way.", "act": {"do": "push", "window": "Notes", "by": 300}}
{"say": "Up we go.", "act": {"do": "climb", "window": 1}}
{"say": "Nice view from up here.", "face": "happy", "act": {"do": "sit", "at": "center"}}
```

A beat is over when its sentence has been spoken **and** its act is done; the
next beat starts then. Motions of the same beat play on top of the act (a
wave while he sits, a shrug while he walks), except on an arm that is busy
holding a window.

| `do` | parameters | what happens |
| --- | --- | --- |
| `walk` | `to`: `"left"` / `"center"` / `"right"`, a pixel x, a fraction of the width (0..1) or a window; or `by`: pixels (+ is right); `side`: which side of the window; `speed` | walks along the floor (he gets down first if he is up on a window). |
| `push` | `window`, `by`: pixels (+ moves the window right, − left) or `to`: `"left"` / `"right"` / pixel x of its middle; `speed` | walks to the far side of the window, puts both hands on its edge and pushes it. Without `by`/`to`: away from him, by his own height. |
| `pull` | as `push` | takes hold of the near edge and walks backwards with it. Without `by`/`to`: toward him. |
| `climb` | `window`, `side`: `"left"` / `"right"` | up its side hand over hand, over the top, standing on it. |
| `jump` | `window`, `at`: `"left"` / `"center"` / `"right"` | jumps onto it (if it is low enough); without a window, on the spot. |
| `sit` | `window`, `at` | sits on its title bar, feet swinging (gets up there first: a jump if it is low, else a climb). Without a window: on the one he stands on. |
| `stand` | – | stands up again. |
| `down` | – | back down to the floor. |
| `behind` | `window`, `to` | walks round the window and behind it; where it (or a window in front of it) covers him he is not drawn. |
| `front` | – | comes back out where nothing covers him. |
| `home` | – | back to where he stepped out of his window. |
| `stop` | – | stops what he is doing (he lets go, lands, stands still). |

`window` is the number from the `[stage]` line, part of the title or
application name, `"active"`, `"nearest"`, or `"demo"` (the demo's own
window). Without it the act applies to the focused window, else the nearest.
`speed` is a pace multiplier (0.4..1.8; `"slow"`, `"fast"`).

Before every request the app adds one line about the stage to the user
message, after the `[desktop]` line:

```
[stage] 1920x1040; you: on the floor at x=1332; windows: 1 "main.js — cornelius - Visual" 1920x1040 at 0,0 (maximized, focused); 2 "Notes" 440x250 at 709,753
[stage] 1920x1040; you: sitting on window 2; windows: …; last act: could not push: that window is maximized
```

Pixels of the overlay (the work area of the display the app is on), x to the
right, y down; the floor is the bottom edge. Windows are listed front to
back, at most `desktop.maxListed`, titles cut at 28 characters; `(maximized)`, `(fullscreen)` and `(fixed)`
windows cannot be moved, and nothing can be climbed that leaves no room above
it. `last act: …` appears when what the model asked for last could not be
done, with the reason. The title privacy setting (`telemetry.titles`) applies
to this line too; windows matching `desktop.exclude` are never listed.

What the reader accepts besides the canonical form (and reports as a warning
when it has to guess or drop something): a bare verb (`"act": "sit"`), a verb
with a window (`"climb demo"`), `{"push": {"window": "Notes", "by": 300}}`,
`{"walk": "left"}`, aliases (`go`, `shove`, `drag`, `hop`, `perch`, `hide`,
`get_down`, … — `npm run protocol:print -- --acts`), `action`/`verb` for
`do`, `target`/`on`/`title` for `window`, `distance`/`px` for `by` with
`direction`, numbers as strings (`"250px"`). Up to 4 acts per beat
(`"act": [{…}, {…}]`), run one after the other; at most 12 waiting; an act
that has not finished after 40 s is abandoned.

What he will not do, and says so (in the status line and the Desktop section
of the panel, in `cornelius.events`, and as `last act:` in the next request): move a maximised, full-screen, excluded or
unresponsive window; reach a window that is too high above or too low on the
floor; climb or jump where there is no head room; act on a window that is
not on the stage. In his window (not roaming) `act` is ignored with a
warning.

