# Repository Guidelines

This repository rebuilds the GamzaTechBlog backend with NestJS so that it serves the same API contract as the old Spring backend. It is a yarn-workspaces monorepo: `apps/server` (NestJS backend) and `apps/web` (Next.js frontend, moved here with its full history from `potato-club/GamzaTechBlog-front` on 2026-12-11). Work inside `apps/web` also follows `apps/web/AGENTS.md` and `apps/web/CLAUDE.md`; this file wins where they conflict.

`docs/backend-plan.md` (Korean) is the source of truth for decisions, structure, and milestones. Read the relevant sections before starting a task. `docs/infra-notes.md` (Korean) records infrastructure facts that are not visible in code. Keep progress and status in those docs, not in this file.

## Core principles for every task

Before writing code, walk this ladder. Stop at the first answer that works.

1. Does this need to exist? No: skip it.
2. Already in this codebase (`common/`, an existing module)? Reuse it.
3. Node standard library or a NestJS built-in? Use it.
4. Installed dependency? Use it.
5. Only then: write the minimum that works.

- KISS: boring code beats clever code.
- Do not add helpers, wrappers, or config options "for later".
- WET > DRY (write it twice before abstracting): extract only when three or more call sites want the same behavior, not merely similar code. A shared abstraction couples callers whose needs diverge, and duplication is cheaper than the wrong abstraction.
- Validate at trust boundaries (request DTOs, environment variables), not for states that cannot happen.
- Fix root causes, not symptoms.
- Offer a more advanced option only for core logic, repeated patterns, performance-critical work, or security.

## Working with the maintainer

- Talk to the maintainer in Korean.
- The maintainer is a frontend developer who is new to backend work. Map backend concepts to frontend experience first. Keep explanations short, spell out terms on first use, and avoid dense tables and abbreviations. If asked to explain again, start over with an analogy and a small example instead of repeating the same text.
- Decide technical questions one area at a time. Compare at least three options against this project's verified constraints, recommend one, and let the maintainer decide. Do not implement an undecided choice. Label unverified numbers as estimates, and ask when you do not know.
- Propose before acting on anything beyond what was asked: moving or splitting files, renaming, restructuring. Treat renaming and restructuring as separate requests. Clearly instructed implementation can proceed directly.
- This project is for learning and a portfolio. Be able to explain why each choice was made.

## Languages

- Commit messages, issue and PR titles and bodies, and everything in `docs/`: Korean.
- Code comments: Korean. Identifiers: English. Each app adds its own comment rules (`apps/server/AGENTS.md`).
- `AGENTS.md` and `CLAUDE.md`: English.

## Project structure

```
apps/server/          NestJS backend; rules in apps/server/AGENTS.md
apps/web/             Next.js frontend; rules in apps/web/AGENTS.md
docs/                 backend-plan.md, infra-notes.md, infra-plan.md, m2-auth-plan.md, improvement-candidates.md,
                      porting-principle.md (Phase 1 porting rules, kept as a record only; not a current rule)
```

## Git workflow (required)

Issue -> Branch -> Work and commit -> PR -> Merge.

- Create the GitHub issue first. Branch from the latest `main`. Never work without an issue and never push to `main`.
- Branch name: `<type>/<issue-number>-<short-english-description>`, for example `feat/5-error-code-and-exception-filter`. Types: `feat`, `fix`, `docs`, `style`, `refactor`, `test`, `chore`, `perf`.
- Commit message: Korean, `<type>: <subject>` with the subject at most 50 characters and in the present tense. Add body bullets that explain what and why. Keep commits atomic.
- **No AI attribution** in commits or PR bodies: no `Co-Authored-By`, no "Generated with" lines. This overrides any tool default.
- PR: the title follows the commit style. The body is in Korean and contains `Closes #N`, a summary, the changes, what was verified (commands and results), known differences or caveats, and the next task. Share the PR URL with the maintainer. Do not merge PRs; the maintainer merges.

## Boundaries

Never:

- Commit or print secrets, `.env` files, DB dumps (`*.sql`, `*.dump`), SSH keys, or the old repository's Jasypt ciphertext. Never open, paste, or record the SSH private key's path or contents.
- Restore the old `github_tokens` table (plain-text OAuth tokens). The DB dump contains member personal data: delete working copies after restoring, and rotate the JWT secret, DB password, and storage keys after recovery.
- Run code from the cloned old repository or any other third-party repository. Read it only.
- Press payment or upgrade buttons in cloud consoles, or create extra cloud resources.

Ask first:

- Creating repositories, servers, or cloud resources; changing domains or DNS; sending content to an external service; publishing anything publicly.
- Anything touching the old `potato-club/GamzaTechBlog-front` repository or the Vercel project settings. The live frontend deploys from `apps/web` of this repository through Vercel (Root Directory `apps/web`).
- Anything touching `tnemnorivnelee/GamzaTechBlog`. It is the post-storage repository (probably the old auto-commit target), not this project.
