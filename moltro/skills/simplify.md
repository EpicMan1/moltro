---
description: Simplify and clean up code without changing what it does
---
1. Read the code fully and make sure you understand what it does. If there are tests, run them first so you know they pass.
2. Look for: duplicated code that could be one function, dead code and unused variables, needless layers and abstractions, deep nesting that early returns could flatten, unclear names, and hand-written code the standard library already does.
3. Change it in small steps, keeping the behaviour exactly the same. Don't add features.
4. Run the tests or the program after the changes and show it still works the same way.
5. Summarise what you simplified and roughly how much code you removed.
