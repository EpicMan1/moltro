---
description: Review your recent changes for bugs, risks and loose ends
---
1. Find what changed: run `git status` and `git diff` (and `git diff --staged`). If it isn't a git repo, review the files the user names, or the ones changed in this conversation.
2. Read every changed file in full around each change, not just the diff lines, so you understand the context.
3. Look for real problems, most serious first: wrong logic, crashes on empty or unexpected input, broken callers of anything renamed or changed, missing error handling where data could be lost, security issues (secrets in code, unescaped user input), and leftover debug code.
4. Check it actually runs: run the tests or the program if there is a way to, and play-test web pages with playtest.
5. Report a short numbered list. For each problem: file and line, what goes wrong and when, and the fix. Say plainly if you found nothing serious.
6. Don't change any files unless the user asks you to fix what you found.
