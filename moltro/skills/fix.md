---
description: Track down a bug, fix the real cause, and prove it's fixed
---
1. Restate the bug in one sentence: what happens, and what should happen instead.
2. Reproduce it before changing anything: run the program, the failing test, or play-test the page, and read the actual error or output.
3. Find the root cause. Read the code involved and follow the data back to where it first goes wrong. Search for every other caller of the function you suspect, so the fix covers them all.
4. Make the smallest change that fixes the cause, not just the symptom. Don't refactor unrelated code.
5. Run the exact reproduction again and show that it now works. Run the tests if there are any.
6. Finish with: the cause in one or two sentences, what you changed, and how you checked it.
