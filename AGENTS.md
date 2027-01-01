# MediaLoop OS engineering

- Preserve the public calendar exports in worker/src/calendar.js. Put behavior in focused modules under worker/src/calendar/ and keep their internal import graph acyclic.
- Keep new modules below 600 lines. Split a module by responsibility before extending it beyond 600 lines. Refactoring existing larger modules must not increase their size.
- Use descriptive names, two spaces in JavaScript, four in Python, spaces around operators, and one statement per line. Explain state transitions and retry boundaries.
- Treat persisted JSON as untrusted input. Reject invalid writes without replacing the original record. Preserve brand, revision, and run checks. An uncertain dispatch is not permission to retry.
- Exercise manual, draft, and automatic paths with isolated SQLite and mocked network calls. Never use real publication as a test.
- Run both checks before merging.
  - node --test worker/tests/v59_guards.test.mjs
  - python3 -m unittest core/test_v59_guards.py core/test_tiktok_screens.py
- Group related files into one commit when possible. Open the PR once the patch is complete. Check CI and the deployed version and preserve existing opt-in settings.
