// Pure data shaping for the Jira mod: lanes, filtering, names and times.
// No Herdr or gpui imports, so it runs under `node --test` too
// (app/test/model.test.mjs). The lane rules mirror rows.go's buildRows, which
// the terminal popup uses, so both show the same lists.

export const LANE_ASSIGNED = "Assigned to me";
export const LANE_STARRED = "Starred";
export const LANE_RESULTS = "Search results";
export const LANE_CHILDREN = "In this epic";

export const NOTE_NO_ISSUES = "No open issues assigned to you.";
export const NOTE_NO_EPICS = "No epics assigned to you.";
export const NOTE_NO_STARRED = "No starred epics. Press s on an epic to star it.";
export const NOTE_NO_MATCHES = "No matches in Jira.";
export const NOTE_NO_MORE = "Nothing else in Jira.";
export const NOTE_NO_CHILDREN = "This epic has no child issues.";

export const isDone = (i) => i?.category === "done";

export function matches(issue, filter) {
  if (!filter) return true;
  const f = filter.toLowerCase();
  return issue.key.toLowerCase().includes(f) || (issue.summary ?? "").toLowerCase().includes(f);
}

// A view is one tab: { id, name, kind: "my-work" | "epics" | "jql", groupBy:
// "status" | "none" }, as the helper's session lists them.
export const DEFAULT_VIEW = { id: "my-work", name: "My work", kind: "my-work", groupBy: "status" };

// What an empty view says: My work and Epics have their own words, a custom
// view names itself.
export const emptyNote = (view) => (view.kind === "my-work" ? NOTE_NO_ISSUES : view.kind === "epics" ? NOTE_NO_EPICS : `Nothing matches ${view.name}.`);

// A row is { kind: "head", lane, count, more } | { kind: "note", text } |
// { kind: "issue" | "subtask" | "epic", issue, depth, starred, lane }.
// Every row has a unique `id` for the list.
//
// data: { issues, subtasks, issuesMore, subtasksMore } for My work and custom
// views, { epics, more, starred, starredKeys } for Epics (either may be null
// while loading). hits: null (no answer yet) or the search results.
//
// My work and custom views group under status headings unless groupBy is
// "none": In Progress-type statuses first (one heading per status name), then
// To Do-type, then anything else. Within a heading, the latest update first.
export function buildRows(view, data, filter = "", hits = null) {
  const rows = [];
  const shown = new Set();
  const isEpics = view.kind === "epics";
  const note = (text, lane) => rows.push({ kind: "note", text, id: `note:${lane}` });
  const addLane = (lane, body, more, empty) => {
    if (body.length === 0 && filter) return;
    rows.push({ kind: "head", lane, count: body.length, more: Boolean(more) && !filter, id: `head:${lane}` });
    if (body.length === 0) return note(empty, lane);
    for (const r of body) {
      rows.push({ ...r, lane, id: `${lane}:${r.issue.key}` });
      shown.add(r.issue.key);
    }
  };

  if (!isEpics) {
    if (data) {
      const more = Boolean(data.issuesMore || data.subtasksMore) && !filter;
      const body = issueRows(data.issues ?? [], data.subtasks ?? [], filter, view.groupBy !== "none");
      if (view.groupBy === "none") {
        for (const r of body) {
          rows.push({ ...r, lane: view.name, id: `${view.name}:${r.issue.key}` });
          shown.add(r.issue.key);
        }
        if (!body.length && !filter) note(emptyNote(view), "empty");
        else if (more) note(`Showing the first ${body.length}. Narrow the view's query to see the rest.`, "more");
      } else if (!body.length) {
        if (!filter) note(emptyNote(view), "empty");
      } else {
        for (const g of groupByStatus(body)) {
          rows.push({ kind: "head", lane: g.status, count: g.rows.length, more, id: `head:${g.status}` });
          for (const r of g.rows) {
            rows.push({ ...r, lane: g.status, id: `${g.status}:${r.issue.key}` });
            shown.add(r.issue.key);
          }
        }
      }
    }
  } else if (data) {
    const starredKeys = new Set(data.starredKeys ?? []);
    const assigned = new Set((data.epics ?? []).map((e) => e.key));
    const mine = (data.epics ?? []).filter((e) => matches(e, filter))
      .map((e) => ({ kind: "epic", issue: e, depth: 0, starred: starredKeys.has(e.key) }));
    addLane(LANE_ASSIGNED, mine, data.more, NOTE_NO_EPICS);
    const starred = (data.starred ?? [])
      .filter((e) => matches(e, filter) && !isDone(e) && !assigned.has(e.key) && starredKeys.has(e.key))
      .map((e) => ({ kind: "epic", issue: e, depth: 0, starred: true }));
    addLane(LANE_STARRED, starred, false, NOTE_NO_STARRED);
  }

  if (hits) {
    const starredKeys = new Set(data?.starredKeys ?? []);
    // My work and Epics never list Done work; a custom view's query decides.
    const keep = (h) => view.kind === "jql" || !isDone(h);
    const body = hits.filter((h) => keep(h) && !shown.has(h.key)).map((h) => {
      const kind = isEpics ? "epic" : h.level < 0 ? "subtask" : "issue";
      return { kind, issue: h, depth: 0, starred: kind === "epic" && starredKeys.has(h.key) };
    });
    // The results lane is Jira's answer to the query, so it keeps its heading
    // even when it is empty.
    rows.push({ kind: "head", lane: LANE_RESULTS, count: body.length, more: false, id: `head:${LANE_RESULTS}` });
    if (body.length === 0) note(hits.some(keep) ? NOTE_NO_MORE : NOTE_NO_MATCHES, LANE_RESULTS);
    for (const r of body) rows.push({ ...r, lane: LANE_RESULTS, id: `${LANE_RESULTS}:${r.issue.key}` });
  }
  return rows;
}

