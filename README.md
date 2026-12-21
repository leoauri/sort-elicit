# Sort & describe

Free sorting of a directory of sounds, followed by pairwise descriptor elicitation.

```sh
npm install
npm run build
node server.js /path/to/audio --out /path/to/results   # add --labels to show file names
# participants open http://localhost:8080/?p=<participant-id>
```

Several experiments from one server, each under its own sub-path:

```sh
node server.js --config experiments.json --port 8080 [--host 127.0.0.1]
# participants open http://localhost:8080/<experiment>/?p=<participant-id>
```

```json
{
  "test":        { "audio": "test/audio",  "out": "test/results" },
  "experiment1": { "audio": "exp1/audio",  "out": "exp1/results", "labels": true }
}
```

Relative paths are resolved against the config file's directory. Names may use letters, digits, `-` and `_`. The file
is re-read when it changes, so experiments can be added or removed without a restart; an experiment whose audio can't
be read is left out (see the log), and a config that doesn't parse leaves the previous one in force. Unknown paths,
including `/`, give 404, so experiment names aren't listed anywhere.

WAVs need no preparing: with `ffmpeg` on the PATH, the server converts integer-PCM WAVs (8, 16 or 24 bit) to FLAC, which
is lossless and about half the size. It does this in the background when an experiment is loaded, and checks again whenever a
participant opens a session, so a replaced WAV is converted before it is asked for. The FLACs
are cached in `.cache/flac`, which can be deleted at any time. Float WAVs, and every WAV when ffmpeg is missing, are sent
as they are.

Development: `npm run dev` starts the backend (audio from `val/audio`, results to `val/results`, restarted when
`server.js` changes) and Vite, which proxies `/api` and `/audio` to it; open http://localhost:5173/?p=test. Ctrl-C stops
both. Override with `npm run dev -- /path/to/audio --out /path/to/results --labels --port 8081`.

Tests: `npm test` runs both layers, `npm run test:logic` (Node only, a second or so) and `npm run test:browser` (real
mouse gestures in Firefox and Chromium; run `npx playwright install firefox chromium` once first). The browser tests
start their own servers on ports 18080 and 18081, with made-up sounds and results in a temporary directory.

## Rules the interface enforces

**Sorting.** Groups are rectangles, drawn by dragging on empty space. A sound belongs to the smallest rectangle around
it. Rectangles may be nested but never partly overlap. Only dragging a sound changes its group: a new rectangle starts
empty and pushes the sounds under it out (into the group they were in), and a dragged rectangle sweeps sounds out of its
way; while it is being drawn or dragged, the sounds it pushed head back to their spots (going round it) once it no
longer covers them. A rectangle that is drawn goes into the group it was started in; a drawn or resized rectangle that
runs into groups beside it (overlapping or covering them) takes them in, sub-groups and all, growing to hold them, so
drawing round groups groups them. A rectangle dragged onto other groups joins the innermost one it lands on (under the
pointer, else the one it covers most); otherwise it joins the smallest group it lies inside. Its parent grows to hold it
(and the groups around that with it), and groups in the way are pushed aside with everything in them. A drop
that can't be done without changing some other sound's or group's membership is undone. To continue, every
sound must have been heard and be in a group, and at least one group must hold two or more sounds but not all of them.
Groups of a single sound are allowed (meaningful inside larger groups), as are outer frames; only an arrangement that
puts nothing together (every sound alone, with or without a frame around everything) is refused. Empty outlines are
ignored.

**Elicitation.** Only sibling groups are compared: the top-level groups with each other, and the sub-groups of each group
with each other. When a group holds sounds next to its sub-groups, those sounds form an implicit group, `<group>/rest`
("the other sounds in this group"), which is compared with the sub-groups as their sibling. Pair order and left/right placement are randomised. Each side gets "this group is more…"; a pair is done
when both sides are filled. Skipped pairs go to the back of the queue.

**Going back.** Groups are identified by their outline. On return, pairs whose groups kept the same sounds stay done;
pairs where either group changed come back first, pre-filled, and need confirming; new pairs join the end of the queue.
Answers for pairs that disappear are kept, and come back into force if the same two sets of sounds are grouped again
(even under redrawn outlines). Earlier versions of each answer are kept in its `history`.

## Output (in `--out`)

- `<id>.json`: full state, autosaved, plus `summary` (groups with parent and members; pairs with descriptors) and a
  `sounds` map from the opaque sound ids to file paths. Reloading the page resumes from here.
- `<id>.log.jsonl`: timestamped events, one per line, described below.

### Event log

Every event has `t` (ms since 1970, participant's clock), `stage`, `type`, `run` (new for each page load) and `n` (counting
up within a run). Before analysis, drop repeats of the same `run` and `n` (a batch is sent again if its reply is lost)
and sort by `t`, then `n`: lines can be out of order.

- **Actions:** `play`, `play-all`, `move-sound`, `create-group`, `move-group`, `resize-group`, `shrink-group`,
  `delete-group`, `stage`, `describe`, `skip`. `refused` is a group drawn, moved or resized in a way that had to be undone
  (`action`, `problem`: the message shown).
- **Layout:** `layout` gives every sound's and group's position at page load; the first one is the random starting layout,
  also kept as `startDots` in the state. `view` is the zoom (`k`) and pan (`x`, `y`) at the start of sorting and wherever
  zooming or panning comes to rest.
- **Setup:** `session` also has the `app` version (git commit), whether file names were shown (`labels`), and the browser
  (`ua`), `window` and `screen` size, `dpr` (pixel density times browser zoom), `coarse` (touch as main input),
  `touchPoints` and `languages`. `resize-window` follows changes of size, `input-type` the kind of pointer in use (mouse,
  touch or pen; a trackpad counts as a mouse), and `audio-output` gives the sample rate and latency after the first sound.
- **Playback:** `sound-start` (with the file's `duration` in ms), `sound-end` (`ms` played; `completed` is false if it was cut
  off) and `sound-failed`. Use these, not `play`, for playback time and number of playbacks.
- **`all-heard`:** every sound has been started at least once (also `allHeardAt` in the state).
- **Attention:** `focus` (`focused`), `visibility` (`visible`), `idle` after 2 s without pointer, touch, wheel or keyboard
  input (`since`: the last input) and `active` at the next input (`ms` since the last one, `by`: the kind of input).
  Listening without moving the mouse is also `idle`; compare with playback.
- **Session:** `session` when the page loads, `page-hide` when it is closed or left (this also ends an open `idle`),
  `page-show` when the browser brings it back, `pause` and `resume` (`ms` paused).

**Pausing.** The experimenter can pause with the pause button (next to "Show all" while sorting, in the top bar while
describing) if the participant steps away. This stops the sound and covers the page until Resume is pressed, and lasts
through a reload. Attention events are still logged during a pause; leave out everything between `pause` and `resume`.
