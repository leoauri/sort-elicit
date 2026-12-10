// Grouping model. Membership is spatial: a sound belongs to the smallest pen
// whose outline contains it, and a pen's parent is the smallest pen containing
// it. Partial overlaps are refused at edit time, so this always forms a tree.
//
// Elicitation compares sibling groups only: the top-level groups with each
// other, and the sub-groups of each group with each other. Sounds that sit in
// a group next to sub-groups form an implicit group, "the rest of" it, which
// is a sibling of those sub-groups.
//
// Groups compared in elicitation are keyed by id: a pen id, or `<pen>/rest`.

import { pointInPoly, polyArea, relation } from './geometry.js'

export function computeTree(dots, pens) {
  const ids = Object.keys(pens)
  const area = Object.fromEntries(ids.map((id) => [id, polyArea(pens[id].points)]))
  const bySize = [...ids].sort((a, b) => area[a] - area[b])

  const parent = {}
  for (const id of ids) {
    parent[id] = null
    for (const q of bySize) {
      if (q === id || area[q] <= area[id]) continue
      if (relation(pens[id].points, pens[q].points) === 'inside') { parent[id] = q; break }
    }
  }

  const dotPen = {}
  for (const [d, { x, y }] of Object.entries(dots)) {
    dotPen[d] = bySize.find((p) => pointInPoly(x, y, pens[p].points)) ?? null
  }

  const children = Object.fromEntries(ids.map((id) => [id, []]))
  const direct = Object.fromEntries(ids.map((id) => [id, []]))
  for (const id of ids) if (parent[id]) children[parent[id]].push(id)
  for (const [d, p] of Object.entries(dotPen)) if (p) direct[p].push(d)

  const members = {}
  const collect = (id) => {
    if (members[id]) return members[id]
    members[id] = [...direct[id], ...children[id].flatMap(collect)].sort()
    return members[id]
  }
  ids.forEach(collect)

  // Empty pens are ignored for grouping purposes.
  const live = (id) => members[id].length > 0
  const liveChildren = Object.fromEntries(ids.map((id) => [id, children[id].filter(live)]))
  const top = ids.filter((id) => !parent[id] && live(id))

  // Comparable groups: every live pen (all sounds inside it), plus the rest of
  // each pen that holds both sounds and sub-groups.
  const groups = {}
  for (const id of ids.filter(live)) {
    groups[id] = { pen: id, rest: false, parent: parent[id], members: members[id] }
    if (direct[id].length && liveChildren[id].length)
      groups[`${id}/rest`] = { pen: id, rest: true, parent: id, members: [...direct[id]].sort() }
  }

  return { parent, dotPen, children: liveChildren, direct, members, top, live, groups }
}

export function siblingSets(tree) {
  const sets = [tree.top]
  for (const [p, kids] of Object.entries(tree.children))
    if (kids.length) sets.push(tree.groups[`${p}/rest`] ? [...kids, `${p}/rest`] : kids)
  return sets.filter((set) => set.length >= 2)
}

export const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`)

export function pairsOf(tree) {
  const keys = []
  for (const set of siblingSets(tree))
    for (let i = 0; i < set.length; i++) for (let j = i + 1; j < set.length; j++) keys.push(pairKey(set[i], set[j]))
  return keys
}

// Conditions for leaving the sorting stage. Each issue lists sounds or pens to
// highlight.
export function sortIssues(tree, soundIds, played) {
  const issues = []
  const unheard = soundIds.filter((id) => !played.includes(id))
  if (unheard.length) issues.push({ text: `Listen to every sound (${unheard.length} not yet heard)`, dots: unheard })

  const loose = soundIds.filter((id) => !tree.dotPen[id])
  if (loose.length) issues.push({ text: `Put every sound in a group (${loose.length} outside)`, dots: loose })

  // The grouping must put some sounds together: a group of at least two
  // sounds that leaves some out. This also guarantees a pair to describe (a
  // sound outside that group sits directly in another group). Singleton
  // groups are fine, e.g. nested inside larger groups.
  const n = soundIds.length
  if (!Object.values(tree.members).some((m) => m.length >= 2 && m.length < n))
    issues.push({ text: 'Put some sounds together: at least one group must hold two or more sounds, but not all of them' })

  return issues
}

const sameMembers = (a, b) => a.length === b.length && a.every((x, i) => x === b[i])

const answerMatches = (ans, tree) => ans.sides.every((s) => tree.groups[s.pen] && sameMembers(s.members, tree.groups[s.pen].members))

function shuffle(xs) {
  const a = [...xs]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

// Reconcile elicitation progress with the current grouping. Pairs whose groups
// kept their members stay done; pairs whose groups changed come back for
// review (pre-filled); new pairs join the end of the queue. Answers for pairs
// that no longer exist are kept, in case the grouping comes back.
export function syncElicitation(state, tree) {
  const keys = pairsOf(tree)
  const answers = { ...state.answers }
  const pairMeta = { ...state.pairMeta }
  const review = []
  const pending = []

  const m = (g) => tree.groups[g].members.join()
  for (const key of keys) {
    const [a, b] = key.split('|')
    if (!pairMeta[key]) pairMeta[key] = { flip: Math.random() < 0.5 }
    const ans = answers[key]
    if (ans && answerMatches(ans, tree)) continue
    if (ans) { review.push(key); continue }
    // The same two groups may exist under new outlines (deleted and redrawn).
    const twin = Object.values(answers).find((x) => {
      const ms = x.sides.map((s) => s.members.join())
      return ms.includes(m(a)) && ms.includes(m(b))
    })
    if (twin) {
      answers[key] = {
        ...twin,
        sides: [a, b].map((p) => ({ ...twin.sides.find((s) => s.members.join() === m(p)), pen: p })),
        carriedFrom: twin.sides.map((s) => s.pen),
      }
      continue
    }
    pending.push(key)
  }

  const needed = new Set([...review, ...pending])
  const prev = (state.queue ?? []).filter((k) => needed.has(k))
  const queue = []
  const add = (k) => { if (needed.has(k) && !queue.includes(k)) queue.push(k) }
  if (state.current) add(state.current)
  review.filter((k) => !prev.includes(k)).forEach(add)
  prev.forEach(add)
  shuffle(pending.filter((k) => !prev.includes(k))).forEach(add)

  return { answers, pairMeta, queue, current: queue[0] ?? null, pairs: keys }
}

export function summarize(state, tree) {
  const groups = Object.entries(tree.groups).map(([id, g]) => ({
    id, parent: g.parent, restOf: g.rest ? g.pen : undefined, hue: state.pens[g.pen].hue, members: g.members,
  }))
  const pairs = (state.pairs ?? []).map((key) => {
    const ans = state.answers[key]
    return {
      key,
      done: !!ans && answerMatches(ans, tree),
      noDifference: ans?.noDiff ?? false,
      sides: ans?.sides.map((s) => ({ group: s.pen, members: s.members, more: s.text })) ?? null,
    }
  })
  return { stage: state.stage, groups, pairs }
}
