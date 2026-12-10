# Sort & describe

Free sorting of a directory of sounds, followed by pairwise descriptor elicitation.

```sh
npm install
npm run build
node server.js /path/to/audio --out /path/to/results   # add --labels to show file names
# participants open http://localhost:8080/?p=<participant-id>
```

Development: `npm run dev` starts the backend (audio from `val/audio`, results to `val/results`, restarted when
`server.js` changes) and Vite, which proxies `/api` and `/audio` to it; open http://localhost:5173/?p=test. Ctrl-C stops
both. Override with `npm run dev -- /path/to/audio --out /path/to/results --labels --port 8081`.

## Rules the interface enforces

**Sorting.** A sound belongs to the smallest outline around it. Outlines may be nested but must not partly overlap
(drawing or dropping one that would is refused). A group may hold sounds, sub-groups, or both. To continue, every
sound must have been heard and be in a group, and at least one group must hold two or more sounds but not all of them.
Groups of a single sound are allowed (meaningful inside larger groups), as are outer frames; only an arrangement that
puts nothing together (every sound alone, with or without a frame around everything) is refused. Empty outlines are
ignored.

**Elicitation.** Only sibling groups are compared: the top-level groups with each other, and the sub-groups of each group
with each other. When a group holds sounds next to its sub-groups, those sounds form an implicit group, `<group>/rest`
("the other sounds in this group"), which is compared with the sub-groups as their sibling. Pair order and left/right placement are randomised. Each side gets "this group is more…"; a pair is done
when both sides are filled, or when the participant ticks "can't put the difference into words". Skipped pairs go to the
back of the queue.

**Going back.** Groups are identified by their outline. On return, pairs whose groups kept the same sounds stay done;
pairs where either group changed come back first, pre-filled, and need confirming; new pairs join the end of the queue.
Answers for pairs that disappear are kept, and come back into force if the same two sets of sounds are grouped again
(even under redrawn outlines). Earlier versions of each answer are kept in its `history`.

## Output (in `--out`)

- `<id>.json`: full state, autosaved, plus `summary` (groups with parent and members; pairs with descriptors) and a
  `sounds` map from the opaque sound ids to file paths. Reloading the page resumes from here.
- `<id>.log.jsonl`: timestamped events (plays, moves, group creation/deletion, stage changes, answers, skips).
