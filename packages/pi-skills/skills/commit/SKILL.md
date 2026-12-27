---
name: commit
license: MIT
description: >
  Create safe, well-scoped Git commits from working-tree and staged changes. Use
  when the user asks to commit, amend, fold a fix into an earlier commit, review
  what should be committed, or draft a commit message. Inspects every candidate
  change, preserves unrelated work, follows the repository's explicit and
  implicit conventions, groups each change type into its own commit, runs
  focused checks, writes English Conventional Commit messages, and has factual
  claims in message bodies checked against the source.
---

# Commit changes safely

Treat the working tree and index as user-owned state. Preserve unrelated work
and create commits that are easy to review, revert, and understand later.

## Choose the operating mode

The user's request determines what may be changed:

| Mode                                  | Index changes                     | Commit/history changes                                                                                     |
| ------------------------------------- | --------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Review what should be committed       | Forbidden                         | Forbidden                                                                                                  |
| Draft a commit message                | Forbidden                         | Forbidden                                                                                                  |
| Create a commit                       | Allowed for the approved scope    | Create new commits; may fold corrections into local, unshared commits created earlier in this session      |
| Amend the latest commit               | Allowed after amend-safety checks | Amend `HEAD` only                                                                                          |
| Fold corrections into earlier commits | Allowed after amend-safety checks | Amend (when target is `HEAD`) or fixup commit plus scoped `--autosquash` rebase of local, unshared commits |

Do not stage or commit during review-only or message-only work. When the user
asks to commit or amend, carry the workflow through without routine
confirmation. Stop and ask only when scope is ambiguous, suspicious content may
be intentional, verification fails, or history rewriting is not clearly safe.

## Non-negotiable rules

1. Inspect every staged, unstaged, and untracked candidate before acting. Prior
   staging is evidence of intent, not proof that a change belongs.
2. Include only changes covered by the user's request. Preserve unrelated,
   pre-existing, and uncertain work exactly as it is.
3. Follow the repository's conventions — both explicit policy and the implicit
   style sustained across its commit history — before falling back to this
   skill's defaults for commit granularity, grouping, message format, and
   verification.
4. Keep one commit per type of change: do not mix distinct types (`feat`, `fix`,
   `refactor`, `perf`, `test`, `docs`, `build`, `ci`, `style`, `chore`) in a
   single commit. Keep directly related tests, closely related documentation,
   generated output, and lockfiles in the commit that makes the change; give
   standalone test, documentation, or build/chore work its own commit.
5. Never commit credentials, secrets, dumps, logs, temporary files, or agent
   scratch artifacts.
6. Never add AI attribution, model names, generated-by text, or an AI
   `Co-authored-by` trailer.
7. Never bypass hooks, force-add ignored files, create an empty commit, rewrite
   public history, or force-push unless the user explicitly requests the exact
   action and understands its consequence. The one exception is the `amend!`
   commit described in "Fold corrections into earlier commits", which is empty
   only until the autosquash rebase folds it away.
8. Do not discard, restore, delete, or silently unstage user changes.
9. Never push to a remote unless the user explicitly authorizes that push in the
   current request. Committing, amending, or verifying does not authorize
   pushing, and a request to commit is not a request to push.

## Establish policy, state, and intent

Confirm the repository and inspect its state and commit history:

```bash
git rev-parse --show-toplevel
git branch --show-current
git status --short --branch
git diff --stat
git diff --cached --stat
git log --no-merges -n 50 --date=short --pretty=format:'%h %ad %s'
```

Stop if this is not a Git repository. If a merge, rebase, cherry-pick, or revert
is active, understand that operation before creating an ordinary commit.

Determine the conventions to follow by this precedence:

1. the user's instructions in the current request;
2. explicit repository policy (`AGENTS.md`, `CONTRIBUTING.md`, commit templates,
   hook or linter configuration, and package guidance);