// The tab's count pill: how many issues the view holds, with a + when Jira
// has more than a page.
export function viewCount(view, data) {
  if (!data) return "";
  if (view.kind !== "epics") return countLabel((data.issues?.length ?? 0) + (data.subtasks?.length ?? 0), data.issuesMore || data.subtasksMore);
  const keys = new Set((data.epics ?? []).map((e) => e.key));
  const starred = (data.starred ?? []).filter((e) => !isDone(e) && !keys.has(e.key) && (data.starredKeys ?? []).includes(e.key));
  return countLabel((data.epics?.length ?? 0) + starred.length, data.more);
}

const CATEGORY_ORDER = { indeterminate: 0, new: 1, done: 3 };

// Within a category: working statuses, then review-type ones, then the rest.
function statusRank(name) {
  const n = name.toLowerCase();
  if (/progress|doing|develop/.test(n)) return 0;
  if (/review|test|qa|verif|approv/.test(n)) return 1;
  return 2;
}

// Splits issueRows output into one group per status, in heading order. A
// sub-task listed under its parent stays with the parent.
export function groupByStatus(body) {
  const groups = new Map();
  let current = null;
  for (const r of body) {
    if (r.depth === 0 || !current) {
      const status = r.issue.status || "No status";
      if (!groups.has(status)) groups.set(status, { status, category: r.issue.category, rows: [] });
      current = groups.get(status);
    }
    current.rows.push(r);
  }
  const rank = (g) => CATEGORY_ORDER[g.category] ?? 2;
  return [...groups.values()].sort((a, b) =>
    rank(a) - rank(b) || statusRank(a.status) - statusRank(b.status) || a.status.localeCompare(b.status));
}

// Latest update first, keeping Jira's order for ties and missing times.
export function byUpdated(list) {
  const t = (i) => parseJiraTime(i.updated) ?? -Infinity;
  return list.map((x, n) => [x, n]).sort(([a, i], [b, j]) => (t(b) === t(a) ? i - j : t(b) > t(a) ? 1 : -1)).map(([x]) => x);
}

// Each top-level issue followed by its sub-tasks (depth 1), then sub-tasks
// whose parent isn't listed, at depth 0. sort puts the latest update first.
export function issueRows(issues, subtasks, filter = "", sort = false) {
  const order = sort ? byUpdated : (x) => x;
  const top = order(issues.filter((i) => matches(i, filter)));
  const subs = order(subtasks.filter((i) => matches(i, filter)));
  const inTop = new Set(top.map((i) => i.key));
  const children = new Map();
  const orphans = [];
  for (const s of subs) {
    if (s.parent && inTop.has(s.parent)) {
      if (!children.has(s.parent)) children.set(s.parent, []);
      children.get(s.parent).push(s);
    } else orphans.push(s);
  }
  const out = [];
  for (const t of top) {
    out.push({ kind: "issue", issue: t, depth: 0 });
    for (const c of children.get(t.key) ?? []) out.push({ kind: "subtask", issue: c, depth: 1 });
  }
  for (const o of orphans) out.push({ kind: "subtask", issue: o, depth: 0 });
  return out;
}

