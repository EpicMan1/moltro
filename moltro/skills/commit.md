---
description: Commit your changes with a clear commit message
---
1. Run `git status` and `git diff` to see what changed. If it isn't a git repo, tell the user and stop.
2. Check for things that shouldn't be committed: secrets, .env files, API keys, large generated files, debug or scratch files. Leave those out and tell the user.
3. If the changes are unrelated to each other, suggest splitting them into separate commits.
4. Write a commit message: a short summary line under 60 characters saying what changed and why, then a blank line and a few lines of detail if needed.
5. Stage the right files with `git add <files>` (not `git add -A` blindly) and commit. Never push unless the user asks.
6. Show the commit with `git log -1 --stat`.