3. the repository's implicit style — the dominant pattern sustained over time in
   commit history, covering subject format, language, casing, scope or subsystem
   prefixes, trailers, and how commits group or split tests, docs, and generated
   files;
4. this skill's defaults below.

Check `git log --no-merges -n 20 -- path/to/area` for the touched area and
`git log --no-merges -n 15 --format=medium` when subjects alone are not enough.
Judge across a broad span of time rather than a short recent sample that a
single PR, contributor burst, or bot batch can skew, and when the project's
style clearly evolved, follow the current sustained norm. Use history to match
structural conventions (subject format, scopes, casing, trailers, and commit
splitting); always write the body with the argumentation and natural prose
described in "Write the body", even when past commits have no bodies or use flat
or telegraphic prose.

When contributing to an existing or open-source project, matching its explicit
and implicit norms takes priority over this skill's defaults. Use the
conversation to define intent; never assume the whole dirty tree belongs to the
current task.

## Inspect every candidate

Inspect in two stages so large unrelated files do not consume context merely
because the tree is dirty.

First inventory every candidate and classify its state:

```bash
git diff --cached --name-status
git diff --name-status
git ls-files --others --exclude-standard
```

Then read the full patch for every change intended for the commit and every
candidate that is suspicious, mixed, or needed to determine scope:

```bash
git diff --cached -- path/to/candidate
git diff -- path/to/candidate
```

Read relevant untracked files individually. Do not skip a candidate merely
because it is unrelated; record its state and confirm it will remain untouched.
Do not load a huge unrelated file in full when its metadata and focused
inspection are enough to establish that it must be excluded.

For each candidate, determine:

- what changed and whether it belongs;
- whether it is staged, unstaged, untracked, or partially staged (or ignored, if
  the user explicitly named the path);
- whether it is generated, renamed, deleted, executable, a symlink, submodule,
  or binary;
- whether it introduces a breaking change to a public API, CLI, configuration,
  schema, or wire format;
- whether it contains credentials or accidental local data; and
- which logical commit, if any, it belongs to.

Treat unexpected binaries, archives, vendored trees, mass deletions, `.env`
files, keys, tokens, logs, dumps, coverage, editor metadata, debug output, and
agent artifacts as blockers unless their inclusion is clearly intentional.
Generated files and lockfiles are valid only when expected, tracked by project
policy, and reviewed.

Do not echo a discovered credential into the response or commit message. Use the
repository's secret scanner when available.

## Plan one commit per change type

Group by type of change first, then by logical purpose within a type, not by
file type or directory. Give each type of standalone work its own commit: a
feature, a fix, a refactor, standalone documentation, and standalone test,
build, CI, or chore work do not share a commit. Keep directly related tests,
closely related documentation, required generated output, and corresponding
lockfile or schema changes in the commit that makes the change. Order the
commits so each leaves the repository coherent — for example, a preparatory
refactor before the feature that depends on it, and standalone documentation
after.

Split independent behaviors, unrelated refactors, or changes that should be
reviewed, reverted, or bisected separately. Each commit should leave the
repository coherent and pass relevant checks when practical. If safe separation
requires guessing about ownership or manipulating uncertain partial staging, ask
the user.

In review-only mode, stop after reporting the proposed groups, exclusions,
risks, and suggested messages.

If the index already contains unrelated or uncertain staged changes, do not
create the requested commit and do not unstage them automatically. Ask whether
to include them, temporarily alter the index, or postpone the commit. Preserve
the index exactly while waiting for that decision.

## Stage deliberately

This section applies only to commit, amend, and fold-corrections modes.

Preserve the existing index. If the user already staged multiple in-scope
changes that must be split across planned commits, you may unstage and re-stage
them per commit group provided every pre-staged change is committed by the end
of the cycle. Prefer explicit paths or intentional hunk staging:

```bash
git add -- path/to/file path/to/other-file
git add -p -- path/to/mixed-file
```