// The drill-down list for one epic: its children, open ones first.
export function childRows(epic, children, filter = "") {
  const kids = (children ?? []).filter((c) => matches(c, filter));
  const order = { indeterminate: 0, new: 1, done: 2 };
  kids.sort((a, b) => (order[a.category] ?? 1) - (order[b.category] ?? 1));
  const lane = LANE_CHILDREN;
  const rows = [{ kind: "head", lane, count: kids.length, more: false, id: `head:${lane}`, epic }];
  if (!kids.length) rows.push({ kind: "note", text: filter ? "No matching children." : NOTE_NO_CHILDREN, id: `note:${lane}` });
  for (const c of kids) rows.push({ kind: c.level < 0 ? "subtask" : "issue", issue: c, depth: 0, lane, id: `${lane}:${c.key}` });
  return rows;
}

export const selectable = (r) => r && (r.kind === "issue" || r.kind === "subtask" || r.kind === "epic");

// The index of the selectable row `step` places from `from` (wrapping), or
// the first selectable row when from is -1.
export function moveSelection(rows, from, step) {
  const idx = rows.map((r, i) => (selectable(r) ? i : -1)).filter((i) => i >= 0);
  if (!idx.length) return -1;
  if (from < 0 || !idx.includes(from)) return step < 0 ? idx[idx.length - 1] : idx[0];
  const at = idx.indexOf(from);
  return idx[(at + step + idx.length) % idx.length];
}

// The view `step` places from the one with this id, wrapping. An unknown id
// counts as before the first.
export function cycleView(views, id, step) {
  if (!views.length) return null;
  const at = views.findIndex((v) => v.id === id);
  if (at < 0) return views[step < 0 ? views.length - 1 : 0];
  return views[(at + step + views.length) % views.length];
}

export const countLabel = (count, more) => `${count}${more ? "+" : ""}`;

// "PROJ-12" whole or being typed: a key-prefix search rather than a text one.
export const keyShaped = (q) => /^[A-Za-z][A-Za-z0-9]*-[0-9]+$/.test(q.trim());

// Finds candidate keys in a branch name, as branch.go's candidateKeys does.
export function branchKeys(branch) {
  const out = [];
  for (const m of (branch ?? "").matchAll(/\b([A-Za-z][A-Za-z0-9]+-[0-9]+)\b/g)) {
    const k = m[1].toUpperCase();
    if (!out.includes(k)) out.push(k);
  }
  return out;
}

