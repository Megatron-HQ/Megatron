---
name: git-workflow
description: Use before any commit, push, pull request, or release in Megatron.
---

# Git workflow

## Branches

- **Work on `staging`**, the default branch. Never push to `main`: it is production, and it receives staging only through a "Promote staging" PR once the changes are final. A person merges that PR.
- **Releases come only from `main`.** `release-check.mjs` refuses a tag whose commit isn't contained in `origin/main`.

## Commits

- **A commit that ships a user-facing feature adds a highlight to the `next` entry** in `src/shared/whats-new.json`, creating the entry if it's absent (4 highlights at most). That entry becomes the What's new card users see after updating. Fixes, CI, docs and refactors leave it alone.

## Review

- **Run `/code-review` on the diff before opening a feature PR**, and fix what it finds.
- **Each feature PR gets one CodeRabbit review.** `CLAUDE.md` says how it starts. If the request is refused for the hourly limit, ask again once the limit resets; a refused request is not queued.
- **After fixing its findings, run `/code-review` on the fixes instead of asking CodeRabbit again.** Ask again only when the fixes redesign the change.
- **A promote PR gets no CodeRabbit review** when every feature PR in it had one. Name any that didn't, and review those before promoting.

## Release PR

- **Merge `origin/main` into `staging` as soon as a promote PR merges.** `main` requires an up-to-date branch, and each promotion leaves a merge commit only on `main`, so skipping this costs the next promotion an extra CI run.
- **The release PR bumps the version with `npm version <x.y.z> --no-git-tag-version`.** Its hook renames `next` to `<x.y.z>`. A release without `next` ships no card. `docs/releases.md` owns the details.

## Push

Before each push, complete applicable local verification. After every push, monitor GitHub Actions for the exact pushed commit SHA:

- **Feature PR into `staging`:** wait for `check (windows-latest)` to succeed. The PR can merge while `check (macos-latest)` is still waiting for a machine, because GitHub is short of Macs. If the Mac job ran and failed, fix it before merging.
- **Push or merge to `staging`, and anything going to `main`:** wait for **both** `check (macos-latest)` and `check (windows-latest)` to succeed on that SHA. Fix a Mac failure on `staging` before merging anything else into it. A promote PR has no CI run of its own; it shows the checks from the `staging` push. A PR into `main` from any other branch gets no checks and cannot merge, so a hotfix goes through `staging` too.

Do not report the task complete while a job you must wait for is queued, running, failed, cancelled, or unverified. Investigate failures, fix and revalidate locally, push the correction, and verify again. Include the final commit SHA and CI run link in the completion report, and say so if the Mac job had not finished. If CI cannot be checked, state that verification is incomplete.
