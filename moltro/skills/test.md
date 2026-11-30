---
description: Write tests for some code and run them until they pass
---
1. Find out how the project tests things: look for a test folder, a test script in package.json or pyproject.toml, or an existing test file. Use the same tools and style. If there are none, use the simplest option: node:test or plain assert for JavaScript, unittest or plain assert for Python.
2. Read the code being tested and list what it should do, including edge cases: empty input, very large values, wrong types, errors.
3. Write a small number of focused tests that would fail if the code broke. Test behaviour, not internal details.
4. Run them and read the output. If a test fails, decide whether the test or the code is wrong; fix the code only if it's a real bug, and tell the user.
5. Finish with how to run the tests and what they cover.