// The branch the Start work sheet suggests: KEY-short-summary-slug.
export function branchName(key, summary, max = 48) {
  const words = (summary ?? "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, " ").trim().split(/\s+/).filter(Boolean);
  let slug = "";
  for (const w of words) {
    const next = slug ? `${slug}-${w}` : w;
    if (next.length > max) break;
    slug = next;
  }
  return slug ? `${key}-${slug}` : key;
}

// A branch name git would accept, roughly (check-ref-format still has the
// final word): no spaces, no "..", no control or special characters.
export function validBranch(name) {
  const n = name.trim();
  if (!n || n.length > 200) return false;
  if (/[\s~^:?*[\\\x00-\x1f\x7f]/.test(n)) return false;
  if (n.includes("..") || n.includes("@{") || n.includes("//")) return false;
  if (n.startsWith("-") || n.startsWith("/") || n.endsWith("/") || n.endsWith(".") || n.endsWith(".lock")) return false;
  return true;
}

// The worktree folder for a branch, as Herdr's worktree mod lays them out.
// Different branches can share one (feat/a and feat-a), and a branch made of
// punctuation can have none: see usableSlug.
export const worktreeSlug = (branch) => branch.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");

// Whether a slug names a folder of its own: not empty, and not "." or "..".
export const usableSlug = (slug) => slug !== "" && !/^\.+$/.test(slug);

// The folder of the worktree that has branch checked out, from `git worktree
// list --porcelain` (blank-line separated records; detached and bare
// worktrees have no branch line), or null.
export function worktreeForBranch(porcelain, branch) {
  let path = null;
  for (const line of porcelain.split("\n")) {
    if (line.startsWith("worktree ")) path = line.slice(9);
    else if (line === "") path = null;
    else if (line === `branch refs/heads/${branch}` && path) return path;
  }
  return null;
}

// A generation counter per name, for dropping replies that went stale on
// their way: take a stamp before a request, bump the name when something
// supersedes it, and check the stamp when the reply comes.
export class Generations {
  constructor() { this.n = new Map(); }
  bump(name) { this.n.set(name, this.stamp(name) + 1); }
  stamp(name) { return this.n.get(name) ?? 0; }
  same(name, stamp) { return this.stamp(name) === stamp; }
}

// The first message an agent gets when it starts on an issue.
export function agentTask(issue) {
  const lines = [`Work on Jira issue ${issue.key}: ${issue.summary}`];
  if (issue.url) lines.push(issue.url);
  const desc = (issue.description ?? "").trim();
  if (desc) lines.push("", desc.length > 4000 ? `${desc.slice(0, 4000)}…` : desc);
  return lines.join("\n");
}

// Jira timestamps ("2026-11-04T07:37:06.711+0000") as a short age: "5m",
// "3h", "2d", "4w", "3mo", "2y".
export function ago(ts, now = Date.now()) {
  const t = parseJiraTime(ts);
  if (t === null) return "";
  const s = Math.max(0, (now - t) / 1000);
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 86400 * 14) return `${Math.floor(s / 86400)}d`;
  if (s < 86400 * 60) return `${Math.floor(s / 86400 / 7)}w`;
  if (s < 86400 * 365) return `${Math.floor(s / 86400 / 30)}mo`;
  return `${Math.floor(s / 86400 / 365)}y`;
}

export function parseJiraTime(ts) {
  if (!ts) return null;
  // Jira's offsets have no colon ("+0000"), which Date.parse may refuse.
  const fixed = String(ts).replace(/([+-]\d\d)(\d\d)$/, "$1:$2");
  const t = Date.parse(fixed);
  return Number.isNaN(t) ? null : t;
}

// "3 Nov 2026" for a Jira timestamp.
export function dateLabel(ts) {
  const t = parseJiraTime(ts);
  if (t === null) return "";
  const d = new Date(t);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${d.getDate()} ${months[d.getMonth()]} ${d.getFullYear()}`;
}

export function initials(name) {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  const first = [...parts[0]][0] ?? "";
  const last = parts.length > 1 ? [...parts[parts.length - 1]][0] ?? "" : "";
  return (first + last).toUpperCase();
}

// A stable index into a palette for a name.
export function hashIndex(text, n) {
  let h = 0;
  for (const ch of text ?? "") h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return n ? h % n : 0;
}

// The type an issue's icon shows: bug, story, task, epic, subtask or other.
export function typeKind(issue) {
  const t = (issue?.type ?? "").toLowerCase();
  if (issue?.level < 0 || t === "sub-task" || t === "subtask") return "subtask";
  if (t === "bug") return "bug";
  if (t === "story" || t === "user story") return "story";
  if (t === "epic" || issue?.level === 1) return "epic";
  if (t === "task") return "task";
  if (issue?.level > 1) return "initiative";
  return "other";
}

// Jira's default priority names, highest first, as a 0..4 rank (null: none).
export function priorityRank(name) {
  const n = (name ?? "").toLowerCase();
  if (!n) return null;
  if (n.includes("highest") || n.includes("blocker") || n.includes("critical")) return 0;
  if (n.includes("high") || n.includes("major")) return 1;
  if (n.includes("medium") || n.includes("normal")) return 2;
  if (n.includes("lowest") || n.includes("trivial")) return 4;
  if (n.includes("low") || n.includes("minor")) return 3;
  return 2;
}

// What a space or pane shows: { branch -> ticket } resolved by the helper.
// Returns the distinct branches worth asking about, in a stable order.
export function branchesToResolve(spaces, panes) {
  const set = new Set();
  for (const s of spaces ?? []) if (s.branch) set.add(s.branch);
  for (const p of panes ?? []) if (p.branch) set.add(p.branch);
  return [...set].filter((b) => branchKeys(b).length > 0).sort();
}

// Which spaces are on which ticket: key -> [space, ...]. A space counts when
// the branch it shows, or any of its panes' branches, resolves to the key.
export function spacesByTicket(spaces, panes, tickets) {
  const out = new Map();
  for (const s of spaces ?? []) {
    const tabs = new Set((s.tabs ?? []).map((t) => t.id));
    const branches = new Set([s.branch, ...(panes ?? []).filter((p) => tabs.has(p.tab)).map((p) => p.branch)].filter(Boolean));
    const keys = new Set();
    for (const b of branches) { const t = tickets?.[b]; if (t) keys.add(t.key); }
    for (const k of keys) {
      if (!out.has(k)) out.set(k, []);
      out.get(k).push(s);
    }
  }
  return out;
}

// ---- comments ---------------------------------------------------------------

const same = (a, b) => String(a ?? "").trim() === String(b ?? "").trim();

// Whether a draft is worth posting: Jira refuses an empty comment.
export const canPost = (text) => String(text ?? "").trim().length > 0;

// The comments to show: Jira's (oldest first) then the ones posted here that
// the issue hasn't returned yet (`pending`: { id, author, body, created }).
// A pending comment counts as returned once Jira has a comment with the same
// text, which is how an optimistic comment gives way to the real one.
export function mergeComments(server, pending) {
  const have = server ?? [];
  const rest = (pending ?? []).filter((p) => !have.some((c) => same(c.body, p.body)));
  return [...have, ...rest.map((p) => ({ author: p.author, created: p.created, body: p.body, pending: true }))];
}

// The pending comments still worth showing after an issue read at
// `fetchedAt`: not returned yet, and not already posted when that read began
// (Jira may reword a body, so a posted comment can't be matched by text
// forever). A comment still being sent (no postedAt) always stays.
export function stillPending(server, pending, fetchedAt = 0) {
  const have = server ?? [];
  return (pending ?? []).filter((p) => !have.some((c) => same(c.body, p.body)) && !(p.postedAt && p.postedAt <= fetchedAt));
}

// Plain words for a failed post. The helper's own message is kept (it names
// what Jira said); sign-in and network trouble get a line that says what to do.
export function commentError(error) {
  const code = error?.code, msg = String(error?.message ?? "").trim();
  if (code === "signed_out") return "You're signed out of Jira. Sign in again; your comment is kept.";
  if (code === "network") return "Couldn't reach Jira. Your comment is kept: try again.";
  if (code === "no_helper" || code === "helper") return msg || "The Jira helper didn't answer. Your comment is kept.";
  return msg ? `Jira didn't take the comment: ${msg}` : "Jira didn't take the comment. Your comment is kept: try again.";
}

// ---- quick-create ---------------------------------------------------------------

export const SUMMARY_MAX = 255;

// What is wrong with the quick-create form, in plain words, or "".
export function validateCreate({ project, type, summary }) {
  const s = (summary ?? "").trim();
  if (!project) return "Pick a project.";
  if (!type) return "Pick an issue type.";
  if (!s) return "Summary is required.";
  if ([...s].length > SUMMARY_MAX) return `Summary can't be longer than ${SUMMARY_MAX} characters.`;
  return "";
}

// The type the form starts on: the one it had (kept across projects and
// "create another"), else the one last used, else a plain Task, Story, then
// whatever isn't an epic, then the first.
export function pickIssueType(types, current, last) {
  const names = (types ?? []).map((t) => t.name);
  for (const want of [current, last]) if (want && names.includes(want)) return want;
  for (const want of ["Task", "Story"]) if (names.includes(want)) return want;
  return (types ?? []).find((t) => !(t.level > 0))?.name ?? names[0] ?? null;
}

// The projects matching what was typed into the picker (key or name).
export function filterProjects(projects, q) {
  const f = (q ?? "").trim().toLowerCase();
  return (projects ?? []).filter((p) => !f || p.key.toLowerCase().includes(f) || (p.name ?? "").toLowerCase().includes(f));
}

// ---- first-run setup ---------------------------------------------------------------
// The setup sheet's steps and what it writes. The helper validates and merges
// the result into config.json; nothing here touches a file.

export const SETUP_ORDER = ["site", "project", "tabs"];

// The screens setup shows: the site step only when the account reaches more
// than one Jira Cloud site, and at most three screens in all.
export function setupSteps(sites) {
  const several = (sites ?? []).filter((s) => s.cloud !== false).length > 1;
  return SETUP_ORDER.filter((s) => s !== "site" || several);
}

// The step after (or before) `at`, or null past either end (after the last is
// "done": save and land on My work).
export function stepAfter(steps, at, dir = 1) {
  const i = steps.indexOf(at) + dir;
  return i >= 0 && i < steps.length ? steps[i] : null;
}

// The projects matching what was typed, best first: a key that starts with it,
// then a key that contains it, then a name that does. Order within each is kept.
export function rankProjects(projects, q) {
  const f = (q ?? "").trim().toLowerCase();
  const list = projects ?? [];
  if (!f) return list;
  const rank = (p) => {
    const key = p.key.toLowerCase();
    if (key === f) return 0;
    if (key.startsWith(f)) return 1;
    if (key.includes(f)) return 2;
    if ((p.name ?? "").toLowerCase().startsWith(f)) return 3;
    if ((p.name ?? "").toLowerCase().includes(f)) return 4;
    return -1;
  };
  return list.map((p, i) => ({ p, i, r: rank(p) })).filter((x) => x.r >= 0).sort((a, b) => a.r - b.r || a.i - b.i).map((x) => x.p);
}

// What Enter (or Next) does on the setup project step: pick the highlighted
// project, else keep the one already chosen, else move on without one. The last
// matters on a site where the list fails or is empty (you can't create issues
// anywhere): the step must never block the tabs step after it.
export function projectStepEnter(projects, q, at, current) {
  const pick = rankProjects(projects, q)[at];
  if (pick) return { project: pick.key, skip: false };
  if (current) return { project: current, skip: false };
  return { project: null, skip: true };
}

// `size` rows of a long list kept around the highlighted one: { items, start,
// before, after } (how many are cut off above and below).
export function windowAround(list, at, size) {
  const n = list.length;
  if (n <= size) return { items: list, start: 0, before: 0, after: 0 };
  const start = Math.max(0, Math.min(n - size, at - Math.floor(size / 2)));
  return { items: list.slice(start, start + size), start, before: start, after: n - start - size };
}

// A highlight moved by `step` within a list of `n`, clamped.
export const clampMove = (at, step, n) => (n <= 0 ? 0 : Math.max(0, Math.min(n - 1, at + step)));

export const TAB_NAME_MAX = 30;

// What is wrong with a JQL tab that is about to be added, or "". `others` are
// the tabs it joins.
export function validateTab({ name, jql }, others = []) {
  const n = (name ?? "").trim();
  if (!n) return "Give the tab a name.";
  if ([...n].length > TAB_NAME_MAX) return `A tab's name can't be longer than ${TAB_NAME_MAX} characters.`;
  if (others.some((o) => o.name.trim().toLowerCase() === n.toLowerCase())) return `There is already a tab called ${n}.`;
  if (!(jql ?? "").trim()) return "Type a JQL query.";
  return "";
}

// A session view as the config.json entry that makes it.
export function viewEntry(v) {
  if (v.kind === "my-work" || v.kind === "epics") {
    const dflt = v.kind === "epics" ? "Epics" : "My work";
    return v.name && v.name !== dflt ? { builtin: v.kind, name: v.name } : { builtin: v.kind };
  }
  return { name: v.name, jql: v.jql, ...(v.groupBy === "none" ? { group_by: "none" } : {}) };
}

// The views list setup writes. `existing` are the tabs now (the session's
// views); `epics` whether Epics is on; `custom` the JQL tabs wanted, those
// that were already tabs carrying their `id`. Existing tabs keep their order,
// Epics a new one goes right after My work, new JQL tabs last. My work is
// always first-or-present.
export function setupViews({ existing, epics, custom }) {
  const out = [];
  let sawMyWork = false;
  let sawEpics = false;
  for (const v of existing ?? []) {
    if (v.kind === "my-work") { sawMyWork = true; out.push(viewEntry(v)); }
    else if (v.kind === "epics") { sawEpics = true; if (epics) out.push(viewEntry(v)); }
    else {
      const keep = (custom ?? []).find((c) => c.id === v.id);
      if (keep) out.push(viewEntry({ kind: "jql", name: keep.name, jql: keep.jql, groupBy: keep.groupBy ?? v.groupBy }));
    }
  }
  if (!sawMyWork) out.unshift({ builtin: "my-work" });
  if (epics && !sawEpics) {
    const at = out.findIndex((e) => e.builtin === "my-work");
    out.splice(at + 1, 0, { builtin: "epics" });
  }
  for (const c of custom ?? []) if (!c.id) out.push({ name: c.name.trim(), jql: c.jql.trim() });
  return out;
}

// The JSON `setup-save` takes: only what the person chose (a skipped step
// leaves its keys alone).
export function setupPayload({ project, tabs }) {
  const p = {};
  if (project) p.default_project = project;
  if (tabs) p.views = setupViews(tabs);
  return p;
}