Use `git add -A` only after reviewing the complete tree and confirming every
change belongs to one planned commit. Do not use `git add .` as a shortcut. Do
not use destructive commands to simplify staging.

Before every commit, run and inspect:

```bash
git diff --cached --stat
git diff --cached --check
git diff --cached
```

The cached patch must contain the complete logical change and nothing else. If
it is empty, do not create a commit unless the user explicitly requested an
empty commit.

## Verify the staged change

Run the smallest meaningful repository checks for the staged scope: focused
tests, formatting checks, linting, type checking, documentation checks, or a
targeted build. Follow documented commands when available.

Prefer check-only commands. Before running a formatter, generator, or other
mutating check, ensure its write scope cannot overwrite unrelated dirty work. If
that cannot be guaranteed, ask first. Inspect and stage any generated changes
deliberately.

If a relevant check or hook fails, keep the failure visible and ask how to
proceed. Never bypass it without explicit permission. After checks, re-run
`git status --short` and review the cached patch because tools and hooks may
change the tree.

## Write the message

Follow the repository convention established earlier. When using this skill's
English Conventional Commit default, format the message as:

```text
<type>(<scope>)[!]: <imperative summary>

<body>

<optional footer(s)>
```

Use the narrowest useful stable scope, or omit it when none is honest. Common
types are `feat`, `fix`, `refactor`, `perf`, `docs`, `test`, `build`, `ci`,
`chore`, `style`, and `revert`. Choose the type from purpose, not file
extension; avoid `chore` when a more precise type applies.

The subject must:

- use imperative mood;
- mark any breaking change with `!` immediately before the colon (for example
  `feat(api)!: ...` or `refactor!: ...`);
- begin with a lowercase word after the colon (unless it is a proper noun,
  acronym, or identifier);
- omit the final period;
- stay at or below 72 characters; and
- state a concrete outcome rather than "update," "changes," or filenames.

When a commit introduces a breaking change, always include `!` before the colon
in the subject and explain what broke and how to migrate in the body or a
`BREAKING CHANGE:` footer.

### Write the body

Write a body unless the subject says everything a reader could ask (a plain
version bump, a rename, a typo fix) or repository policy or the user forbids it,
even when the history has few bodies. Make the commit self-contained: write a
few paragraphs of clear, natural prose with enough context, reasoning, and
trade-offs that someone reading `git log` or `git blame` years later can
understand why the change was made and why it was done this way without having
to track down the pull request, issue, or mailing list thread, or reconstruct
the author's unstated reasoning.

