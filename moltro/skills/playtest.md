---
description: Thoroughly test a web page or game like a real user and report what's broken
---
1. Find the page: the user's URL, or the main .html file in the project. If it needs a server, start it with bash background: true.
2. Make a list of everything a user can do: every button, key, form, screen and game mechanic.
3. Test them with playtest, in as few calls as possible (many steps per call). Use the controls like a person would: click buttons, hold movement keys with hold_ms, type into fields. Read real state with eval (for a game: score, player position, health, game state) before and after, instead of guessing from screenshots.
4. Try to break it: rapid input, edge of the screen or map, empty and very long input, resizing, restarting, losing, and winning.
5. Check the console errors playtest reports, and look at the screenshots for layout problems.
6. Report what works and a numbered list of problems, most serious first, with steps to reproduce each. Fix them only if the user asks.