Write the body as a single connected train of thought from a maintainer to a
peer, not as a checklist of separate topics or a summary of the diff. Group
closely related points into the same paragraph and link each sentence to the
next with explicit logical transitions
(`Since ..., it cannot ..., which by itself is a good reason to ...`,
`Furthermore, ... was introduced in <hash> on the grounds of ..., but ..., so ...`,
`This could have instead been done by ..., but ...`,
`While this is a rare case, ... so for these two reasons we opted for ...`,
`This also strengthens the mitigation in <hash>: ...`). Because the whole
session is in your context window, a sentence can look complete and unambiguous
to you while still depending on a premise, constraint, or referent that only
appeared in the conversation or tool output, or while its literal words say
something different to a reader who has only the repository and the diff (the
curse of knowledge and the illusion of transparency). State every premise a cold
reader needs to follow the causal chain — especially when one part of the body
would otherwise seem to conflict with another (for instance, saying that an
input maps to a valid form and later saying the specification rejects it,
without stating what the specification requires that the mapping hid). When the
user describes a bug through their own deployment, a single reproducer, or
debugging shorthand ("the unit file has ...", "when we pass ...", "kept it
locked"), write the subject and body from the repository's perspective — stating
the general rule the change enforces and using the user's setup or input as a
concrete example rather than the whole story — and drop informal metaphors from
the prompt altogether instead of defining them as aliases for the code's own
terms.

Start with the requirement, standard, invariant, or bug that motivates the
change and what goes wrong in practice (with any error quoted verbatim and
indented by two spaces). Check `git log -S`, `git log -L`, or `git blame` on the
code being changed, but cite an earlier commit in the body only when it earns
its place: when reversing or reworking a deliberate prior decision whose stated
rationale you need to address (Chesterton's fence — why its premise no longer
holds, or why the old choice has the opposite effect in practice), when
strengthening or superseding an earlier fix or workaround, when pinpointing a
regression that broke working behavior, or when another commit's behavior
explains a constraint on this change. Leave the history out when the old code
was simply the initial implementation, a naive default, or an ordinary oversight
with no rationale behind it — never write
`"X has done Y since <initial-commit>"`. When citing a commit, use its short
hash and add `("<subject>")` only when the sentence does not already state what
that commit did.

When a natural alternative exists or came up in the session, explain its
concrete downside for users or callers, weigh the trade-off honestly (even when
the failure mode is a rare edge case or a footgun left to the caller), and state
why you opted for the chosen approach. Bring in implementation details only as
premises for that decision (for instance, why generating or parsing the required
format directly is simple enough not to need a heavier library), never to
inventory constants, types, or branches that the diff already shows.

When the change strengthens, simplifies, or supersedes an earlier commit,
explain the gap in the previous mitigation and why the new guarantee is
stronger, along with any candid reflection on what an earlier oversight showed
about the design or dependency choice. Include checks that ran and passed only
when they show something that neither the diff nor normal CI checks (the test
suite, linters, formatting, or build) would catch, or benchmark tables with the
setup (hardware, profile, sample count, versions); let a table speak for itself
without a closing sentence that does the arithmetic or repeats the conclusion.
Never state that `cargo test`, existing regression tests, or linters pass, and
do not pad the body with speculation about why a bug went unnoticed until now or
how hard it was to reproduce. Checks that were skipped or could not run belong
in your reply to the user, not in the commit.

When the session does not already spell out the motivation, trace the touched
code, its callers, `git blame`, and the relevant dependencies or specifications
to establish it. When the reason for the change — or the policy behind a choice
that the code and history leave ambiguous — still lives only in the user's head
or an external discussion, ask the user instead of guessing or writing a body
that only describes what changed.

Write at the level of abstraction a human maintainer uses, keeping your
verification audit trail out of the prose: state facts and their consequences
directly instead of writing `"X's documentation says..."`, listing a crate's
internal manifest dependencies or download counts when
`"barely has any dependencies of its own and is much more popular than..."`
makes the argument, or re-explaining the internal mechanics of old code when
stating what it relied on is clearer. Use idiomatic technical English: prefer
_non-ASCII_ over _outside of ASCII_, _verbatim_ or _unchanged_ over _as it is_,
_case-insensitively_ over _without regard to case_, and normal possessives
(`foo`'s parser) over `the X of Y` (_the parser of foo_). Keep imperative mood
for the subject line only; write the body in normal indicative prose, using
active voice and natural maintainer phrasing (`we opted for`, `we wired`). Leave
out file-by-file narration, strawman alternatives, background the project's
maintainers already know, and session process ("to keep the tree bisectable",
"after trying X"). Wrap prose at 72 columns; no headings.

### Only state what you checked

A wrong factual claim in a commit message costs more than a missing one:
reviewers have to disprove it, and it stays in the history. The usual failure is
not invention but a claim broader than what was looked at. Before keeping a
factual claim, check it against these rules:

- **Scope:** every "all", "every", "only", "none", "no longer", "since",
  "before", version range, and bare plural ("the upstream fixes", "older
  releases") must match what you looked at. Name specific versions in the prose
  only when behavior differs across versions (as in
  `Up to 26.05... On 26.11...`) or in a benchmark setup; do not clutter general
  arguments with lockfile version numbers or manifest dependency lists just to
  prove you checked them.
- **Mechanism:** explain why code outside the diff behaves as it does only after
  reading the code that does it. A plausible reason you did not read is a guess.
- **Negatives:** write "doesn't provide", "isn't used", or "no longer applies"
  only after a search that would have found it.
- **Other projects:** state what another project does, intends, or requires only
  from a source you checked, and state the concrete consequence for the program
  or caller rather than paraphrasing its documentation ("its documentation
  recommends...").
- **Wording:** use the project's own terms (in nixpkgs, an expression, not a
  recipe), not ones that came up in the session.

Distinguish unverified factual claims from engineering judgment and trade-off
reasoning. Never guess at how code behaves ("probably", "seems to"): verify the
mechanism, narrow the factual claim to what you checked, or delete it. Do keep
engineering judgments, trade-off weighting ("While this is a rare case, leaving
that footgun to the caller..."), theoretical usage or failure scenarios ("in
theory a user who... could..."), and ecosystem arguments ("projects that most
likely already use..."). Qualifying the weight of an argument is good reasoning,
not hedging a factual claim.

This nixos-raspberrypi message follows both sections:

```text
nixpkgs-rpi: pass on only the unfree settings that exist

The `rpi` package set got `allowUnfreePredicate` from the system's
nixpkgs config even when the system defined no predicate: the attribute
was there, but reading it threw.

Up to 26.05, check-meta.nix only read the predicate for unfree
packages, so only those failed, with this error instead of the usual
refusal. On 26.11 it reads the predicate once, the first time any
package is checked, whenever `allowUnfree` is off, so nothing in
`pkgs.rpi` (libcamera, rpicam-apps, ...) evaluated:

  error: attribute 'allowUnfreePredicate' missing

`allowUnfreePackages` wasn't passed on at all, so unfree packages
allowed by name in the system's config were still refused in
`pkgs.rpi`.

Although only `allowUnfreePredicate` can be missing in current nixpkgs
(as the other two are options with defaults), we check all three in case
the system's nixpkgs is older than the one `pkgs.rpi` imports.
```

In message-only mode, do not stage or commit; stop after returning the proposed
message, once its claims are checked as described in "Check the claims".
Describe the staged diff when the index is non-empty, or the unstaged diff
otherwise. If staged and unstaged changes represent different purposes and the
user did not identify one, ask which patch the message should describe.

## Commit and verify

For each logical group, commit only after its cached patch and checks pass. Then
verify what Git recorded:

```bash
git show --format=fuller --stat --patch --no-ext-diff HEAD
git status --short
```

Read the recorded message and patch. Hooks may alter files or messages. Repeat
the stage, review, verification, commit, and post-commit inspection cycle for
each additional group. If a later group or check reveals that a change belongs
to an earlier commit made in this session, fold it in as described in "Fold
corrections into earlier commits" instead of leaving a separate cleanup commit.

After the last group, check the claims in the messages as described in "Check
the claims". Then report each commit with its short hash, exact subject, and one
sentence summarizing its contents. Mention remaining changes only when they need
the user's attention, especially intentional exclusions or suspicious files. Do
not push afterward; pushing is a separate action that requires explicit
authorization.

## Check the claims

Authors misjudge what they have checked and read their unstated session context
into what they wrote, so have the bodies checked by someone who did not write
them. Do this once per batch: after the last commit and before reporting, or on
the draft in message-only mode.

### Read as a cold reader

First read each body from top to bottom as a reader who has only the repository
and the diff, not this session:

- every step in the causal chain must be on the page, with no jump that relies
  on an unstated premise from the conversation or a probe run during the
  session, and no two statements that appear to conflict because the bridge
  between them was left out;
- every referent ("that flag", "the mapping", a character or parameter) must be
  introduced in the body before it is referred back to, using the repository's
  and specification's own terms directly (never a metaphor from the prompt like
  "the lock" paired with the identifier, or "the unit file" / "our deployment"
  for a user's local setup);
- the literal words of each sentence must say what is true of the code and diff,
  not a looser approximation that only sounds right when you already know what
  was meant; and
- every sentence in the body must use normal indicative prose rather than
  imperative commands ("Take ...", "Force ...", "Loop over ..."), with no
  mention of test-suite or linter runs that CI already covers.

Rewrite any sentence that fails this cold-reader check before checking
individual factual claims.

### Decide whether a factual check is needed

Sort every sentence of every body in the batch.

- **Safe:** what this diff does (even when it says "all" or "only" about the
  diff's own change), output quoted verbatim from this session, a check that ran
  in this session, the user's stated intent or policy decisions (though code or
  specification mechanisms the user mentions in passing must still be verified
  so the body can state how they work), and engineering judgments, trade-off
  evaluations, or design conclusions ("While this is a rare case...", "so for
  these two reasons we opted for...").
- **Needs checking (factual claims only):**
  - why code outside the diff (elsewhere in the repository, a dependency,
    upstream, the toolchain, the build system) behaves as it does;
  - anything about a version or commit other than the one built and tested;
  - a factual generalization about code or versions beyond what was looked at:
    "all", "every", "only", "none", a bare plural, or several items explained by
    one mechanism;
  - a negative about code outside the diff; or
  - what another project or specification does, intends, or requires.

When a sentence combines a factual claim with an engineering judgment or
trade-off argument, check only the factual claim and leave the argument intact;
never strip out or flatten the reasoning just to make the sentence read like a
bare source citation. Sort by the kind of factual claim, not by how sure you
are: a factual claim you believe you read still needs checking. When no sentence
needs checking, skip the rest of this section. Version bumps, renames, local
refactors, and fixes whose body is the error and the change usually skip it.

### Run the check

If a subagent tool is available, run the check in a subagent with fresh context:
a request to commit or to draft a message includes this check. Give it only:

- the repository path and this batch's commits (`<base>..HEAD`, where `<base>`
  is the parent of the batch's first commit), or in message-only mode the diff
  and the draft;
- the full draft message(s) along with the sentences that need factual checking,
  grouped by commit; and
- the task: check the factual claims in each sentence against the source at the
  versions it names (fetch those versions, read lockfiles and pinned inputs,
  search upstream), ignoring engineering judgments and trade-off evaluations,
  flag any sentence in the draft that relies on an unstated premise or whose
  literal wording says something different from what the diff and source show to
  a cold reader, edit nothing, and report each factual claim as supported
  (citing file and line at a version, or a command and its output), broader than
  the evidence (with what the evidence does support), contradicted (with the
  evidence), or not checkable.

Do not pass on the session's conclusions, your reasoning, or which claims you
expect to hold: the check is only worth running if it does not start from them.
Without a subagent tool, do the same pass yourself as a separate step, reopening
each source instead of relying on what you remember reading.

### Act on the result

For each factual claim not reported as supported, narrow it to what the evidence
supports, delete it, or keep it only after verifying it yourself against the
source; never just hedge an unverified code fact. Preserve the surrounding
argument and trade-off reasoning. Update the draft, or reword the affected
commits as described in "Fold corrections into earlier commits". In your reply,
mention removed claims that mattered to the change.

## Amend only when history safety is established

Amend only when requested or when a correction clearly belongs to a commit just
created in this session. Confirm that `HEAD` is local and unshared:

```bash
git branch --show-current
git status --short --branch
git rev-parse --abbrev-ref --symbolic-full-name '@{upstream}' 2>/dev/null
git log --oneline '@{upstream}..HEAD' 2>/dev/null
```

Do not infer safety from a missing upstream. Avoid amending `main`, `master`, a
protected branch, or any branch that may be shared. Ask when uncertain.

Before `git commit --amend`, review the complete result: existing `HEAD` plus
the staged patch. Preserve the message with `--no-edit` only when it still
describes the whole amended commit; otherwise rewrite it, and check the new
message's claims as described in "Check the claims". Do not rebase, reset, or
force-push as an incidental part of amending; the only other history rewrite
this skill performs is the scoped `--autosquash` rebase described in "Fold
corrections into earlier commits".

## Fold corrections into earlier commits

You may discover mid-session that a change belongs to a commit already made in
this session: a missed hunk of a fix, a test, a closely related documentation
tweak, a corrected message. Fold it into that commit instead of leaving a
separate cleanup commit.

First confirm the target commit is local, unshared, and created in this session
(or explicitly identified by the user) using the amend-safety checks above. Stop
and ask when the target may be shared. Then choose the mechanism by where the
target sits:

- **The target is still `HEAD`:** stage the correction and `git commit --amend`
  it.
- **The target is earlier than `HEAD`:** stage the correction and create a fixup
  commit:

  ```bash
  git commit --fixup=<target-hash>
  ```

  Then fold it into the target with a scoped autosquash rebase once the tracked
  working tree and index are clean:

  ```bash
  GIT_SEQUENCE_EDITOR=: git rebase -i --autosquash <base>
  ```

  `<base>` is the parent of the earliest commit being rewritten — typically the
  upstream tip or the ref where this session's work began.
  `GIT_SEQUENCE_EDITOR=:` accepts the pre-ordered todo list without opening an
  editor. The rebase still stops on conflicts; resolve them and
  `git rebase --continue`, or `git rebase --abort` to restore the pre-rebase
  state when the fold is not worth the trouble.

- **Only the message changes:** write the complete new message, subject and
  body, to a file outside the repository. When the target is `HEAD`,
  `git commit --amend -F <file>` with nothing staged. When it is earlier, create
  an `amend!` commit instead: `--fixup=reword:` opens an editor and cannot take
  `-F`, so put `amend! <target subject>` and a blank line before the new
  message, commit it, and fold it with the same autosquash rebase. Git replaces
  the target's whole message with everything after that blank line, so leaving
  out the new subject turns the first body line into the subject:

  ```text
  amend! <target subject>

  <new subject>

  <new body>
  ```

  ```bash
  git commit --allow-empty -F <file>
  ```

`git rebase` requires a clean tracked working tree and index. If other planned
commit groups remain in this session, leave the `fixup!` or `amend!` commit in
place and run one autosquash rebase after the remaining groups are committed. If
unrelated tracked changes are dirty in the working tree or index, do not stash
or alter them silently; leave the `fixup!` or `amend!` commit in place and ask
the user how to proceed. Never push or share a history that still contains
`fixup!`, `amend!`, or `squash!` commits, and never force-push a rebased branch
without explicit authorization.

After a rebase, re-verify with `git status --short`, `git show` on the rewritten
commits, and the checks that apply to the folded change.

## Adversarial staging example

Suppose the tree contains:

- staged `src/cache.rs` from unrelated prior work;
- unstaged `src/auth.rs` and `tests/auth.rs` for the requested fix; and
- untracked `.env` containing local configuration.

Do not commit. The existing staged file is outside the requested scope and must
not be silently unstaged, while `.env` is suspicious and must never be staged
without clear intentional handling. Preserve the index, report both blockers,
and ask how the user wants to handle the unrelated staged change. Do not echo
any `.env` values.

## Stop conditions

Stop and ask rather than guessing when:

- ownership or scope is unclear;
- staged work is unrelated or cannot be separated safely;
- a likely secret, suspicious artifact, unexpected binary, or mass deletion is
  present;
- relevant checks or hooks fail;
- the reason a change was needed cannot be established from the session, the
  user, or the source;
- repository guidance conflicts or grouping is materially ambiguous;
- amending may rewrite shared history;
- a correction would have to be folded into a commit that is shared or cannot be
  identified as this session's work, or rebasing is blocked by unrelated dirty
  tracked files;
- a request implies publishing or updating a remote without explicitly
  authorizing `git push`; or
- the requested action would require discarding work, force-adding ignored
  files, bypassing safeguards, or creating an unrequested empty commit.
